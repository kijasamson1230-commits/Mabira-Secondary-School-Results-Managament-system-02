import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  BACKUPS_DIR,
  UPLOADS_DIR,
  createDatabaseBackup,
  getDb,
  hydrateSchoolSettings,
  logAuditEvent,
  parseFlyingImagesJson,
  restoreDatabaseFromFile,
  validateSqliteBackupFile,
} from './server/db.ts';
import type { FlyingImageItem } from './src/shared/types.ts';
import {
  ALL_PERMISSIONS,
  createRateLimiter,
  deriveUsernameFromEmail,
  generateSecureToken,
  hashPassword,
  hashToken,
  isValidEmail,
  isValidUsername,
  resolveEffectivePermissions,
  safeTimingEqual,
  sanitizeText,
  validateStrongPassword,
  verifyPassword,
  type Permission,
} from './server/security.ts';
import ExcelJS from 'exceljs';
import {
  buildExamEvaluation,
  getExamWithRules,
  listAssessmentFormatsWithComponents,
  recomputeAndPersistSubjectFinalMark,
  resolveExamSubjectFormat,
} from './server/services/examService.ts';
import {
  getEmailConfigStatus,
  getSmsConfigStatus,
  getWhatsAppConfigStatus,
  sendRealEmail,
  sendRealSms,
  sendRealWhatsApp,
  verifySmtpTransport,
} from './server/services/notifications.ts';
import {
  computeSubjectFinalFromComponents,
  validateComponentMarkValue,
  validateMarkValue,
} from './src/shared/nectaEngine.ts';
import type {
  AggregationMode,
  AssessmentComponentType,
  Gender,
  MarkStatus,
  RoleCode,
  UserProfile,
} from './src/shared/types.ts';

dotenv.config();

interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  sessionTokenHash?: string;
}

const SESSION_COOKIE = 'mabira_session';
const SESSION_TTL_HOURS = 8;

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    result[key] = val;
  }
  return result;
}

function getBaseUrl(req: Request): string {
  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
    return process.env.APP_URL.replace(/\/$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  return `${proto.split(',')[0].trim()}://${host.split(',')[0].trim()}`;
}

function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const proto = ((req.headers['x-forwarded-proto'] as string) || req.protocol || '').toLowerCase();
  const isHttps = proto.includes('https') || req.secure;
  const maxAgeMs = SESSION_TTL_HOURS * 60 * 60 * 1000;
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const proto = ((req.headers['x-forwarded-proto'] as string) || req.protocol || '').toLowerCase();
  const isHttps = proto.includes('https') || req.secure;
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function loadUserWithRoles(userId: number): UserProfile | null {
  const db = getDb();
  const row = db
    .prepare(`
      SELECT id, full_name, COALESCE(username, '') AS username, email, phone,
             COALESCE(account_state, status) AS status, is_email_verified,
             COALESCE(responsibilities, '') AS responsibilities,
             custom_permissions_json, last_login_at, created_at
      FROM users WHERE id = ?
    `)
    .get(userId) as
    | (Omit<UserProfile, 'roles' | 'permissions' | 'custom_permissions'> & {
        custom_permissions_json: string | null;
      })
    | undefined;
  if (!row) return null;

  const roleRows = db
    .prepare(`
      SELECT r.code
      FROM user_roles ur
      JOIN roles r ON r.id = ur.role_id
      WHERE ur.user_id = ?
    `)
    .all(userId) as Array<{ code: RoleCode }>;
  const roles = roleRows.map((r) => r.code);
  let customPermissions: { grant: string[]; revoke: string[] } | null = null;
  if (row.custom_permissions_json) {
    try {
      const parsed = JSON.parse(row.custom_permissions_json) as { grant?: string[]; revoke?: string[] };
      customPermissions = {
        grant: Array.isArray(parsed.grant) ? parsed.grant : [],
        revoke: Array.isArray(parsed.revoke) ? parsed.revoke : [],
      };
    } catch {
      customPermissions = null;
    }
  }
  const { custom_permissions_json: _ignored, ...baseUser } = row;
  return {
    ...baseUser,
    custom_permissions: customPermissions,
    roles,
    permissions: resolveEffectivePermissions(roles, row.custom_permissions_json),
  };
}

function detectImageType(buf: Buffer): { ext: string; mime: string } | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return { ext: '.png', mime: 'image/png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }
  // WEBP: RIFF....WEBP
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }
  return null;
}

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection', '0');
    next();
  });

  // CSRF check for cookie-authenticated state-changing calls
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const hasCookieSession = Boolean(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    if (!hasCookieSession) return next();

    const requestedWith = req.headers['x-requested-with'];
    if (requestedWith === 'MabiraSRMS') return next();

    const origin = req.headers.origin;
    const host = (req.headers['x-forwarded-host'] as string) || req.get('host');
    if (origin && host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost === host.split(',')[0].trim()) return next();
      } catch {
        // reject below
      }
    }
    return res.status(403).json({ error: 'CSRF validation failed.' });
  });

  // Rate limiters
  const authLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30, keyPrefix: 'auth' });
  const resetLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10, keyPrefix: 'reset' });

  // Auth middleware
  const requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const cookies = parseCookies(req.headers.cookie);
    const authHeader = req.headers.authorization;
    let rawToken = cookies[SESSION_COOKIE] || '';
    if (!rawToken && authHeader?.startsWith('Bearer ')) {
      rawToken = authHeader.slice(7).trim();
    }
    if (!rawToken) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const tokenHash = hashToken(rawToken);
    const db = getDb();
    const session = db
      .prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ? AND expires_at > datetime('now')")
      .get(tokenHash) as { user_id: number; expires_at: string } | undefined;

    if (!session) {
      clearSessionCookie(req, res);
      return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    }

    const user = loadUserWithRoles(session.user_id);
    if (!user || user.status !== 'ACTIVE') {
      return res.status(403).json({ error: 'Account is inactive or suspended. Contact the IT Administrator.' });
    }

    db.prepare("UPDATE sessions SET last_active_at = datetime('now') WHERE token_hash = ?").run(tokenHash);
    req.user = user;
    req.sessionTokenHash = tokenHash;
    return next();
  };

  const requirePermission = (...required: Permission[]) => {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
      if (req.user.roles.includes('IT_ADMIN')) return next();
      const hasAny = required.some((p) => req.user!.permissions.includes(p));
      if (!hasAny) {
        return res.status(403).json({ error: 'Access denied: insufficient privileges for this action.' });
      }
      return next();
    };
  };

  // Safe image upload & backup upload multer instances
  const imageUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 3 * 1024 * 1024 },
  });
  const backupUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 },
  });
  const marksFileUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
  });

  // =========================================================================
  // PUBLIC HEALTH & SCHOOL IDENTITY
  // =========================================================================
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.get('/api/school/public', (_req, res) => {
    const db = getDb();
    const school = hydrateSchoolSettings(
      db.prepare('SELECT * FROM school_settings WHERE id = 1').get() as Record<string, unknown> | undefined
    );
    const itAdminCount = (
      db
        .prepare(`
          SELECT COUNT(*) AS c
          FROM user_roles ur
          JOIN roles r ON r.id = ur.role_id
          WHERE r.code = 'IT_ADMIN'
        `)
        .get() as { c: number }
    ).c;

    res.json({
      school,
      hasItAdmin: itAdminCount > 0,
      emailConfigured: getEmailConfigStatus().configured,
      setupCodeRequired: Boolean((process.env.ADMIN_SETUP_CODE || '').trim()),
      ownerRecoveryConfigured: Boolean((process.env.SYSTEM_OWNER_RECOVERY_KEY || '').trim()),
    });
  });

  // Safe uploaded image serving
  app.get('/uploads/:filename', (req, res) => {
    const cleanName = path.basename(req.params.filename);
    const fullPath = path.resolve(UPLOADS_DIR, cleanName);
    if (!fullPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(fullPath)) {
      return res.status(404).json({ error: 'Image not found.' });
    }
    return res.sendFile(fullPath);
  });

  // =========================================================================
  // FIRST-RUN IT ADMINISTRATOR BOOTSTRAP & AUTHENTICATION
  // =========================================================================
  app.post('/api/auth/bootstrap-admin', authLimiter, (req, res) => {
    const fullName = sanitizeText(req.body?.fullName, 120);
    const email = sanitizeText(req.body?.email, 160).toLowerCase();
    const rawUsername = sanitizeText(req.body?.username, 40).toLowerCase();
    const phone = sanitizeText(req.body?.phone, 40);
    const password = String(req.body?.password || '');
    const confirmPassword =
      req.body?.confirmPassword !== undefined ? String(req.body.confirmPassword) : undefined;
    const setupCode = String(req.body?.setupCode || '').trim();

    const expectedSetupCode = (process.env.ADMIN_SETUP_CODE || '').trim();
    if (expectedSetupCode && (!setupCode || !safeTimingEqual(setupCode, expectedSetupCode))) {
      return res.status(403).json({
        error: 'Valid System Owner Setup Code is required to initialize the IT Administrator.',
      });
    }

    if (!fullName || fullName.length < 3) {
      return res.status(400).json({ error: 'Full name is required (at least 3 characters).' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'A valid email address is required.' });
    }
    if (rawUsername && !isValidUsername(rawUsername)) {
      return res.status(400).json({
        error: 'Username must be 3–40 characters using letters, numbers, dots, underscores, or hyphens.',
      });
    }
    const username = rawUsername || deriveUsernameFromEmail(email);

    const pwCheck = validateStrongPassword(password);
    if (!pwCheck.valid) {
      return res.status(400).json({ error: pwCheck.message });
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({ error: 'Password and confirm password do not match.' });
    }

    const db = getDb();
    let createdUserId: number;
    try {
      createdUserId = db.transaction(() => {
        const existingAdmin = db
          .prepare(`
            SELECT COUNT(*) AS c
            FROM user_roles ur
            JOIN roles r ON r.id = ur.role_id
            WHERE r.code = 'IT_ADMIN'
          `)
          .get() as { c: number };

        if (existingAdmin.c > 0) {
          throw new Error('BOOTSTRAP_ALREADY_COMPLETED');
        }

        const existingUser = db
          .prepare('SELECT id FROM users WHERE email = ? OR username = ?')
          .get(email, username);
        if (existingUser) {
          throw new Error('ACCOUNT_EXISTS');
        }

        const passwordHash = hashPassword(password);
        const ins = db
          .prepare(`
            INSERT INTO users (
              full_name, username, email, phone, password_hash, status, account_state, is_email_verified, last_login_at
            ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', 'ACTIVE', 1, datetime('now'))
          `)
          .run(fullName, username, email, phone || null, passwordHash);

        const uid = Number(ins.lastInsertRowid);
        const itRole = db.prepare("SELECT id FROM roles WHERE code = 'IT_ADMIN'").get() as { id: number };
        db.prepare('INSERT INTO user_roles (user_id, role_id, assigned_by) VALUES (?, ?, ?)').run(
          uid,
          itRole.id,
          uid
        );
        db.prepare(
          'INSERT INTO role_assignment_history (target_user_id, role_code, action, performed_by, notes) VALUES (?, ?, ?, ?, ?)'
        ).run(uid, 'IT_ADMIN', 'ASSIGNED', uid, 'Initial IT Administrator bootstrap');

        return uid;
      })();
    } catch (err) {
      if (err instanceof Error && err.message === 'BOOTSTRAP_ALREADY_COMPLETED') {
        return res.status(403).json({
          error: 'Initial IT Administrator already exists. Public IT Administrator registration is disabled.',
        });
      }
      if (err instanceof Error && err.message === 'ACCOUNT_EXISTS') {
        return res.status(409).json({ error: 'An account with this email or username already exists.' });
      }
      throw err;
    }

    const rawSessionToken = generateSecureToken(32);
    const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 60 * 60 * 1000).toISOString();
    db.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at, ip_address, user_agent) VALUES (?, ?, ?, ?, ?)'
    ).run(
      hashToken(rawSessionToken),
      createdUserId,
      expiresAt,
      req.ip || null,
      sanitizeText(req.headers['user-agent'], 200) || null
    );

    logAuditEvent({
      userId: createdUserId,
      userEmail: email,
      action: 'BOOTSTRAP_IT_ADMIN_CREATED',
      entityType: 'USER',
      entityId: createdUserId,
      details: { username },
      ipAddress: req.ip,
    });

    const profile = loadUserWithRoles(createdUserId)!;
    setSessionCookie(req, res, rawSessionToken);
    return res.status(201).json({
      created: true,
      user: profile,
      token: rawSessionToken,
      message: 'IT Administrator account initialized and signed in.',
    });
  });

  app.post('/api/auth/login', authLimiter, (req, res) => {
    const rawIdentifier = sanitizeText(
      req.body?.identifier || req.body?.email || req.body?.username,
      160
    ).toLowerCase();
    const password = String(req.body?.password || '');

    if (!rawIdentifier || !password || (!isValidEmail(rawIdentifier) && !isValidUsername(rawIdentifier))) {
      return res.status(400).json({ error: 'Valid email or username and password are required.' });
    }

    const db = getDb();
    const userRow = db
      .prepare(`
        SELECT id, full_name, username, email, password_hash,
               COALESCE(account_state, status) AS effective_status,
               failed_login_attempts, locked_until
        FROM users
        WHERE email = ? OR username = ?
      `)
      .get(rawIdentifier, rawIdentifier) as
      | {
          id: number;
          full_name: string;
          username: string | null;
          email: string;
          password_hash: string | null;
          effective_status: string;
          failed_login_attempts: number;
          locked_until: string | null;
        }
      | undefined;

    if (!userRow || !userRow.password_hash) {
      logAuditEvent({
        userEmail: rawIdentifier,
        action: 'LOGIN_FAILED_UNKNOWN_USER',
        entityType: 'AUTH',
        ipAddress: req.ip,
      });
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    if (userRow.locked_until && new Date(userRow.locked_until).getTime() > Date.now()) {
      logAuditEvent({
        userId: userRow.id,
        userEmail: userRow.email,
        action: 'LOGIN_BLOCKED_LOCKED',
        entityType: 'AUTH',
        ipAddress: req.ip,
      });
      return res.status(423).json({
        error: 'Account temporarily locked due to repeated failed attempts. Please try again later or ask the IT Administrator to reset your password.',
      });
    }

    if (!verifyPassword(password, userRow.password_hash)) {
      const nextFails = userRow.failed_login_attempts + 1;
      const lockUntil = nextFails >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      db.prepare('UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?').run(
        nextFails,
        lockUntil,
        userRow.id
      );
      logAuditEvent({
        userId: userRow.id,
        userEmail: userRow.email,
        action: 'LOGIN_FAILED_BAD_PASSWORD',
        entityType: 'AUTH',
        details: { attempts: nextFails },
        ipAddress: req.ip,
      });
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    if (userRow.effective_status === 'PENDING_VERIFICATION') {
      return res.status(403).json({
        error: 'Please verify your email address using the verification link sent to your inbox before signing in.',
      });
    }
    if (userRow.effective_status === 'SUSPENDED') {
      return res.status(403).json({
        error: 'This account has been suspended. Contact the IT Administrator.',
      });
    }
    if (userRow.effective_status === 'DEACTIVATED') {
      return res.status(403).json({
        error: 'This account has been deactivated. Contact the IT Administrator.',
      });
    }

    db.prepare(
      "UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = datetime('now') WHERE id = ?"
    ).run(userRow.id);

    const rawSessionToken = generateSecureToken(32);
    const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 60 * 60 * 1000).toISOString();
    db.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at, ip_address, user_agent) VALUES (?, ?, ?, ?, ?)'
    ).run(
      hashToken(rawSessionToken),
      userRow.id,
      expiresAt,
      req.ip || null,
      sanitizeText(req.headers['user-agent'], 200) || null
    );

    logAuditEvent({
      userId: userRow.id,
      userEmail: userRow.email,
      action: 'LOGIN_SUCCESS',
      entityType: 'AUTH',
      ipAddress: req.ip,
    });

    const profile = loadUserWithRoles(userRow.id)!;
    setSessionCookie(req, res, rawSessionToken);
    return res.json({ user: profile, token: rawSessionToken });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    if (req.sessionTokenHash) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionTokenHash);
    }
    logAuditEvent({
      userId: req.user?.id,
      userEmail: req.user?.email,
      action: 'LOGOUT',
      entityType: 'AUTH',
      ipAddress: req.ip,
    });
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  app.post('/api/auth/forgot-password', resetLimiter, async (req, res) => {
    const email = sanitizeText(req.body?.email, 160).toLowerCase();
    if (!isValidEmail(email)) return res.status(400).json({ error: 'Valid email is required.' });

    const db = getDb();
    const user = db
      .prepare('SELECT id, full_name, email, status FROM users WHERE email = ?')
      .get(email) as { id: number; full_name: string; email: string; status: string } | undefined;

    if (!user || user.status === 'SUSPENDED') {
      return res.json({
        ok: true,
        message: 'If an active account matches that email, a password reset link has been sent.',
      });
    }

    const rawReset = generateSecureToken(32);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    db.prepare('UPDATE users SET reset_token_hash = ?, reset_expires_at = ? WHERE id = ?').run(
      hashToken(rawReset),
      expiresAt,
      user.id
    );

    const resetUrl = `${getBaseUrl(req)}/?resetToken=${encodeURIComponent(rawReset)}`;
    const mailResult = await sendRealEmail({
      to: user.email,
      subject: 'Password Reset — Mabira Secondary School SRMS',
      text: `Hello ${user.full_name},\n\nReset your password within 1 hour using this link:\n${resetUrl}`,
      html: `<p>Hello <strong>${user.full_name}</strong>,</p><p>Reset your password within 1 hour using the link below:</p><p><a href="${resetUrl}">${resetUrl}</a></p>`,
    });

    logAuditEvent({
      userId: user.id,
      userEmail: user.email,
      action: 'PASSWORD_RESET_REQUESTED',
      entityType: 'AUTH',
      details: { delivered: mailResult.delivered },
      ipAddress: req.ip,
    });

    if (!mailResult.delivered) {
      return res.status(503).json({
        error: `Unable to dispatch password reset email: ${mailResult.error}`,
      });
    }

    return res.json({
      ok: true,
      message: 'Password reset link has been sent to your email address.',
    });
  });

  app.post('/api/auth/reset-password', resetLimiter, (req, res) => {
    const token = sanitizeText(req.body?.token, 200);
    const password = String(req.body?.password || '');
    if (!token) return res.status(400).json({ error: 'Reset token is required.' });

    const pwCheck = validateStrongPassword(password);
    if (!pwCheck.valid) return res.status(400).json({ error: pwCheck.message });

    const db = getDb();
    const user = db
      .prepare('SELECT id, email, reset_expires_at FROM users WHERE reset_token_hash = ?')
      .get(hashToken(token)) as
      | { id: number; email: string; reset_expires_at: string | null }
      | undefined;

    if (!user || !user.reset_expires_at || new Date(user.reset_expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'Invalid or expired password reset token.' });
    }

    const hash = hashPassword(password);
    db.transaction(() => {
      db.prepare(`
        UPDATE users
        SET password_hash = ?,
            reset_token_hash = NULL,
            reset_expires_at = NULL,
            failed_login_attempts = 0,
            locked_until = NULL,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(hash, user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    })();

    logAuditEvent({
      userId: user.id,
      userEmail: user.email,
      action: 'PASSWORD_RESET_COMPLETED',
      entityType: 'AUTH',
      ipAddress: req.ip,
    });

    return res.json({ ok: true, message: 'Password updated successfully. Please sign in.' });
  });

  app.post('/api/auth/verify-email', resetLimiter, (req, res) => {
    const token = sanitizeText(req.body?.token, 200);
    if (!token) return res.status(400).json({ error: 'Verification token is required.' });

    const db = getDb();
    const user = db
      .prepare(`
        SELECT id, email, verification_expires_at
        FROM users
        WHERE verification_token_hash = ?
      `)
      .get(hashToken(token)) as
      | { id: number; email: string; verification_expires_at: string | null }
      | undefined;

    if (!user || !user.verification_expires_at || new Date(user.verification_expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'Invalid or expired email verification link.' });
    }

    db.prepare(`
      UPDATE users
      SET is_email_verified = 1,
          status = 'ACTIVE',
          account_state = 'ACTIVE',
          verification_token_hash = NULL,
          verification_expires_at = NULL,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(user.id);

    logAuditEvent({
      userId: user.id,
      userEmail: user.email,
      action: 'EMAIL_VERIFICATION_COMPLETED',
      entityType: 'USER',
      entityId: user.id,
      ipAddress: req.ip,
    });

    return res.json({
      ok: true,
      message: 'Your email address has been verified and your account is now active. You may sign in.',
    });
  });

  app.post('/api/auth/admin-recovery', resetLimiter, (req, res) => {
    const email = sanitizeText(req.body?.email, 160).toLowerCase();
    const username = sanitizeText(req.body?.username, 40).toLowerCase();
    const recoveryKey = String(req.body?.recoveryKey || '').trim();
    const password = String(req.body?.password || '');
    const confirmPassword = String(req.body?.confirmPassword || '');

    if (!isValidEmail(email) || !isValidUsername(username)) {
      return res.status(400).json({ error: 'Valid IT Administrator email address and username are required.' });
    }

    const configuredKey = (process.env.SYSTEM_OWNER_RECOVERY_KEY || '').trim();
    if (!configuredKey || configuredKey.length < 12) {
      return res.status(503).json({
        error: 'System Owner Recovery Key (SYSTEM_OWNER_RECOVERY_KEY) is not configured on the server. Set a strong recovery key in server secrets or use SMTP email password recovery.',
      });
    }

    if (!recoveryKey || !safeTimingEqual(recoveryKey, configuredKey)) {
      logAuditEvent({
        userEmail: email,
        action: 'IT_ADMIN_RECOVERY_FAILED',
        entityType: 'AUTH',
        details: { username, reason: 'Invalid system owner recovery key' },
        ipAddress: req.ip,
      });
      return res.status(403).json({ error: 'System Owner Recovery Key verification failed.' });
    }

    const pwCheck = validateStrongPassword(password);
    if (!pwCheck.valid) return res.status(400).json({ error: pwCheck.message });
    if (password !== confirmPassword) {
      return res.status(400).json({ error: 'New password and confirm password do not match.' });
    }

    const db = getDb();
    const adminRow = db
      .prepare(`
        SELECT u.id, u.email, u.username
        FROM users u
        JOIN user_roles ur ON ur.user_id = u.id
        JOIN roles r ON r.id = ur.role_id
        WHERE r.code = 'IT_ADMIN' AND u.email = ? AND u.username = ?
      `)
      .get(email, username) as { id: number; email: string; username: string } | undefined;

    if (!adminRow) {
      logAuditEvent({
        userEmail: email,
        action: 'IT_ADMIN_RECOVERY_FAILED',
        entityType: 'AUTH',
        details: { username, reason: 'No matching IT Administrator account' },
        ipAddress: req.ip,
      });
      return res.status(404).json({
        error: 'No IT Administrator account matches both that email address and username.',
      });
    }

    const nextHash = hashPassword(password);
    db.transaction(() => {
      db.prepare(`
        UPDATE users
        SET password_hash = ?,
            status = 'ACTIVE',
            account_state = 'ACTIVE',
            deactivated_at = NULL,
            is_email_verified = 1,
            failed_login_attempts = 0,
            locked_until = NULL,
            reset_token_hash = NULL,
            reset_expires_at = NULL,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(nextHash, adminRow.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(adminRow.id);
    })();

    logAuditEvent({
      userId: adminRow.id,
      userEmail: adminRow.email,
      action: 'IT_ADMIN_ACCOUNT_RECOVERED',
      entityType: 'USER',
      entityId: adminRow.id,
      details: { username: adminRow.username, method: 'SYSTEM_OWNER_RECOVERY_KEY' },
      ipAddress: req.ip,
    });

    return res.json({
      ok: true,
      message: 'IT Administrator account recovered and password updated. All previous sessions have been revoked.',
    });
  });

  // =========================================================================
  // PUBLIC SECURE PARENT REPORT PORTAL (TOKEN-VERIFIED, PUBLISHED EXAMS ONLY)
  // =========================================================================
  app.get('/api/parent-portal/report/:token', (req, res) => {
    const token = sanitizeText(req.params.token, 200);
    if (!token) return res.status(400).json({ error: 'Report token required.' });

    const db = getDb();
    const record = db
      .prepare(`
        SELECT rat.examination_id, rat.student_id, rat.expires_at
        FROM report_access_tokens rat
        JOIN examinations e ON e.id = rat.examination_id
        WHERE rat.token_hash = ? AND e.status = 'PUBLISHED'
      `)
      .get(hashToken(token)) as
      | { examination_id: number; student_id: number; expires_at: string }
      | undefined;

    if (!record || new Date(record.expires_at).getTime() < Date.now()) {
      return res.status(404).json({ error: 'Report link is invalid, expired, or results are not published.' });
    }

    const evaluation = buildExamEvaluation(db, record.examination_id);
    if (!evaluation) return res.status(404).json({ error: 'Examination not found.' });

    const studentResult = evaluation.results.find((r) => r.studentId === record.student_id);
    if (!studentResult) return res.status(404).json({ error: 'Student result not found.' });

    const comments = db
      .prepare('SELECT * FROM report_comments WHERE examination_id = ? AND student_id = ?')
      .get(record.examination_id, record.student_id);
    const school = db.prepare('SELECT * FROM school_settings WHERE id = 1').get();

    return res.json({
      school,
      exam: evaluation.exam,
      studentResult,
      comments: comments || null,
    });
  });

  // =========================================================================
  // USER & MULTI-ROLE ACCESS MANAGEMENT (IT ADMIN ONLY)
  // =========================================================================
  app.get('/api/users', requireAuth, requirePermission('users.manage'), (req, res) => {
    const search = sanitizeText(req.query.search, 100).toLowerCase();
    const roleFilter = sanitizeText(req.query.role, 40).toUpperCase();
    const statusFilter = sanitizeText(req.query.status, 40).toUpperCase();

    const db = getDb();
    const users = db
      .prepare(`
        SELECT id, full_name, COALESCE(username, '') AS username, email, phone,
               COALESCE(account_state, status) AS status, is_email_verified,
               COALESCE(responsibilities, '') AS responsibilities,
               custom_permissions_json, last_login_at, deactivated_at, created_at, updated_at
        FROM users
        ORDER BY created_at DESC, id DESC
      `)
      .all() as Array<{
      id: number;
      full_name: string;
      username: string;
      email: string;
      phone: string | null;
      status: string;
      is_email_verified: number;
      responsibilities: string;
      custom_permissions_json: string | null;
      last_login_at: string | null;
      deactivated_at: string | null;
      created_at: string;
      updated_at: string;
    }>;

    const rolesByUser = new Map<number, RoleCode[]>();
    const urRows = db
      .prepare(`
        SELECT ur.user_id, r.code
        FROM user_roles ur
        JOIN roles r ON r.id = ur.role_id
      `)
      .all() as Array<{ user_id: number; code: RoleCode }>;
    for (const r of urRows) {
      const list = rolesByUser.get(r.user_id) ?? [];
      list.push(r.code);
      rolesByUser.set(r.user_id, list);
    }

    const enrichedUsers = users.map((u) => {
      const userRoles = rolesByUser.get(u.id) ?? [];
      let customPermissions: { grant: string[]; revoke: string[] } | null = null;
      if (typeof u.custom_permissions_json === 'string' && u.custom_permissions_json) {
        try {
          customPermissions = JSON.parse(u.custom_permissions_json) as {
            grant: string[];
            revoke: string[];
          };
        } catch {
          customPermissions = null;
        }
      }
      return {
        ...u,
        roles: userRoles,
        custom_permissions: customPermissions,
        effective_permissions: resolveEffectivePermissions(userRoles, u.custom_permissions_json ?? null),
      };
    });

    const filteredUsers = enrichedUsers.filter((u) => {
      if (roleFilter && roleFilter !== 'ALL' && !u.roles.includes(roleFilter as RoleCode)) {
        return false;
      }
      if (statusFilter && statusFilter !== 'ALL' && String(u.status) !== statusFilter) {
        return false;
      }
      if (search) {
        const hay = `${u.full_name} ${u.username} ${u.email} ${u.responsibilities} ${u.roles.join(' ')}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const history = db
      .prepare(`
        SELECT rah.*, u_target.full_name AS target_name, u_actor.full_name AS actor_name
        FROM role_assignment_history rah
        JOIN users u_target ON u_target.id = rah.target_user_id
        LEFT JOIN users u_actor ON u_actor.id = rah.performed_by
        ORDER BY rah.performed_at DESC
        LIMIT 100
      `)
      .all();

    const allRoles = db.prepare('SELECT id, code, name, description FROM roles').all();
    const activeSessions = (
      db
        .prepare("SELECT COUNT(*) AS c FROM sessions WHERE expires_at > datetime('now')")
        .get() as { c: number }
    ).c;
    const failedLogins24h = (
      db
        .prepare(
          "SELECT COUNT(*) AS c FROM audit_logs WHERE action LIKE 'LOGIN_FAILED%' AND created_at > datetime('now', '-24 hours')"
        )
        .get() as { c: number }
    ).c;

    res.json({
      users: filteredUsers,
      roles: allRoles,
      allPermissions: ALL_PERMISSIONS,
      roleHistory: history,
      securitySummary: {
        totalUsers: enrichedUsers.length,
        activeUsers: enrichedUsers.filter((u) => u.status === 'ACTIVE').length,
        suspendedUsers: enrichedUsers.filter((u) => u.status === 'SUSPENDED').length,
        deactivatedUsers: enrichedUsers.filter((u) => u.status === 'DEACTIVATED').length,
        pendingUsers: enrichedUsers.filter((u) => u.status === 'PENDING_VERIFICATION').length,
        activeSessions,
        failedLogins24h,
        emailConfigured: getEmailConfigStatus().configured,
        ownerRecoveryConfigured: Boolean((process.env.SYSTEM_OWNER_RECOVERY_KEY || '').trim()),
      },
    });
  });

  app.post('/api/users', requireAuth, requirePermission('users.manage'), async (req: AuthenticatedRequest, res) => {
    const fullName = sanitizeText(req.body?.fullName, 120);
    const email = sanitizeText(req.body?.email, 160).toLowerCase();
    const rawUsername = sanitizeText(req.body?.username, 40).toLowerCase();
    const phone = sanitizeText(req.body?.phone, 40);
    const responsibilities = sanitizeText(req.body?.responsibilities, 300);
    const password = String(req.body?.password || '');
    const confirmPassword =
      req.body?.confirmPassword !== undefined ? String(req.body.confirmPassword) : undefined;
    const roles = Array.isArray(req.body?.roles) ? Array.from(new Set(req.body.roles as RoleCode[])) : [];
    const sendVerificationEmail = Boolean(req.body?.sendVerificationEmail);

    if (!fullName || fullName.length < 2 || !isValidEmail(email)) {
      return res.status(400).json({ error: 'Valid full name and email address are required.' });
    }
    if (rawUsername && !isValidUsername(rawUsername)) {
      return res.status(400).json({
        error: 'Username must be 3–40 characters (letters, numbers, dots, underscores, or hyphens).',
      });
    }
    const pwCheck = validateStrongPassword(password);
    if (!pwCheck.valid) {
      return res.status(400).json({ error: pwCheck.message });
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({ error: 'Password and confirm password do not match.' });
    }
    if (roles.length === 0) {
      return res.status(400).json({ error: 'Assign at least one role to the user.' });
    }

    const db = getDb();
    let username = rawUsername || deriveUsernameFromEmail(email);
    if (!rawUsername) {
      let suffix = 1;
      while (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
        username = `${deriveUsernameFromEmail(email).slice(0, 28)}_${suffix++}`;
      }
    }

    const existing = db
      .prepare('SELECT id, email, username FROM users WHERE email = ? OR username = ?')
      .get(email, username) as { id: number; email: string; username: string | null } | undefined;
    if (existing) {
      return res.status(409).json({ error: 'A user with this email address or username already exists.' });
    }

    if (roles.includes('IT_ADMIN')) {
      const existingItAdmins = (
        db
          .prepare(`
            SELECT COUNT(*) AS c
            FROM user_roles ur
            JOIN roles r ON r.id = ur.role_id
            WHERE r.code = 'IT_ADMIN'
          `)
          .get() as { c: number }
      ).c;
      if (existingItAdmins > 0) {
        return res.status(409).json({
          error: 'A primary IT Administrator account already exists. Duplicate IT Administrator accounts cannot be created.',
        });
      }
    }

    const validRoleRows = db.prepare('SELECT id, code FROM roles').all() as Array<{ id: number; code: RoleCode }>;
    const roleMap = new Map(validRoleRows.map((r) => [r.code, r.id]));
    for (const rc of roles) {
      if (!roleMap.has(rc)) {
        return res.status(400).json({ error: `Invalid role code: ${rc}` });
      }
    }

    const emailCfg = getEmailConfigStatus();
    const shouldVerifyByEmail = emailCfg.configured && sendVerificationEmail;
    const rawVerifyToken = shouldVerifyByEmail ? generateSecureToken(32) : null;
    const verifyTokenHash = rawVerifyToken ? hashToken(rawVerifyToken) : null;
    const verifyExpiresAt = shouldVerifyByEmail
      ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
      : null;

    const passwordHash = hashPassword(password);
    const initialStatus = shouldVerifyByEmail ? 'PENDING_VERIFICATION' : 'ACTIVE';
    const isVerifiedFlag = shouldVerifyByEmail ? 0 : 1;

    const newUserId = db.transaction(() => {
      const ins = db
        .prepare(`
          INSERT INTO users (
            full_name, username, email, phone, password_hash, status, account_state,
            is_email_verified, verification_token_hash, verification_expires_at,
            responsibilities, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          fullName,
          username,
          email,
          phone || null,
          passwordHash,
          initialStatus,
          initialStatus,
          isVerifiedFlag,
          verifyTokenHash,
          verifyExpiresAt,
          responsibilities,
          req.user!.id
        );

      const uid = Number(ins.lastInsertRowid);
      const insertUR = db.prepare('INSERT INTO user_roles (user_id, role_id, assigned_by) VALUES (?, ?, ?)');
      const insertHist = db.prepare(
        'INSERT INTO role_assignment_history (target_user_id, role_code, action, performed_by, notes) VALUES (?, ?, ?, ?, ?)'
      );
      for (const rc of roles) {
        insertUR.run(uid, roleMap.get(rc)!, req.user!.id);
        insertHist.run(uid, rc, 'ASSIGNED', req.user!.id, 'Registered by IT Administrator');
      }
      return uid;
    })();

    let verificationDelivered = false;
    if (shouldVerifyByEmail && rawVerifyToken) {
      const verifyUrl = `${getBaseUrl(req)}/?verifyEmailToken=${encodeURIComponent(rawVerifyToken)}`;
      const mailOut = await sendRealEmail({
        to: email,
        subject: 'Verify Your Account — Mabira Secondary School SRMS',
        text: `Hello ${fullName},\n\nAn account (${username}) has been created for you at Mabira Secondary School Results Management System.\nPlease verify your email address within 24 hours:\n${verifyUrl}`,
        html: `<p>Hello <strong>${fullName}</strong>,</p><p>An account (<strong>@${username}</strong>) has been created for you at Mabira Secondary School SRMS.</p><p>Verify your email within 24 hours to activate sign-in:</p><p><a href="${verifyUrl}">${verifyUrl}</a></p>`,
      });
      verificationDelivered = mailOut.delivered;
    }

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'USER_REGISTERED_BY_IT_ADMIN',
      entityType: 'USER',
      entityId: newUserId,
      details: {
        registeredEmail: email,
        username,
        roles,
        emailVerificationRequired: shouldVerifyByEmail,
        verificationDelivered,
      },
      ipAddress: req.ip,
    });

    return res.status(201).json({
      userId: newUserId,
      username,
      status: initialStatus,
      message: shouldVerifyByEmail
        ? `Account created for ${fullName} (@${username}). Verification email ${verificationDelivered ? 'sent' : 'queued (SMTP error)'}.`
        : `Account created and activated for ${fullName} (@${username} · ${roles.join(', ')}).`,
    });
  });

  app.post('/api/users/:id/resend-verification', requireAuth, requirePermission('users.manage'), async (req: AuthenticatedRequest, res) => {
    const targetId = Number(req.params.id);
    const db = getDb();
    const target = db
      .prepare('SELECT id, full_name, username, email, is_email_verified FROM users WHERE id = ?')
      .get(targetId) as
      | { id: number; full_name: string; username: string | null; email: string; is_email_verified: number }
      | undefined;
    if (!target) return res.status(404).json({ error: 'User not found.' });
    if (!getEmailConfigStatus().configured) {
      return res.status(503).json({ error: 'SMTP email delivery is not configured on the server.' });
    }

    const rawToken = generateSecureToken(32);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    db.prepare(
      "UPDATE users SET verification_token_hash = ?, verification_expires_at = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(hashToken(rawToken), expiresAt, target.id);

    const verifyUrl = `${getBaseUrl(req)}/?verifyEmailToken=${encodeURIComponent(rawToken)}`;
    const sent = await sendRealEmail({
      to: target.email,
      subject: 'Email Verification — Mabira Secondary School SRMS',
      text: `Hello ${target.full_name},\n\nVerify your email address within 24 hours:\n${verifyUrl}`,
      html: `<p>Hello <strong>${target.full_name}</strong>,</p><p>Verify your email address within 24 hours:</p><p><a href="${verifyUrl}">${verifyUrl}</a></p>`,
    });

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'VERIFICATION_EMAIL_RESENT',
      entityType: 'USER',
      entityId: target.id,
      details: { delivered: sent.delivered },
      ipAddress: req.ip,
    });

    if (!sent.delivered) {
      return res.status(503).json({ error: sent.error || 'Failed to send verification email.' });
    }
    return res.json({ ok: true, message: `Verification email sent to ${target.email}.` });
  });

  app.put('/api/users/:id', requireAuth, requirePermission('users.manage'), (req: AuthenticatedRequest, res) => {
    const targetId = Number(req.params.id);
    const fullName = sanitizeText(req.body?.fullName, 120);
    const email = sanitizeText(req.body?.email, 160).toLowerCase();
    const username = sanitizeText(req.body?.username, 40).toLowerCase();
    const phone = sanitizeText(req.body?.phone, 40);
    const responsibilities = sanitizeText(req.body?.responsibilities, 300);

    if (!fullName || !isValidEmail(email) || !isValidUsername(username)) {
      return res.status(400).json({ error: 'Valid full name, email address, and username (3–40 chars) are required.' });
    }

    const db = getDb();
    const target = db.prepare('SELECT id FROM users WHERE id = ?').get(targetId);
    if (!target) return res.status(404).json({ error: 'User not found.' });

    const conflict = db
      .prepare('SELECT id FROM users WHERE (email = ? OR username = ?) AND id != ?')
      .get(email, username, targetId);
    if (conflict) {
      return res.status(409).json({ error: 'Another user already uses that email or username.' });
    }

    db.prepare(`
      UPDATE users
      SET full_name = ?, username = ?, email = ?, phone = ?, responsibilities = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(fullName, username, email, phone || null, responsibilities, targetId);

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'USER_PROFILE_UPDATED',
      entityType: 'USER',
      entityId: targetId,
      details: { email, username, responsibilities },
      ipAddress: req.ip,
    });

    return res.json({ ok: true, message: `Updated profile for ${fullName}.` });
  });

  app.patch('/api/users/:id/password', requireAuth, requirePermission('users.manage'), (req: AuthenticatedRequest, res) => {
    const targetId = Number(req.params.id);
    const password = String(req.body?.password || '');
    const pwCheck = validateStrongPassword(password);
    if (!pwCheck.valid) {
      return res.status(400).json({ error: pwCheck.message });
    }

    const db = getDb();
    const target = db.prepare('SELECT id, email, full_name FROM users WHERE id = ?').get(targetId) as
      | { id: number; email: string; full_name: string }
      | undefined;
    if (!target) return res.status(404).json({ error: 'User not found.' });

    const passwordHash = hashPassword(password);
    db.transaction(() => {
      db.prepare(`
        UPDATE users
        SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL, updated_at = datetime('now')
        WHERE id = ?
      `).run(passwordHash, targetId);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
    })();

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'USER_PASSWORD_RESET_BY_IT_ADMIN',
      entityType: 'USER',
      entityId: targetId,
      details: { targetEmail: target.email },
      ipAddress: req.ip,
    });

    res.json({ ok: true, message: `Password updated for ${target.full_name}.` });
  });

  app.put('/api/users/:id/roles', requireAuth, requirePermission('roles.assign'), (req: AuthenticatedRequest, res) => {
    const targetId = Number(req.params.id);
    const nextRoles = Array.isArray(req.body?.roles) ? Array.from(new Set(req.body.roles as RoleCode[])) : [];
    if (!Number.isInteger(targetId) || nextRoles.length === 0) {
      return res.status(400).json({ error: 'Valid user ID and at least one role are required.' });
    }

    const db = getDb();
    const targetUser = db.prepare('SELECT id, email FROM users WHERE id = ?').get(targetId) as
      | { id: number; email: string }
      | undefined;
    if (!targetUser) return res.status(404).json({ error: 'User not found.' });

    const allRoles = db.prepare('SELECT id, code FROM roles').all() as Array<{ id: number; code: RoleCode }>;
    const roleIdByCode = new Map(allRoles.map((r) => [r.code, r.id]));
    for (const rc of nextRoles) {
      if (!roleIdByCode.has(rc)) return res.status(400).json({ error: `Invalid role: ${rc}` });
    }

    const currentRows = db
      .prepare(`
        SELECT r.code
        FROM user_roles ur
        JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = ?
      `)
      .all(targetId) as Array<{ code: RoleCode }>;
    const currentSet = new Set(currentRows.map((r) => r.code));
    const nextSet = new Set(nextRoles);

    // Prevent creating duplicate IT Administrator accounts
    if (!currentSet.has('IT_ADMIN') && nextSet.has('IT_ADMIN')) {
      const otherAdmins = (
        db
          .prepare(`
            SELECT COUNT(*) AS c
            FROM user_roles ur
            JOIN roles r ON r.id = ur.role_id
            WHERE r.code = 'IT_ADMIN' AND ur.user_id != ?
          `)
          .get(targetId) as { c: number }
      ).c;
      if (otherAdmins > 0) {
        return res.status(409).json({
          error: 'A primary IT Administrator account already exists. Duplicate IT Administrator accounts are not permitted.',
        });
      }
    }

    // Prevent removing the last active IT_ADMIN
    if (currentSet.has('IT_ADMIN') && !nextSet.has('IT_ADMIN')) {
      const otherAdmins = (
        db
          .prepare(`
            SELECT COUNT(*) AS c
            FROM user_roles ur
            JOIN roles r ON r.id = ur.role_id
            JOIN users u ON u.id = ur.user_id
            WHERE r.code = 'IT_ADMIN' AND u.id != ? AND COALESCE(u.account_state, u.status) = 'ACTIVE'
          `)
          .get(targetId) as { c: number }
      ).c;
      if (otherAdmins === 0) {
        return res.status(400).json({ error: 'Cannot remove IT_ADMIN role from the last active IT Administrator.' });
      }
    }

    db.transaction(() => {
      const insertUR = db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by) VALUES (?, ?, ?)');
      const deleteUR = db.prepare('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?');
      const insertHist = db.prepare(
        'INSERT INTO role_assignment_history (target_user_id, role_code, action, performed_by, notes) VALUES (?, ?, ?, ?, ?)'
      );

      for (const rc of nextSet) {
        if (!currentSet.has(rc)) {
          insertUR.run(targetId, roleIdByCode.get(rc)!, req.user!.id);
          insertHist.run(targetId, rc, 'ASSIGNED', req.user!.id, 'Role updated by IT Administrator');
        }
      }
      for (const rc of currentSet) {
        if (!nextSet.has(rc)) {
          deleteUR.run(targetId, roleIdByCode.get(rc)!);
          insertHist.run(targetId, rc, 'REMOVED', req.user!.id, 'Role removed by IT Administrator');
        }
      }
    })();

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'USER_ROLES_UPDATED',
      entityType: 'USER',
      entityId: targetId,
      details: { previous: Array.from(currentSet), next: nextRoles },
      ipAddress: req.ip,
    });

    res.json({ ok: true, roles: nextRoles });
  });

  app.put('/api/users/:id/permissions', requireAuth, requirePermission('users.manage'), (req: AuthenticatedRequest, res) => {
    const targetId = Number(req.params.id);
    const validSet = new Set<string>(ALL_PERMISSIONS);
    const grant = Array.isArray(req.body?.grant)
      ? Array.from(new Set((req.body.grant as string[]).filter((p) => validSet.has(p))))
      : [];
    const revoke = Array.isArray(req.body?.revoke)
      ? Array.from(new Set((req.body.revoke as string[]).filter((p) => validSet.has(p) && !grant.includes(p))))
      : [];

    const db = getDb();
    const target = loadUserWithRoles(targetId);
    if (!target) return res.status(404).json({ error: 'User not found.' });
    if (target.roles.includes('IT_ADMIN')) {
      return res.status(400).json({ error: 'Primary IT Administrator retains full system privileges.' });
    }

    const jsonStr = grant.length === 0 && revoke.length === 0 ? null : JSON.stringify({ grant, revoke });
    db.prepare("UPDATE users SET custom_permissions_json = ?, updated_at = datetime('now') WHERE id = ?").run(
      jsonStr,
      targetId
    );

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'USER_PERMISSIONS_UPDATED',
      entityType: 'USER',
      entityId: targetId,
      details: { targetEmail: target.email, grant, revoke },
      ipAddress: req.ip,
    });

    res.json({
      ok: true,
      permissions: resolveEffectivePermissions(target.roles, jsonStr),
    });
  });

  app.patch('/api/users/:id/status', requireAuth, requirePermission('users.manage'), (req: AuthenticatedRequest, res) => {
    const targetId = Number(req.params.id);
    const nextStatus = req.body?.status;
    if (!['ACTIVE', 'SUSPENDED', 'DEACTIVATED'].includes(nextStatus)) {
      return res.status(400).json({ error: 'Status must be ACTIVE, SUSPENDED, or DEACTIVATED.' });
    }
    if (targetId === req.user!.id && nextStatus !== 'ACTIVE') {
      return res.status(400).json({ error: 'You cannot suspend or deactivate your own account.' });
    }

    const db = getDb();
    const target = loadUserWithRoles(targetId);
    if (!target) return res.status(404).json({ error: 'User not found.' });

    if (nextStatus !== 'ACTIVE' && target.roles.includes('IT_ADMIN')) {
      const otherAdmins = (
        db
          .prepare(`
            SELECT COUNT(*) AS c
            FROM user_roles ur
            JOIN roles r ON r.id = ur.role_id
            JOIN users u ON u.id = ur.user_id
            WHERE r.code = 'IT_ADMIN' AND u.id != ? AND COALESCE(u.account_state, u.status) = 'ACTIVE'
          `)
          .get(targetId) as { c: number }
      ).c;
      if (otherAdmins === 0) {
        return res.status(400).json({ error: 'Cannot suspend or deactivate the last active IT Administrator.' });
      }
    }

    const baseStatus = nextStatus === 'ACTIVE' ? 'ACTIVE' : 'SUSPENDED';
    db.transaction(() => {
      db.prepare(`
        UPDATE users
        SET status = ?,
            account_state = ?,
            deactivated_at = CASE WHEN ? = 'DEACTIVATED' THEN datetime('now') WHEN ? = 'ACTIVE' THEN NULL ELSE deactivated_at END,
            is_email_verified = CASE WHEN ? = 'ACTIVE' THEN 1 ELSE is_email_verified END,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(baseStatus, nextStatus, nextStatus, nextStatus, nextStatus, targetId);
      if (nextStatus !== 'ACTIVE') {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
      }
    })();

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: `USER_${nextStatus}`,
      entityType: 'USER',
      entityId: targetId,
      details: { targetEmail: target.email },
      ipAddress: req.ip,
    });

    res.json({ ok: true });
  });

  app.delete('/api/users/:id', requireAuth, requirePermission('users.manage'), (req: AuthenticatedRequest, res) => {
    const targetId = Number(req.params.id);
    if (targetId === req.user!.id) {
      return res.status(400).json({ error: 'You cannot delete your own account.' });
    }
    const db = getDb();
    const target = loadUserWithRoles(targetId);
    if (!target) return res.status(404).json({ error: 'User not found.' });
    if (target.roles.includes('IT_ADMIN')) {
      return res.status(400).json({ error: 'Remove IT_ADMIN role before deleting an administrator account.' });
    }

    db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'USER_DELETED',
      entityType: 'USER',
      entityId: targetId,
      details: { deletedEmail: target.email },
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // =========================================================================
  // SCHOOL IDENTITY & MEDIA MANAGEMENT (IT ADMIN ONLY)
  // =========================================================================
  app.put('/api/school/settings', requireAuth, requirePermission('system.settings.manage'), (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const b = req.body || {};
    const fields = {
      school_name: sanitizeText(b.school_name, 140) || 'Mabira Secondary School',
      district: sanitizeText(b.district, 120) || 'Kyerwa District Council',
      region: sanitizeText(b.region, 120) || 'Kagera Region',
      country: sanitizeText(b.country, 80) || 'Tanzania',
      address: sanitizeText(b.address, 200),
      phone_primary: sanitizeText(b.phone_primary, 40),
      phone_secondary: sanitizeText(b.phone_secondary, 40),
      email: sanitizeText(b.email, 160),
      motto: sanitizeText(b.motto, 200),
      registration_number: sanitizeText(b.registration_number, 80),
      headmaster_name: sanitizeText(b.headmaster_name, 120),
      headmaster_title: sanitizeText(b.headmaster_title, 80),
      report_header: sanitizeText(b.report_header, 300),
      report_footer: sanitizeText(b.report_footer, 300),
      primary_color: /^#[0-9A-Fa-f]{6}$/.test(b.primary_color) ? b.primary_color : '#064E3B',
      accent_color: /^#[0-9A-Fa-f]{6}$/.test(b.accent_color) ? b.accent_color : '#B45309',
      show_ambient_images: b.show_ambient_images ? 1 : 0,
      flying_image_interval_sec: Math.min(
        120,
        Math.max(2, Math.round(Number(b.flying_image_interval_sec) || 5))
      ),
    };

    const existingRow = db
      .prepare('SELECT flying_images_json FROM school_settings WHERE id = 1')
      .get() as { flying_images_json?: string } | undefined;
    let nextFlyingImagesJson = existingRow?.flying_images_json || '[]';

    if (Array.isArray(b.flying_images)) {
      const sanitizedList: FlyingImageItem[] = (b.flying_images as Array<Record<string, unknown>>)
        .filter(
          (item) =>
            item &&
            typeof item.url === 'string' &&
            (item.url.startsWith('/uploads/') || item.url.startsWith('/src/assets/'))
        )
        .slice(0, 12)
        .map((item, idx) => ({
          id: sanitizeText(item.id, 64) || `fly_${idx + 1}`,
          url: String(item.url),
          title: sanitizeText(item.title, 80),
          caption: sanitizeText(item.caption, 160),
        }));
      nextFlyingImagesJson = JSON.stringify(sanitizedList);
    }

    db.prepare(`
      UPDATE school_settings
      SET school_name = ?, district = ?, region = ?, country = ?, address = ?,
          phone_primary = ?, phone_secondary = ?, email = ?, motto = ?,
          registration_number = ?, headmaster_name = ?, headmaster_title = ?,
          report_header = ?, report_footer = ?, primary_color = ?, accent_color = ?,
          show_ambient_images = ?, flying_image_interval_sec = ?, flying_images_json = ?,
          updated_at = datetime('now')
      WHERE id = 1
    `).run(
      fields.school_name,
      fields.district,
      fields.region,
      fields.country,
      fields.address,
      fields.phone_primary,
      fields.phone_secondary,
      fields.email,
      fields.motto,
      fields.registration_number,
      fields.headmaster_name,
      fields.headmaster_title,
      fields.report_header,
      fields.report_footer,
      fields.primary_color,
      fields.accent_color,
      fields.show_ambient_images,
      fields.flying_image_interval_sec,
      nextFlyingImagesJson
    );

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'SCHOOL_SETTINGS_UPDATED',
      entityType: 'SCHOOL_SETTINGS',
      entityId: 1,
      ipAddress: req.ip,
    });

    const updated = hydrateSchoolSettings(
      db.prepare('SELECT * FROM school_settings WHERE id = 1').get() as Record<string, unknown> | undefined
    );
    res.json({ school: updated });
  });

  app.post(
    '/api/school/media/flying',
    requireAuth,
    requirePermission('system.media.manage'),
    imageUpload.fields([
      { name: 'files', maxCount: 12 },
      { name: 'file', maxCount: 1 },
    ]),
    (req: AuthenticatedRequest, res) => {
      const uploadedFilesMap = (req.files || {}) as Record<string, Express.Multer.File[]>;
      const files: Express.Multer.File[] = [
        ...(uploadedFilesMap.files || []),
        ...(uploadedFilesMap.file || []),
      ];
      if (files.length === 0) {
        return res.status(400).json({ error: 'Please select at least one valid PNG, JPEG, or WEBP image.' });
      }

      const db = getDb();
      const row = db
        .prepare('SELECT flying_images_json FROM school_settings WHERE id = 1')
        .get() as { flying_images_json?: string } | undefined;
      const current = parseFlyingImagesJson(row?.flying_images_json);

      const replaceId = sanitizeText(req.body?.replaceId || req.query?.replaceId, 64);
      const customTitle = sanitizeText(req.body?.title, 80);
      const customCaption = sanitizeText(req.body?.caption, 160);

      if (!replaceId && current.length + files.length > 12) {
        return res.status(400).json({
          error: `Maximum of 12 flying showcase photos supported (currently ${current.length}). Remove older photos before adding ${files.length} more.`,
        });
      }

      const validatedBuffers: Array<{ buffer: Buffer; ext: string; origName: string }> = [];
      for (const f of files) {
        const detected = detectImageType(f.buffer);
        if (!detected) {
          return res.status(400).json({
            error: `File "${sanitizeText(f.originalname, 80)}" is not a valid PNG, JPEG, or WEBP image.`,
          });
        }
        validatedBuffers.push({ buffer: f.buffer, ext: detected.ext, origName: f.originalname });
      }

      const addedItems: FlyingImageItem[] = [];
      for (let i = 0; i < validatedBuffers.length; i++) {
        const item = validatedBuffers[i];
        const filename = `school_flying_${crypto.randomUUID()}${item.ext}`;
        const destPath = path.resolve(UPLOADS_DIR, filename);
        if (!destPath.startsWith(UPLOADS_DIR + path.sep)) {
          return res.status(400).json({ error: 'Invalid upload destination.' });
        }
        fs.writeFileSync(destPath, item.buffer);
        const baseName = path
          .basename(item.origName, path.extname(item.origName))
          .replace(/[_-]+/g, ' ')
          .trim()
          .slice(0, 60);

        addedItems.push({
          id: replaceId && i === 0 ? replaceId : `fly_${crypto.randomUUID().slice(0, 8)}`,
          url: `/uploads/${filename}`,
          title: customTitle || baseName || `Campus Photo ${current.length + i + 1}`,
          caption: customCaption || 'Mabira Secondary School · Academic & Campus Life',
        });
      }

      let nextList: FlyingImageItem[];
      if (replaceId) {
        const idx = current.findIndex((c) => c.id === replaceId);
        if (idx >= 0) {
          const oldUrl = current[idx].url;
          nextList = [...current];
          nextList[idx] = {
            ...addedItems[0],
            title: customTitle || current[idx].title || addedItems[0].title,
            caption: customCaption || current[idx].caption || addedItems[0].caption,
          };
          if (oldUrl.startsWith('/uploads/')) {
            const oldFile = path.resolve(UPLOADS_DIR, path.basename(oldUrl));
            if (oldFile.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(oldFile)) {
              fs.unlinkSync(oldFile);
            }
          }
        } else {
          nextList = [...current, ...addedItems].slice(0, 12);
        }
      } else {
        nextList = [...current, ...addedItems].slice(0, 12);
      }

      db.prepare(
        "UPDATE school_settings SET flying_images_json = ?, updated_at = datetime('now') WHERE id = 1"
      ).run(JSON.stringify(nextList));

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'SCHOOL_FLYING_IMAGES_UPLOADED',
        entityType: 'SCHOOL_SETTINGS',
        entityId: 'flying',
        details: { addedCount: addedItems.length, totalCount: nextList.length },
        ipAddress: req.ip,
      });

      const school = hydrateSchoolSettings(
        db.prepare('SELECT * FROM school_settings WHERE id = 1').get() as Record<string, unknown> | undefined
      );
      res.json({ school, addedCount: addedItems.length });
    }
  );

  app.delete(
    '/api/school/media/flying/:imageId',
    requireAuth,
    requirePermission('system.media.manage'),
    (req: AuthenticatedRequest, res) => {
      const imageId = sanitizeText(req.params.imageId, 64);
      const db = getDb();
      const row = db
        .prepare('SELECT flying_images_json FROM school_settings WHERE id = 1')
        .get() as { flying_images_json?: string } | undefined;
      const current = parseFlyingImagesJson(row?.flying_images_json);
      const target = current.find((img) => img.id === imageId);
      if (!target) {
        return res.status(404).json({ error: 'Flying showcase photo not found.' });
      }

      const nextList = current.filter((img) => img.id !== imageId);
      db.prepare(
        "UPDATE school_settings SET flying_images_json = ?, updated_at = datetime('now') WHERE id = 1"
      ).run(JSON.stringify(nextList));

      if (target.url.startsWith('/uploads/')) {
        const full = path.resolve(UPLOADS_DIR, path.basename(target.url));
        if (full.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(full)) {
          fs.unlinkSync(full);
        }
      }

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'SCHOOL_FLYING_IMAGE_REMOVED',
        entityType: 'SCHOOL_SETTINGS',
        entityId: imageId,
        ipAddress: req.ip,
      });

      const school = hydrateSchoolSettings(
        db.prepare('SELECT * FROM school_settings WHERE id = 1').get() as Record<string, unknown> | undefined
      );
      res.json({ school });
    }
  );

  app.post(
    '/api/school/media/:slot',
    requireAuth,
    requirePermission('system.media.manage'),
    imageUpload.single('file'),
    (req: AuthenticatedRequest, res) => {
      const slot = req.params.slot;
      const columnMap: Record<string, string> = {
        logo: 'logo_url',
        national_logo: 'national_logo_url',
        hero: 'hero_image_url',
        study: 'study_image_url',
      };
      const column = columnMap[slot];
      if (!column) return res.status(400).json({ error: 'Invalid media slot.' });
      if (!req.file) return res.status(400).json({ error: 'Image file is required.' });

      const detected = detectImageType(req.file.buffer);
      if (!detected) {
        return res.status(400).json({ error: 'Only valid PNG, JPEG, or WEBP image files are permitted.' });
      }

      const filename = `school_${slot}_${crypto.randomUUID()}${detected.ext}`;
      const destPath = path.resolve(UPLOADS_DIR, filename);
      if (!destPath.startsWith(UPLOADS_DIR + path.sep)) {
        return res.status(400).json({ error: 'Invalid upload destination.' });
      }

      fs.writeFileSync(destPath, req.file.buffer);
      const urlPath = `/uploads/${filename}`;
      const db = getDb();
      db.prepare(`UPDATE school_settings SET ${column} = ?, updated_at = datetime('now') WHERE id = 1`).run(urlPath);

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'SCHOOL_IMAGE_UPLOADED',
        entityType: 'SCHOOL_SETTINGS',
        entityId: slot,
        details: { urlPath },
        ipAddress: req.ip,
      });

      const school = hydrateSchoolSettings(
        db.prepare('SELECT * FROM school_settings WHERE id = 1').get() as Record<string, unknown> | undefined
      );
      res.json({ school, urlPath });
    }
  );

  app.delete('/api/school/media/:slot', requireAuth, requirePermission('system.media.manage'), (req: AuthenticatedRequest, res) => {
    const slot = req.params.slot;
    const columnMap: Record<string, string> = {
      logo: 'logo_url',
      national_logo: 'national_logo_url',
      hero: 'hero_image_url',
      study: 'study_image_url',
    };
    const column = columnMap[slot];
    if (!column) return res.status(400).json({ error: 'Invalid media slot.' });

    const db = getDb();
    db.prepare(`UPDATE school_settings SET ${column} = '', updated_at = datetime('now') WHERE id = 1`).run();

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'SCHOOL_IMAGE_REMOVED',
      entityType: 'SCHOOL_SETTINGS',
      entityId: slot,
      ipAddress: req.ip,
    });

    const school = hydrateSchoolSettings(
      db.prepare('SELECT * FROM school_settings WHERE id = 1').get() as Record<string, unknown> | undefined
    );
    res.json({ school });
  });

  // =========================================================================
  // ACADEMIC STRUCTURE (YEARS, CLASSES, SUBJECTS, COMBINATIONS, ASSIGNMENTS)
  // =========================================================================
  app.get('/api/academic/overview', requireAuth, (_req, res) => {
    const db = getDb();
    const years = db.prepare('SELECT * FROM academic_years ORDER BY name DESC').all();
    const classes = db
      .prepare(`
        SELECT c.*, ay.name AS academic_year_name, u.full_name AS class_teacher_name
        FROM classes c
        JOIN academic_years ay ON ay.id = c.academic_year_id
        LEFT JOIN users u ON u.id = c.class_teacher_id
        ORDER BY ay.name DESC, c.form_level ASC, c.stream ASC
      `)
      .all();
    const subjects = db.prepare('SELECT * FROM subjects ORDER BY level ASC, is_compulsory DESC, name ASC').all();
    const combinations = db.prepare('SELECT * FROM combinations ORDER BY cluster ASC, code ASC').all();
    const gradingProfiles = db.prepare('SELECT * FROM grading_profiles ORDER BY level ASC, id ASC').all();
    const teachers = db
      .prepare(`
        SELECT DISTINCT u.id, u.full_name, u.email
        FROM users u
        JOIN user_roles ur ON ur.user_id = u.id
        JOIN roles r ON r.id = ur.role_id
        WHERE u.status = 'ACTIVE' AND r.code IN ('TEACHER', 'ACADEMIC_MASTER', 'EXAM_MASTER', 'IT_ADMIN')
        ORDER BY u.full_name ASC
      `)
      .all();
    const assignments = db
      .prepare(`
        SELECT ta.*, u.full_name AS teacher_name, c.name AS class_name, c.stream, c.form_level,
               sub.code AS subject_code, sub.name AS subject_name, ay.name AS academic_year_name
        FROM teacher_assignments ta
        JOIN users u ON u.id = ta.teacher_user_id
        JOIN classes c ON c.id = ta.class_id
        JOIN subjects sub ON sub.id = ta.subject_id
        JOIN academic_years ay ON ay.id = ta.academic_year_id
        ORDER BY ay.name DESC, c.form_level ASC, sub.name ASC
      `)
      .all();

    res.json({
      years,
      classes,
      subjects,
      combinations,
      gradingProfiles,
      teachers,
      assignments,
    });
  });

  app.post('/api/academic/years', requireAuth, requirePermission('academic.years.manage'), (req: AuthenticatedRequest, res) => {
    const name = sanitizeText(req.body?.name, 20);
    const copyClassesFromYearId = req.body?.copyClassesFromYearId ? Number(req.body.copyClassesFromYearId) : null;
    if (!name) return res.status(400).json({ error: 'Academic year name is required (e.g., 2027).' });

    const db = getDb();
    try {
      const yearId = db.transaction(() => {
        const ins = db.prepare("INSERT INTO academic_years (name, is_current, status) VALUES (?, 0, 'ACTIVE')").run(name);
        const yid = Number(ins.lastInsertRowid);
        if (copyClassesFromYearId) {
          const prevClasses = db
            .prepare('SELECT form_level, level, name, stream FROM classes WHERE academic_year_id = ?')
            .all(copyClassesFromYearId) as Array<{ form_level: number; level: string; name: string; stream: string }>;
          const insCls = db.prepare(
            'INSERT INTO classes (form_level, level, name, stream, academic_year_id) VALUES (?, ?, ?, ?, ?)'
          );
          for (const pc of prevClasses) {
            insCls.run(pc.form_level, pc.level, pc.name, pc.stream, yid);
          }
        }
        return yid;
      })();

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'ACADEMIC_YEAR_CREATED',
        entityType: 'ACADEMIC_YEAR',
        entityId: yearId,
        details: { name },
        ipAddress: req.ip,
      });
      res.status(201).json({ id: yearId });
    } catch {
      res.status(409).json({ error: 'Academic year already exists.' });
    }
  });

  app.patch('/api/academic/years/:id/activate', requireAuth, requirePermission('academic.years.manage'), (req: AuthenticatedRequest, res) => {
    const yearId = Number(req.params.id);
    const db = getDb();
    db.transaction(() => {
      db.prepare('UPDATE academic_years SET is_current = 0').run();
      db.prepare("UPDATE academic_years SET is_current = 1, status = 'ACTIVE' WHERE id = ?").run(yearId);
    })();
    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'ACADEMIC_YEAR_ACTIVATED',
      entityType: 'ACADEMIC_YEAR',
      entityId: yearId,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  app.post('/api/academic/classes', requireAuth, requirePermission('academic.classes.manage'), (req: AuthenticatedRequest, res) => {
    const formLevel = Number(req.body?.form_level);
    const stream = '';
    const academicYearId = Number(req.body?.academic_year_id);
    const classTeacherId = req.body?.class_teacher_id ? Number(req.body.class_teacher_id) : null;

    if (!Number.isInteger(formLevel) || formLevel < 1 || formLevel > 6 || !academicYearId) {
      return res.status(400).json({ error: 'Valid Form (1-6) and Academic Year are required.' });
    }

    const level = formLevel <= 4 ? 'O_LEVEL' : 'A_LEVEL';
    const roman = ['I', 'II', 'III', 'IV', 'V', 'VI'][formLevel - 1];
    const name = `Form ${roman}`;

    const db = getDb();
    try {
      const ins = db
        .prepare(
          'INSERT INTO classes (form_level, level, name, stream, academic_year_id, class_teacher_id) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(formLevel, level, name, stream, academicYearId, classTeacherId);
      res.status(201).json({ id: Number(ins.lastInsertRowid) });
    } catch {
      res.status(409).json({ error: `${name} already exists for this academic year.` });
    }
  });

  app.put('/api/academic/classes/:id', requireAuth, requirePermission('academic.classes.manage'), (req, res) => {
    const classId = Number(req.params.id);
    const classTeacherId = req.body?.class_teacher_id ? Number(req.body.class_teacher_id) : null;
    const db = getDb();
    db.prepare("UPDATE classes SET stream = '', class_teacher_id = ? WHERE id = ?").run(
      classTeacherId,
      classId
    );
    res.json({ ok: true });
  });

  app.post('/api/academic/subjects', requireAuth, requirePermission('academic.subjects.manage'), (req: AuthenticatedRequest, res) => {
    const code = sanitizeText(req.body?.code, 20).toUpperCase();
    const name = sanitizeText(req.body?.name, 120);
    const level = req.body?.level;
    const category = req.body?.category;
    const isCompulsory = req.body?.is_compulsory ? 1 : 0;

    if (!code || !name || !['O_LEVEL', 'A_LEVEL', 'BOTH'].includes(level)) {
      return res.status(400).json({ error: 'Valid subject code, name, and level are required.' });
    }
    const db = getDb();
    try {
      const ins = db
        .prepare('INSERT INTO subjects (code, name, level, category, is_compulsory) VALUES (?, ?, ?, ?, ?)')
        .run(code, name, level, category || 'ELECTIVE', isCompulsory);
      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'SUBJECT_CREATED',
        entityType: 'SUBJECT',
        entityId: ins.lastInsertRowid as number,
        details: { code, name, level },
        ipAddress: req.ip,
      });
      res.status(201).json({ id: Number(ins.lastInsertRowid) });
    } catch {
      res.status(409).json({ error: 'Subject code already exists.' });
    }
  });

  app.post('/api/academic/combinations', requireAuth, requirePermission('academic.combinations.manage'), (req: AuthenticatedRequest, res) => {
    const code = sanitizeText(req.body?.code, 20).toUpperCase();
    const name = sanitizeText(req.body?.name, 160);
    const cluster = sanitizeText(req.body?.cluster, 80) || 'Sciences & STEM';
    const principalIds = Array.isArray(req.body?.principal_subject_ids)
      ? req.body.principal_subject_ids.map(Number).filter(Number.isInteger)
      : [];
    const subsidiaryIds = Array.isArray(req.body?.subsidiary_subject_ids)
      ? req.body.subsidiary_subject_ids.map(Number).filter(Number.isInteger)
      : [];

    if (!code || !name || principalIds.length < 3) {
      return res.status(400).json({
        error: 'Combination code, name, and at least 3 principal subjects are required.',
      });
    }

    const db = getDb();
    try {
      const ins = db
        .prepare(
          'INSERT INTO combinations (code, name, cluster, principal_subject_ids_json, subsidiary_subject_ids_json) VALUES (?, ?, ?, ?, ?)'
        )
        .run(code, name, cluster, JSON.stringify(principalIds), JSON.stringify(subsidiaryIds));

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'COMBINATION_CREATED',
        entityType: 'COMBINATION',
        entityId: Number(ins.lastInsertRowid),
        details: { code, name, cluster },
        ipAddress: req.ip,
      });
      res.status(201).json({ id: Number(ins.lastInsertRowid) });
    } catch {
      res.status(409).json({ error: `Combination ${code} already exists.` });
    }
  });

  app.put('/api/academic/combinations/:id', requireAuth, requirePermission('academic.combinations.manage'), (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const code = sanitizeText(req.body?.code, 20).toUpperCase();
    const name = sanitizeText(req.body?.name, 160);
    const cluster = sanitizeText(req.body?.cluster, 80);
    const principalIds = Array.isArray(req.body?.principal_subject_ids)
      ? req.body.principal_subject_ids.map(Number).filter(Number.isInteger)
      : [];
    const subsidiaryIds = Array.isArray(req.body?.subsidiary_subject_ids)
      ? req.body.subsidiary_subject_ids.map(Number).filter(Number.isInteger)
      : [];
    const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : 1;

    if (!code || !name || principalIds.length < 3) {
      return res.status(400).json({ error: 'Combination requires code, name, and at least 3 principal subjects.' });
    }

    const db = getDb();
    db.prepare(`
      UPDATE combinations
      SET code = ?, name = ?, cluster = ?, principal_subject_ids_json = ?, subsidiary_subject_ids_json = ?, is_active = ?
      WHERE id = ?
    `).run(code, name, cluster, JSON.stringify(principalIds), JSON.stringify(subsidiaryIds), isActive, id);

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'COMBINATION_UPDATED',
      entityType: 'COMBINATION',
      entityId: id,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  app.post('/api/academic/teacher-assignments', requireAuth, requirePermission('academic.teachers.assign'), (req: AuthenticatedRequest, res) => {
    const teacherUserId = Number(req.body?.teacher_user_id);
    const classId = Number(req.body?.class_id);
    const subjectId = Number(req.body?.subject_id);
    const academicYearId = Number(req.body?.academic_year_id);

    if (!teacherUserId || !classId || !subjectId || !academicYearId) {
      return res.status(400).json({ error: 'Teacher, class, subject, and academic year are required.' });
    }
    const db = getDb();
    try {
      const ins = db
        .prepare(
          'INSERT INTO teacher_assignments (teacher_user_id, class_id, subject_id, academic_year_id) VALUES (?, ?, ?, ?)'
        )
        .run(teacherUserId, classId, subjectId, academicYearId);
      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'TEACHER_ASSIGNED',
        entityType: 'TEACHER_ASSIGNMENT',
        entityId: Number(ins.lastInsertRowid),
        details: { teacherUserId, classId, subjectId },
        ipAddress: req.ip,
      });
      res.status(201).json({ id: Number(ins.lastInsertRowid) });
    } catch {
      res.status(409).json({ error: 'This teacher is already assigned to this class and subject.' });
    }
  });

  app.delete('/api/academic/teacher-assignments/:id', requireAuth, requirePermission('academic.teachers.assign'), (req, res) => {
    getDb().prepare('DELETE FROM teacher_assignments WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  // =========================================================================
  // STUDENTS & PARENTS
  // =========================================================================
  app.get('/api/students', requireAuth, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const yearId = req.query.academicYearId ? Number(req.query.academicYearId) : null;
    const classId = req.query.classId ? Number(req.query.classId) : null;
    const level = req.query.level ? String(req.query.level) : null;
    const search = sanitizeText(req.query.search, 100);

    const where: string[] = ['1=1'];
    const params: Array<string | number> = [];

    if (yearId) {
      where.push('s.academic_year_id = ?');
      params.push(yearId);
    }
    if (classId) {
      where.push('s.class_id = ?');
      params.push(classId);
    }
    if (level && ['O_LEVEL', 'A_LEVEL'].includes(level)) {
      where.push('c.level = ?');
      params.push(level);
    }
    if (search) {
      where.push('(s.full_name LIKE ? OR s.admission_number LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }

    const students = db
      .prepare(`
        SELECT s.*, c.name AS class_name, c.stream, c.form_level, c.level,
               ay.name AS academic_year_name, comb.code AS combination_code, comb.name AS combination_name
        FROM students s
        JOIN classes c ON c.id = s.class_id
        JOIN academic_years ay ON ay.id = s.academic_year_id
        LEFT JOIN combinations comb ON comb.id = s.combination_id
        WHERE ${where.join(' AND ')}
        ORDER BY c.form_level ASC, c.stream ASC, s.full_name ASC
      `)
      .all(...params) as Array<Record<string, unknown>>;

    const parents = db.prepare('SELECT * FROM parents').all() as Array<Record<string, unknown>>;
    const parentsByStudent = new Map<number, Array<Record<string, unknown>>>();
    for (const p of parents) {
      const sid = p.student_id as number;
      const list = parentsByStudent.get(sid) ?? [];
      list.push(p);
      parentsByStudent.set(sid, list);
    }

    const enrollments = db
      .prepare(`
        SELECT ss.student_id, ss.subject_id, ss.is_exempted, sub.code, sub.name
        FROM student_subjects ss
        JOIN subjects sub ON sub.id = ss.subject_id
      `)
      .all() as Array<{ student_id: number; subject_id: number; is_exempted: number; code: string; name: string }>;
    const subsByStudent = new Map<number, Array<{ subject_id: number; is_exempted: number; code: string; name: string }>>();
    for (const e of enrollments) {
      const list = subsByStudent.get(e.student_id) ?? [];
      list.push({ subject_id: e.subject_id, is_exempted: e.is_exempted, code: e.code, name: e.name });
      subsByStudent.set(e.student_id, list);
    }

    res.json({
      students: students.map((st) => ({
        ...st,
        parents: parentsByStudent.get(st.id as number) ?? [],
        subjects: subsByStudent.get(st.id as number) ?? [],
      })),
    });
  });

  app.post('/api/students', requireAuth, requirePermission('academic.students.manage'), (req: AuthenticatedRequest, res) => {
    const b = req.body || {};
    const admissionNumber = sanitizeText(b.admission_number, 40).toUpperCase();
    const fullName = sanitizeText(b.full_name, 140);
    const gender = b.gender as Gender;
    const boardingStatus = b.boarding_status === 'BOARDING' ? 'BOARDING' : 'DAY';
    const classId = Number(b.class_id);
    const academicYearId = Number(b.academic_year_id);
    const combinationId = b.combination_id ? Number(b.combination_id) : null;
    const dob = sanitizeText(b.date_of_birth, 30) || null;
    const subjectIds = Array.isArray(b.subject_ids) ? b.subject_ids.map(Number).filter(Number.isInteger) : [];

    if (!admissionNumber || !fullName || !['M', 'F'].includes(gender) || !classId || !academicYearId) {
      return res.status(400).json({
        error: 'Admission number, full name, gender (M/F), class, and academic year are required.',
      });
    }

    const db = getDb();
    const cls = db.prepare('SELECT id, level FROM classes WHERE id = ?').get(classId) as
      | { id: number; level: string }
      | undefined;
    if (!cls) return res.status(404).json({ error: 'Selected class not found.' });

    if (cls.level === 'A_LEVEL' && !combinationId) {
      return res.status(400).json({ error: 'A-Level students must be registered with an approved subject combination.' });
    }

    try {
      const studentId = db.transaction(() => {
        const ins = db
          .prepare(`
            INSERT INTO students (
              admission_number, full_name, gender, date_of_birth, boarding_status,
              class_id, academic_year_id, combination_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(admissionNumber, fullName, gender, dob, boardingStatus, classId, academicYearId, combinationId);

        const sid = Number(ins.lastInsertRowid);
        const insSub = db.prepare(
          'INSERT OR IGNORE INTO student_subjects (student_id, subject_id, academic_year_id, is_exempted) VALUES (?, ?, ?, 0)'
        );

        if (cls.level === 'A_LEVEL' && combinationId) {
          const combo = db
            .prepare('SELECT principal_subject_ids_json, subsidiary_subject_ids_json FROM combinations WHERE id = ?')
            .get(combinationId) as { principal_subject_ids_json: string; subsidiary_subject_ids_json: string } | undefined;
          if (combo) {
            for (const pid of JSON.parse(combo.principal_subject_ids_json) as number[]) {
              insSub.run(sid, pid, academicYearId);
            }
            for (const subId of JSON.parse(combo.subsidiary_subject_ids_json) as number[]) {
              insSub.run(sid, subId, academicYearId);
            }
          }
        } else if (subjectIds.length > 0) {
          for (const subId of subjectIds) insSub.run(sid, subId, academicYearId);
        } else {
          // Auto-enroll core compulsory O-Level subjects
          const core = db
            .prepare("SELECT id FROM subjects WHERE level IN ('O_LEVEL', 'BOTH') AND is_compulsory = 1")
            .all() as Array<{ id: number }>;
          for (const c of core) insSub.run(sid, c.id, academicYearId);
        }

        if (b.parent_name && (b.parent_phone || b.parent_email)) {
          db.prepare(
            'INSERT INTO parents (student_id, full_name, relationship, phone, email) VALUES (?, ?, ?, ?, ?)'
          ).run(
            sid,
            sanitizeText(b.parent_name, 120),
            sanitizeText(b.parent_relationship, 40) || 'Parent / Guardian',
            sanitizeText(b.parent_phone, 40) || null,
            isValidEmail(b.parent_email) ? String(b.parent_email).trim().toLowerCase() : null
          );
        }

        return sid;
      })();

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'STUDENT_REGISTERED',
        entityType: 'STUDENT',
        entityId: studentId,
        details: { admissionNumber, fullName },
        ipAddress: req.ip,
      });

      res.status(201).json({ id: studentId });
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE')) {
        return res.status(409).json({ error: `Admission number ${admissionNumber} is already registered.` });
      }
      throw err;
    }
  });

  app.put('/api/students/:id', requireAuth, requirePermission('academic.students.manage'), (req: AuthenticatedRequest, res) => {
    const sid = Number(req.params.id);
    const b = req.body || {};
    const fullName = sanitizeText(b.full_name, 140);
    const gender = b.gender as Gender;
    const boardingStatus = b.boarding_status === 'BOARDING' ? 'BOARDING' : 'DAY';
    const classId = Number(b.class_id);
    const combinationId = b.combination_id ? Number(b.combination_id) : null;
    const status = ['ACTIVE', 'GRADUATED', 'TRANSFERRED'].includes(b.status) ? b.status : 'ACTIVE';
    const subjectIds = Array.isArray(b.subject_ids) ? b.subject_ids.map(Number).filter(Number.isInteger) : null;

    if (!fullName || !['M', 'F'].includes(gender) || !classId) {
      return res.status(400).json({ error: 'Full name, gender, and class are required.' });
    }

    const db = getDb();
    const existing = db.prepare('SELECT id, academic_year_id FROM students WHERE id = ?').get(sid) as
      | { id: number; academic_year_id: number }
      | undefined;
    if (!existing) return res.status(404).json({ error: 'Student not found.' });

    db.transaction(() => {
      db.prepare(`
        UPDATE students
        SET full_name = ?, gender = ?, boarding_status = ?, class_id = ?, combination_id = ?, status = ?
        WHERE id = ?
      `).run(fullName, gender, boardingStatus, classId, combinationId, status, sid);

      if (subjectIds !== null) {
        db.prepare('DELETE FROM student_subjects WHERE student_id = ? AND academic_year_id = ?').run(
          sid,
          existing.academic_year_id
        );
        const insSub = db.prepare(
          'INSERT OR IGNORE INTO student_subjects (student_id, subject_id, academic_year_id, is_exempted) VALUES (?, ?, ?, 0)'
        );
        for (const subId of subjectIds) {
          insSub.run(sid, subId, existing.academic_year_id);
        }
      }
    })();

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'STUDENT_UPDATED',
      entityType: 'STUDENT',
      entityId: sid,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  app.post('/api/students/:id/parents', requireAuth, requirePermission('parents.manage'), (req: AuthenticatedRequest, res) => {
    const sid = Number(req.params.id);
    const fullName = sanitizeText(req.body?.full_name, 120);
    const relationship = sanitizeText(req.body?.relationship, 40) || 'Parent / Guardian';
    const phone = sanitizeText(req.body?.phone, 40);
    const email = sanitizeText(req.body?.email, 160).toLowerCase();

    if (!fullName || (!phone && !email)) {
      return res.status(400).json({ error: 'Parent name and at least a phone number or email address are required.' });
    }
    if (email && !isValidEmail(email)) {
      return res.status(400).json({ error: 'Invalid parent email address.' });
    }

    const db = getDb();
    const ins = db
      .prepare('INSERT INTO parents (student_id, full_name, relationship, phone, email) VALUES (?, ?, ?, ?, ?)')
      .run(sid, fullName, relationship, phone || null, email || null);

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'PARENT_ADDED',
      entityType: 'PARENT',
      entityId: Number(ins.lastInsertRowid),
      details: { studentId: sid },
      ipAddress: req.ip,
    });
    res.status(201).json({ id: Number(ins.lastInsertRowid) });
  });

  app.post(
    '/api/students/:id/photo',
    requireAuth,
    requirePermission('academic.students.manage', 'reports.generate', 'certificates.view'),
    imageUpload.single('file'),
    (req: AuthenticatedRequest, res) => {
      const sid = Number(req.params.id);
      if (!req.file) return res.status(400).json({ error: 'Student photo file is required.' });
      const detected = detectImageType(req.file.buffer);
      if (!detected) {
        return res.status(400).json({ error: 'Only valid PNG, JPEG, or WEBP image files are permitted.' });
      }

      const db = getDb();
      const student = db.prepare('SELECT id, full_name FROM students WHERE id = ?').get(sid) as
        | { id: number; full_name: string }
        | undefined;
      if (!student) return res.status(404).json({ error: 'Student not found.' });

      const filename = `student_${sid}_${crypto.randomUUID()}${detected.ext}`;
      const destPath = path.resolve(UPLOADS_DIR, filename);
      if (!destPath.startsWith(UPLOADS_DIR + path.sep)) {
        return res.status(400).json({ error: 'Invalid upload destination.' });
      }
      fs.writeFileSync(destPath, req.file.buffer);
      const urlPath = `/uploads/${filename}`;
      db.prepare('UPDATE students SET photo_url = ? WHERE id = ?').run(urlPath, sid);

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'STUDENT_PHOTO_UPLOADED',
        entityType: 'STUDENT',
        entityId: sid,
        details: { urlPath },
        ipAddress: req.ip,
      });

      res.json({ ok: true, photo_url: urlPath });
    }
  );

  app.delete(
    '/api/students/:id/photo',
    requireAuth,
    requirePermission('academic.students.manage', 'reports.generate', 'certificates.view'),
    (req: AuthenticatedRequest, res) => {
      const sid = Number(req.params.id);
      const db = getDb();
      db.prepare("UPDATE students SET photo_url = '' WHERE id = ?").run(sid);
      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'STUDENT_PHOTO_REMOVED',
        entityType: 'STUDENT',
        entityId: sid,
        ipAddress: req.ip,
      });
      res.json({ ok: true });
    }
  );

  app.delete('/api/parents/:id', requireAuth, requirePermission('parents.manage'), (req, res) => {
    getDb().prepare('DELETE FROM parents WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  // =========================================================================
  // GRADING RULES, EXAMINATIONS & APPROVAL WORKFLOW
  // =========================================================================
  app.put('/api/grading-profiles/:id', requireAuth, requirePermission('exams.rules.manage'), (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const rules = req.body?.rules;
    const verificationNotes = sanitizeText(req.body?.verification_notes, 500);
    const verified = req.body?.verified_against_necta ? 1 : 0;

    if (!rules || !Array.isArray(rules.gradeBands) || !Array.isArray(rules.divisionBands)) {
      return res.status(400).json({ error: 'Valid grading bands and division bands are required.' });
    }

    const db = getDb();
    db.prepare(`
      UPDATE grading_profiles
      SET rules_json = ?, verified_against_necta = ?, verification_notes = ?, updated_by = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(JSON.stringify(rules), verified, verificationNotes, req.user!.id, id);

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'GRADING_RULES_UPDATED',
      entityType: 'GRADING_PROFILE',
      entityId: id,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // =========================================================================
  // SUBJECT ASSESSMENT FORMATS & PRACTICAL CONFIGURATION (NECTA + SCHOOL)
  // =========================================================================
  app.get('/api/assessment-formats', requireAuth, (req, res) => {
    const level =
      req.query.level === 'O_LEVEL' || req.query.level === 'A_LEVEL'
        ? req.query.level
        : undefined;
    const subjectId = req.query.subjectId ? Number(req.query.subjectId) : undefined;
    const formats = listAssessmentFormatsWithComponents(getDb(), { level, subjectId });
    res.json({ formats });
  });

  app.post(
    '/api/assessment-formats',
    requireAuth,
    requirePermission('exams.rules.manage'),
    (req: AuthenticatedRequest, res) => {
      const b = req.body || {};
      const subjectId = Number(b.subjectId);
      const level = b.level === 'A_LEVEL' ? 'A_LEVEL' : b.level === 'O_LEVEL' ? 'O_LEVEL' : null;
      const examCategory = sanitizeText(b.examCategory, 40) || (level === 'A_LEVEL' ? 'ACSEE' : 'CSEE');
      const formatName = sanitizeText(b.formatName, 160);
      const aggregationMode = (
        ['SINGLE_PAPER', 'RAW_SUM_TO_100', 'WEIGHTED_COMPONENTS', 'BEST_COMPONENTS'].includes(
          b.aggregationMode
        )
          ? b.aggregationMode
          : 'RAW_SUM_TO_100'
      ) as AggregationMode;
      const requiresAll = b.requiresAllRequiredComponents !== false ? 1 : 0;
      const notes = sanitizeText(b.notes, 600);
      const officialDocRef = sanitizeText(b.officialDocRef, 200) || 'School Configurable Assessment Structure';
      const officialDocUrl = sanitizeText(b.officialDocUrl, 300);
      const components = Array.isArray(b.components) ? b.components : [];

      if (!subjectId || !level || !formatName || components.length === 0) {
        return res.status(400).json({
          error: 'Subject, level, format name, and at least one assessment component are required.',
        });
      }

      const validTypes: AssessmentComponentType[] = ['THEORY', 'PRACTICAL', 'OTHER', 'CA'];
      let totalRawMarks = 0;
      for (const comp of components) {
        const maxM = Number(comp.maxMarks);
        if (!comp.paperCode || !comp.componentName || !validTypes.includes(comp.componentType) || !Number.isFinite(maxM) || maxM <= 0) {
          return res.status(400).json({
            error: 'Each component must have a valid paper code, name, type, and positive max marks.',
          });
        }
        totalRawMarks += maxM;
      }

      const db = getDb();
      const formatId = db.transaction(() => {
        const ins = db
          .prepare(`
            INSERT INTO subject_assessment_formats (
              subject_id, level, exam_category, format_name, source_authority,
              official_doc_ref, official_doc_url, aggregation_mode, total_raw_marks,
              requires_all_required_components, notes, is_default, is_active
            ) VALUES (?, ?, ?, ?, 'SCHOOL_CONFIGURABLE', ?, ?, ?, ?, ?, ?, 0, 1)
          `)
          .run(
            subjectId,
            level,
            examCategory,
            formatName,
            officialDocRef,
            officialDocUrl,
            aggregationMode,
            Math.round(totalRawMarks * 100) / 100,
            requiresAll,
            notes
          );
        const fid = Number(ins.lastInsertRowid);
        const insComp = db.prepare(`
          INSERT INTO subject_assessment_components (
            format_id, paper_code, component_name, component_type, max_marks,
            weight_percent, duration_minutes, is_required, rubric_summary, sort_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        components.forEach((c: Record<string, unknown>, idx: number) => {
          insComp.run(
            fid,
            sanitizeText(c.paperCode, 30),
            sanitizeText(c.componentName, 120),
            c.componentType,
            Number(c.maxMarks),
            c.weightPercent !== null && c.weightPercent !== undefined && c.weightPercent !== ''
              ? Number(c.weightPercent)
              : null,
            c.durationMinutes ? Number(c.durationMinutes) : null,
            c.isRequired === false ? 0 : 1,
            sanitizeText(c.rubricSummary, 400),
            idx + 1
          );
        });
        return fid;
      })();

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'ASSESSMENT_FORMAT_CREATED',
        entityType: 'SUBJECT_ASSESSMENT_FORMAT',
        entityId: formatId,
        details: { subjectId, level, formatName, aggregationMode },
        ipAddress: req.ip,
      });
      res.status(201).json({ id: formatId });
    }
  );

  app.put(
    '/api/assessment-formats/:id',
    requireAuth,
    requirePermission('exams.rules.manage'),
    (req: AuthenticatedRequest, res) => {
      const formatId = Number(req.params.id);
      const b = req.body || {};
      const db = getDb();
      const existing = db
        .prepare('SELECT id, format_name, aggregation_mode, requires_all_required_components, notes FROM subject_assessment_formats WHERE id = ?')
        .get(formatId) as
        | {
            id: number;
            format_name: string;
            aggregation_mode: AggregationMode;
            requires_all_required_components: number;
            notes: string;
          }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Assessment format not found.' });

      const formatName = sanitizeText(b.formatName, 160) || existing.format_name;
      const aggregationMode = (
        ['SINGLE_PAPER', 'RAW_SUM_TO_100', 'WEIGHTED_COMPONENTS', 'BEST_COMPONENTS'].includes(
          b.aggregationMode
        )
          ? b.aggregationMode
          : existing.aggregation_mode
      ) as AggregationMode;
      const requiresAll =
        b.requiresAllRequiredComponents !== undefined
          ? b.requiresAllRequiredComponents
            ? 1
            : 0
          : existing.requires_all_required_components;
      const notes = b.notes !== undefined ? sanitizeText(b.notes, 600) : existing.notes;
      const components = Array.isArray(b.components) ? b.components : null;

      if (aggregationMode === 'WEIGHTED_COMPONENTS' && components) {
        const weightSum = components.reduce(
          (acc: number, c: Record<string, unknown>) => acc + Number(c.weightPercent || 0),
          0
        );
        if (Math.abs(weightSum - 100) > 0.5) {
          return res.status(400).json({
            error: `Component weights must total 100% when using WEIGHTED_COMPONENTS (currently ${weightSum}%).`,
          });
        }
      }

      db.transaction(() => {
        let totalRaw = 0;
        if (components && components.length > 0) {
          const updateComp = db.prepare(`
            UPDATE subject_assessment_components
            SET paper_code = ?, component_name = ?, component_type = ?, max_marks = ?,
                weight_percent = ?, duration_minutes = ?, is_required = ?, rubric_summary = ?
            WHERE id = ? AND format_id = ?
          `);
          const insertComp = db.prepare(`
            INSERT INTO subject_assessment_components (
              format_id, paper_code, component_name, component_type, max_marks,
              weight_percent, duration_minutes, is_required, rubric_summary, sort_order
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);

          components.forEach((c: Record<string, unknown>, idx: number) => {
            const maxM = Number(c.maxMarks);
            if (!Number.isFinite(maxM) || maxM <= 0) {
              throw new Error('Each component must have positive maximum marks.');
            }
            totalRaw += maxM;
            const wt =
              c.weightPercent !== null && c.weightPercent !== undefined && c.weightPercent !== ''
                ? Number(c.weightPercent)
                : null;
            const dur = c.durationMinutes ? Number(c.durationMinutes) : null;
            const reqFlag = c.isRequired === false ? 0 : 1;
            const rub = sanitizeText(c.rubricSummary, 400);
            const pCode = sanitizeText(c.paperCode, 30);
            const cName = sanitizeText(c.componentName, 120);
            const cType = (['THEORY', 'PRACTICAL', 'OTHER', 'CA'].includes(String(c.componentType))
              ? c.componentType
              : 'THEORY') as AssessmentComponentType;

            if (c.id) {
              updateComp.run(pCode, cName, cType, maxM, wt, dur, reqFlag, rub, Number(c.id), formatId);
            } else {
              insertComp.run(formatId, pCode, cName, cType, maxM, wt, dur, reqFlag, rub, idx + 1);
            }
          });
        } else {
          const sumRow = db
            .prepare('SELECT SUM(max_marks) AS total FROM subject_assessment_components WHERE format_id = ?')
            .get(formatId) as { total: number | null };
          totalRaw = sumRow.total ?? 100;
        }

        db.prepare(`
          UPDATE subject_assessment_formats
          SET format_name = ?, aggregation_mode = ?, total_raw_marks = ?,
              requires_all_required_components = ?, notes = ?, updated_at = datetime('now')
          WHERE id = ?
        `).run(formatName, aggregationMode, Math.round(totalRaw * 100) / 100, requiresAll, notes, formatId);
      })();

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'ASSESSMENT_FORMAT_UPDATED',
        entityType: 'SUBJECT_ASSESSMENT_FORMAT',
        entityId: formatId,
        details: { formatName, aggregationMode },
        ipAddress: req.ip,
      });

      res.json({ ok: true });
    }
  );

  app.get('/api/examinations/:id/subject-formats', requireAuth, (req, res) => {
    const examId = Number(req.params.id);
    const db = getDb();
    const examInfo = getExamWithRules(db, examId);
    if (!examInfo) return res.status(404).json({ error: 'Examination not found.' });

    const subjects = db
      .prepare(`
        SELECT sub.id, sub.code, sub.name, sub.category
        FROM subjects sub
        WHERE sub.level IN (?, 'BOTH') AND sub.is_active = 1
        ORDER BY sub.is_compulsory DESC, sub.name ASC
      `)
      .all(examInfo.exam.level) as Array<{ id: number; code: string; name: string; category: string }>;

    const overrides = db
      .prepare('SELECT * FROM examination_subject_formats WHERE examination_id = ?')
      .all(examId) as Array<{
      subject_id: number;
      assessment_format_id: number;
      aggregation_mode_override: AggregationMode | null;
      weights_override_json: string | null;
    }>;
    const overrideMap = new Map(overrides.map((o) => [o.subject_id, o]));

    const items = subjects.map((sub) => {
      const effectiveFormat = resolveExamSubjectFormat(db, examInfo.exam, sub.id);
      const ov = overrideMap.get(sub.id);
      return {
        subjectId: sub.id,
        subjectCode: sub.code,
        subjectName: sub.name,
        category: sub.category,
        effectiveFormat,
        hasOverride: Boolean(ov),
        override: ov ?? null,
      };
    });

    res.json({ exam: examInfo.exam, subjects: items });
  });

  app.put(
    '/api/examinations/:id/subject-formats',
    requireAuth,
    requirePermission('exams.rules.manage', 'exams.create'),
    (req: AuthenticatedRequest, res) => {
      const examId = Number(req.params.id);
      const b = req.body || {};
      const subjectId = Number(b.subjectId);
      const assessmentFormatId = Number(b.assessmentFormatId);
      const aggregationModeOverride =
        b.aggregationModeOverride &&
        ['SINGLE_PAPER', 'RAW_SUM_TO_100', 'WEIGHTED_COMPONENTS', 'BEST_COMPONENTS'].includes(
          b.aggregationModeOverride
        )
          ? (b.aggregationModeOverride as AggregationMode)
          : null;
      const weightsOverride =
        b.weightsOverride && typeof b.weightsOverride === 'object' ? b.weightsOverride : null;

      if (!examId || !subjectId || !assessmentFormatId) {
        return res.status(400).json({ error: 'Examination, subject, and assessment format are required.' });
      }

      if (aggregationModeOverride === 'WEIGHTED_COMPONENTS' && weightsOverride) {
        const sum = Object.values(weightsOverride).reduce<number>((acc, v) => acc + Number(v || 0), 0);
        if (Math.abs(sum - 100) > 0.5) {
          return res.status(400).json({
            error: `Override weights must sum to 100% (currently ${sum}%).`,
          });
        }
      }

      const db = getDb();
      const examInfo = getExamWithRules(db, examId);
      if (!examInfo) return res.status(404).json({ error: 'Examination not found.' });

      db.transaction(() => {
        db.prepare(`
          INSERT INTO examination_subject_formats (
            examination_id, subject_id, assessment_format_id,
            aggregation_mode_override, weights_override_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, datetime('now'))
          ON CONFLICT(examination_id, subject_id) DO UPDATE SET
            assessment_format_id = excluded.assessment_format_id,
            aggregation_mode_override = excluded.aggregation_mode_override,
            weights_override_json = excluded.weights_override_json,
            updated_at = datetime('now')
        `).run(
          examId,
          subjectId,
          assessmentFormatId,
          aggregationModeOverride,
          weightsOverride ? JSON.stringify(weightsOverride) : null
        );

        const resolved = resolveExamSubjectFormat(db, examInfo.exam, subjectId);
        const affectedStudents = db
          .prepare('SELECT DISTINCT student_id FROM mark_components WHERE examination_id = ? AND subject_id = ?')
          .all(examId, subjectId) as Array<{ student_id: number }>;

        for (const st of affectedStudents) {
          recomputeAndPersistSubjectFinalMark(db, {
            examinationId: examId,
            studentId: st.student_id,
            subjectId,
            format: resolved,
            actorUserId: req.user!.id,
            reason: 'Recalculated after exam subject assessment format/weighting update',
          });
        }
      })();

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'EXAM_SUBJECT_FORMAT_UPDATED',
        entityType: 'EXAMINATION',
        entityId: examId,
        details: { subjectId, assessmentFormatId, aggregationModeOverride },
        ipAddress: req.ip,
      });

      res.json({ ok: true });
    }
  );

  app.get('/api/examinations', requireAuth, (_req, res) => {
    const db = getDb();
    const exams = db
      .prepare(`
        SELECT e.*, ay.name AS academic_year_name, gp.name AS grading_profile_name,
               u_app.full_name AS approved_by_name
        FROM examinations e
        JOIN academic_years ay ON ay.id = e.academic_year_id
        JOIN grading_profiles gp ON gp.id = e.grading_profile_id
        LEFT JOIN users u_app ON u_app.id = e.approved_by
        ORDER BY ay.name DESC, e.start_date DESC, e.id DESC
      `)
      .all() as Array<Record<string, unknown>>;

    const examSubs = db
      .prepare(`
        SELECT es.examination_id, sub.id AS subject_id, sub.code, sub.name
        FROM examination_subjects es
        JOIN subjects sub ON sub.id = es.subject_id
      `)
      .all() as Array<{ examination_id: number; subject_id: number; code: string; name: string }>;

    const subsMap = new Map<number, Array<{ subject_id: number; code: string; name: string }>>();
    for (const row of examSubs) {
      const list = subsMap.get(row.examination_id) ?? [];
      list.push({ subject_id: row.subject_id, code: row.code, name: row.name });
      subsMap.set(row.examination_id, list);
    }

    res.json({
      examinations: exams.map((e) => ({
        ...e,
        subjects: subsMap.get(e.id as number) ?? [],
      })),
    });
  });

  app.post('/api/examinations', requireAuth, requirePermission('exams.create'), (req: AuthenticatedRequest, res) => {
    const b = req.body || {};
    const name = sanitizeText(b.name, 140);
    const examType = b.exam_type;
    const level = b.level;
    const academicYearId = Number(b.academic_year_id);
    const gradingProfileId = Number(b.grading_profile_id);
    const startDate = sanitizeText(b.start_date, 30);
    const endDate = sanitizeText(b.end_date, 30);
    const subjectIds = Array.isArray(b.subject_ids) ? b.subject_ids.map(Number).filter(Number.isInteger) : [];

    const validTypes = [
      'INTERNAL_MIDTERM',
      'INTERNAL_TERMINAL',
      'INTERNAL_ANNUAL',
      'NECTA_MOCK',
      'NECTA_FTNA',
      'NECTA_CSEE',
      'NECTA_ACSEE',
    ];
    if (!name || !validTypes.includes(examType) || !['O_LEVEL', 'A_LEVEL'].includes(level) || !academicYearId || !gradingProfileId) {
      return res.status(400).json({ error: 'All examination metadata fields are required.' });
    }

    const isOfficialNecta = ['NECTA_FTNA', 'NECTA_CSEE', 'NECTA_ACSEE'].includes(examType) ? 1 : 0;
    const db = getDb();

    const examId = db.transaction(() => {
      const ins = db
        .prepare(`
          INSERT INTO examinations (
            name, exam_type, is_official_necta, level, academic_year_id, grading_profile_id,
            start_date, end_date, marks_entry_open, status, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'MARKS_ENTRY', ?)
        `)
        .run(
          name,
          examType,
          isOfficialNecta,
          level,
          academicYearId,
          gradingProfileId,
          startDate || new Date().toISOString().slice(0, 10),
          endDate || new Date().toISOString().slice(0, 10),
          req.user!.id
        );

      const eid = Number(ins.lastInsertRowid);
      const chosenSubs =
        subjectIds.length > 0
          ? subjectIds
          : (
              db
                .prepare("SELECT id FROM subjects WHERE level IN (?, 'BOTH') AND is_active = 1")
                .all(level) as Array<{ id: number }>
            ).map((s) => s.id);

      const insSub = db.prepare('INSERT OR IGNORE INTO examination_subjects (examination_id, subject_id) VALUES (?, ?)');
      for (const sid of chosenSubs) insSub.run(eid, sid);
      return eid;
    })();

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'EXAMINATION_CREATED',
      entityType: 'EXAMINATION',
      entityId: examId,
      details: { name, examType, level },
      ipAddress: req.ip,
    });

    res.status(201).json({ id: examId });
  });

  app.patch('/api/examinations/:id/status', requireAuth, (req: AuthenticatedRequest, res) => {
    const examId = Number(req.params.id);
    const action = String(req.body?.action || '');
    const comment = sanitizeText(req.body?.comment, 500);
    const db = getDb();
    const exam = db.prepare('SELECT * FROM examinations WHERE id = ?').get(examId) as Record<string, unknown> | undefined;
    if (!exam) return res.status(404).json({ error: 'Examination not found.' });

    const hasPerm = (p: Permission) =>
      req.user!.roles.includes('IT_ADMIN') || req.user!.permissions.includes(p);

    if (action === 'TOGGLE_MARKS_ENTRY') {
      if (!hasPerm('exams.create') && !hasPerm('exams.marks.verify')) {
        return res.status(403).json({ error: 'Insufficient privileges to toggle marks entry window.' });
      }
      const nextOpen = exam.marks_entry_open ? 0 : 1;
      db.prepare('UPDATE examinations SET marks_entry_open = ? WHERE id = ?').run(nextOpen, examId);
      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: nextOpen ? 'MARKS_ENTRY_OPENED' : 'MARKS_ENTRY_CLOSED',
        entityType: 'EXAMINATION',
        entityId: examId,
        ipAddress: req.ip,
      });
      return res.json({ ok: true, marks_entry_open: nextOpen });
    }

    if (action === 'VERIFY') {
      if (!hasPerm('exams.marks.verify')) return res.status(403).json({ error: 'Permission denied.' });
      db.prepare("UPDATE examinations SET status = 'VERIFIED', marks_entry_open = 0 WHERE id = ?").run(examId);
      db.prepare("UPDATE marks SET verified_by = ?, verified_at = datetime('now') WHERE examination_id = ?").run(
        req.user!.id,
        examId
      );
      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'EXAMINATION_VERIFIED',
        entityType: 'EXAMINATION',
        entityId: examId,
        ipAddress: req.ip,
      });
      return res.json({ ok: true });
    }

    if (action === 'SUBMIT_FOR_APPROVAL') {
      if (!hasPerm('exams.submit_for_approval')) return res.status(403).json({ error: 'Permission denied.' });
      db.prepare("UPDATE examinations SET status = 'SUBMITTED_FOR_APPROVAL', marks_entry_open = 0 WHERE id = ?").run(
        examId
      );
      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'EXAMINATION_SUBMITTED_FOR_APPROVAL',
        entityType: 'EXAMINATION',
        entityId: examId,
        ipAddress: req.ip,
      });
      return res.json({ ok: true });
    }

    if (action === 'APPROVE') {
      if (!hasPerm('exams.approve_reject')) return res.status(403).json({ error: 'Only Headmaster or IT Administrator can approve results.' });
      db.prepare(`
        UPDATE examinations
        SET status = 'APPROVED', approved_by = ?, approved_at = datetime('now'), headmaster_comment = ?
        WHERE id = ?
      `).run(req.user!.id, comment || null, examId);
      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'EXAMINATION_APPROVED',
        entityType: 'EXAMINATION',
        entityId: examId,
        details: { comment },
        ipAddress: req.ip,
      });
      return res.json({ ok: true });
    }

    if (action === 'REJECT') {
      if (!hasPerm('exams.approve_reject')) return res.status(403).json({ error: 'Only Headmaster or IT Administrator can reject results.' });
      db.prepare(`
        UPDATE examinations
        SET status = 'REJECTED', marks_entry_open = 1, headmaster_comment = ?
        WHERE id = ?
      `).run(comment || 'Returned for verification', examId);
      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'EXAMINATION_REJECTED',
        entityType: 'EXAMINATION',
        entityId: examId,
        details: { comment },
        ipAddress: req.ip,
      });
      return res.json({ ok: true });
    }

    if (action === 'PUBLISH') {
      if (!hasPerm('exams.publish')) return res.status(403).json({ error: 'Only Headmaster or IT Administrator can publish results.' });
      if (!['APPROVED', 'PUBLISHED'].includes(exam.status as string)) {
        return res.status(400).json({ error: 'Results must be Approved by the Headmaster before publication.' });
      }
      db.prepare("UPDATE examinations SET status = 'PUBLISHED', published_at = datetime('now') WHERE id = ?").run(
        examId
      );
      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'EXAMINATION_PUBLISHED',
        entityType: 'EXAMINATION',
        entityId: examId,
        ipAddress: req.ip,
      });
      return res.json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown workflow action.' });
  });

  // =========================================================================
  // MARKS ENTRY, TEACHER AUTHORIZATION, MISSING MARKS & AUDIT HISTORY
  // =========================================================================
  function isAuthorizedForClassSubject(user: UserProfile, classId: number, subjectId: number, academicYearId: number): boolean {
    if (
      user.roles.includes('IT_ADMIN') ||
      user.permissions.includes('exams.marks.entry_all') ||
      user.permissions.includes('exams.marks.verify')
    ) {
      return true;
    }
    const db = getDb();
    const row = db
      .prepare(
        'SELECT id FROM teacher_assignments WHERE teacher_user_id = ? AND class_id = ? AND subject_id = ? AND academic_year_id = ?'
      )
      .get(user.id, classId, subjectId, academicYearId);
    return Boolean(row);
  }

  app.get('/api/examinations/:id/marks-sheet', requireAuth, (req: AuthenticatedRequest, res) => {
    const examId = Number(req.params.id);
    const classId = Number(req.query.classId);
    const subjectId = Number(req.query.subjectId);
    if (!examId || !classId || !subjectId) {
      return res.status(400).json({ error: 'examinationId, classId, and subjectId are required.' });
    }

    const db = getDb();
    const examInfo = getExamWithRules(db, examId);
    if (!examInfo) return res.status(404).json({ error: 'Examination not found.' });

    if (!isAuthorizedForClassSubject(req.user!, classId, subjectId, examInfo.exam.academic_year_id)) {
      return res.status(403).json({
        error: 'You are not assigned to teach or enter marks for this class and subject.',
      });
    }

    const assessmentFormat = resolveExamSubjectFormat(db, examInfo.exam, subjectId);

    const students = db
      .prepare(`
        SELECT s.id AS student_id, s.admission_number, s.full_name, s.gender,
               COALESCE(ss.is_exempted, 0) AS is_exempted,
               m.score, COALESCE(m.status, CASE WHEN ss.is_exempted = 1 THEN 'EXEMPTED' ELSE 'INCOMPLETE' END) AS status,
               m.entered_at, m.modified_at
        FROM students s
        LEFT JOIN student_subjects ss ON ss.student_id = s.id AND ss.subject_id = ? AND ss.academic_year_id = ?
        LEFT JOIN marks m ON m.examination_id = ? AND m.student_id = s.id AND m.subject_id = ?
        WHERE s.class_id = ? AND s.academic_year_id = ? AND s.status = 'ACTIVE'
          AND (ss.student_id IS NOT NULL OR NOT EXISTS (
            SELECT 1 FROM student_subjects ss2 WHERE ss2.student_id = s.id AND ss2.academic_year_id = ?
          ))
        ORDER BY s.full_name ASC
      `)
      .all(
        subjectId,
        examInfo.exam.academic_year_id,
        examId,
        subjectId,
        classId,
        examInfo.exam.academic_year_id,
        examInfo.exam.academic_year_id
      ) as Array<{
      student_id: number;
      admission_number: string;
      full_name: string;
      gender: Gender;
      is_exempted: number;
      score: number | null;
      status: MarkStatus;
      entered_at: string | null;
      modified_at: string | null;
    }>;

    const compRows = db
      .prepare(`
        SELECT student_id, component_id, raw_score, status, entered_at, modified_at
        FROM mark_components
        WHERE examination_id = ? AND subject_id = ?
      `)
      .all(examId, subjectId) as Array<{
      student_id: number;
      component_id: number;
      raw_score: number | null;
      status: MarkStatus;
      entered_at: string | null;
      modified_at: string | null;
    }>;

    const compMap = new Map<
      string,
      { raw_score: number | null; status: MarkStatus; entered_at: string | null; modified_at: string | null }
    >();
    for (const cr of compRows) {
      compMap.set(`${cr.student_id}:${cr.component_id}`, cr);
    }

    const enrichedStudents = students.map((st) => {
      if (!assessmentFormat || assessmentFormat.components.length === 0) {
        return { ...st, components: [] };
      }

      const compList = assessmentFormat.components.map((def) => {
        const saved = compMap.get(`${st.student_id}:${def.id}`);
        const effectiveStatus: MarkStatus = st.is_exempted
          ? 'EXEMPTED'
          : saved
            ? saved.status
            : assessmentFormat.components.length === 1 && st.score !== null && st.status === 'PRESENT'
              ? 'PRESENT'
              : 'INCOMPLETE';
        const effectiveRaw =
          effectiveStatus === 'PRESENT'
            ? saved
              ? saved.raw_score
              : assessmentFormat.components.length === 1 && st.score !== null
                ? Math.round((st.score / 100) * def.maxMarks * 100) / 100
                : null
            : null;
        const percentScore =
          effectiveStatus === 'PRESENT' && effectiveRaw !== null && def.maxMarks > 0
            ? Math.round((effectiveRaw / def.maxMarks) * 10000) / 100
            : null;

        return {
          componentId: def.id,
          paperCode: def.paperCode,
          componentName: def.componentName,
          componentType: def.componentType,
          maxMarks: def.maxMarks,
          weightPercent: def.weightPercent,
          isRequired: def.isRequired,
          rawScore: effectiveRaw,
          percentScore,
          status: effectiveStatus,
          entered_at: saved?.entered_at ?? st.entered_at,
          modified_at: saved?.modified_at ?? st.modified_at,
        };
      });

      const hasAnyComponentSaved = assessmentFormat.components.some((def) =>
        compMap.has(`${st.student_id}:${def.id}`)
      );
      let computedFinalScore = st.score;
      let computedFinalStatus = st.status;
      if (hasAnyComponentSaved) {
        const agg = computeSubjectFinalFromComponents(
          compList.map((c) => ({
            componentId: c.componentId,
            paperCode: c.paperCode,
            componentName: c.componentName,
            componentType: c.componentType,
            maxMarks: c.maxMarks,
            weightPercent: c.weightPercent,
            isRequired: c.isRequired,
            rawScore: c.rawScore,
            status: c.status,
          })),
          assessmentFormat.aggregationMode,
          assessmentFormat.requiresAllRequiredComponents
        );
        computedFinalScore = agg.finalScore;
        computedFinalStatus = agg.status;
      }

      return {
        ...st,
        score: computedFinalScore,
        status: computedFinalStatus,
        components: compList,
      };
    });

    res.json({
      exam: examInfo.exam,
      assessmentFormat,
      students: enrichedStudents,
      canEdit:
        Boolean(examInfo.exam.marks_entry_open) ||
        req.user!.roles.includes('IT_ADMIN') ||
        req.user!.permissions.includes('exams.marks.entry_all'),
    });
  });

  app.post('/api/examinations/:id/marks', requireAuth, (req: AuthenticatedRequest, res) => {
    const examId = Number(req.params.id);
    const classId = Number(req.body?.classId);
    const subjectId = Number(req.body?.subjectId);
    const singleComponentId = req.body?.componentId ? Number(req.body.componentId) : null;
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    const reason = sanitizeText(req.body?.reason, 200) || 'Marks entry / update';

    if (!examId || !classId || !subjectId || entries.length === 0) {
      return res.status(400).json({ error: 'Examination, class, subject, and mark entries are required.' });
    }

    const db = getDb();
    const examInfo = getExamWithRules(db, examId);
    if (!examInfo) return res.status(404).json({ error: 'Examination not found.' });

    const canOverrideWindow =
      req.user!.roles.includes('IT_ADMIN') || req.user!.permissions.includes('exams.marks.entry_all');

    if (!isAuthorizedForClassSubject(req.user!, classId, subjectId, examInfo.exam.academic_year_id)) {
      return res.status(403).json({
        error: 'Access denied: you are only authorized to enter marks for your assigned classes and subjects.',
      });
    }

    if (!examInfo.exam.marks_entry_open && !canOverrideWindow) {
      return res.status(403).json({
        error: 'Marks entry window is currently closed for this examination.',
      });
    }

    if (['APPROVED', 'PUBLISHED'].includes(examInfo.exam.status) && !req.user!.roles.includes('IT_ADMIN')) {
      return res.status(403).json({
        error: 'Cannot modify marks after examination approval/publication without IT Administrator override.',
      });
    }

    const assessmentFormat = resolveExamSubjectFormat(db, examInfo.exam, subjectId);
    const compDefMap = new Map(
      (assessmentFormat?.components ?? []).map((c) => [c.id, c])
    );

    const isMultiComponentMatrix = entries.some((e: Record<string, unknown>) => Array.isArray(e.components));

    if (singleComponentId || isMultiComponentMatrix) {
      if (!assessmentFormat || assessmentFormat.components.length === 0) {
        return res.status(400).json({ error: 'No assessment components configured for this subject.' });
      }

      const validatedItems: Array<{
        studentId: number;
        componentId: number;
        paperCode: string;
        componentName: string;
        rawScore: number | null;
        status: MarkStatus;
      }> = [];

      if (singleComponentId) {
        const def = compDefMap.get(singleComponentId);
        if (!def) {
          return res.status(400).json({ error: 'Invalid assessment component selected for this subject.' });
        }
        for (const item of entries) {
          const studentId = Number(item.studentId);
          const status = item.status as MarkStatus;
          const rawInput = item.rawScore !== undefined ? item.rawScore : item.score;
          const check = validateComponentMarkValue(rawInput, def.maxMarks, status);
          if (!Number.isInteger(studentId) || !check.valid) {
            return res.status(400).json({
              error: check.error || `Invalid ${def.paperCode} mark entry for student ID ${studentId}.`,
            });
          }
          validatedItems.push({
            studentId,
            componentId: def.id,
            paperCode: def.paperCode,
            componentName: def.componentName,
            rawScore: check.normalizedScore,
            status,
          });
        }
      } else {
        for (const item of entries) {
          const studentId = Number(item.studentId);
          const subComps = Array.isArray(item.components) ? item.components : [];
          if (!Number.isInteger(studentId) || subComps.length === 0) {
            return res.status(400).json({ error: 'Invalid matrix mark entry payload.' });
          }
          for (const sc of subComps) {
            const cId = Number(sc.componentId);
            const def = compDefMap.get(cId);
            if (!def) {
              return res.status(400).json({ error: `Unknown assessment component ID ${cId}.` });
            }
            const status = sc.status as MarkStatus;
            const check = validateComponentMarkValue(sc.rawScore, def.maxMarks, status);
            if (!check.valid) {
              return res.status(400).json({
                error: `${def.paperCode} (${def.componentName}): ${check.error}`,
              });
            }
            validatedItems.push({
              studentId,
              componentId: def.id,
              paperCode: def.paperCode,
              componentName: def.componentName,
              rawScore: check.normalizedScore,
              status,
            });
          }
        }
      }

      const savedCount = db.transaction(() => {
        const getPrevComp = db.prepare(`
          SELECT id, raw_score, status
          FROM mark_components
          WHERE examination_id = ? AND student_id = ? AND subject_id = ? AND component_id = ?
        `);
        const upsertComp = db.prepare(`
          INSERT INTO mark_components (
            examination_id, student_id, subject_id, component_id, raw_score, status, entered_by, entered_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
          ON CONFLICT(examination_id, student_id, component_id) DO UPDATE SET
            raw_score = excluded.raw_score,
            status = excluded.status,
            modified_by = ?,
            modified_at = datetime('now')
        `);
        const insertCompAudit = db.prepare(`
          INSERT INTO marks_audit_history (
            mark_id, examination_id, student_id, subject_id,
            previous_score, new_score, previous_status, new_status, changed_by, reason,
            component_id, paper_code, component_name
          ) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        let changes = 0;
        const affectedStudents = new Set<number>();
        for (const v of validatedItems) {
          affectedStudents.add(v.studentId);
          const prev = getPrevComp.get(examId, v.studentId, subjectId, v.componentId) as
            | { id: number; raw_score: number | null; status: string }
            | undefined;

          if (!prev) {
            upsertComp.run(
              examId,
              v.studentId,
              subjectId,
              v.componentId,
              v.rawScore,
              v.status,
              req.user!.id,
              req.user!.id
            );
            insertCompAudit.run(
              examId,
              v.studentId,
              subjectId,
              null,
              v.rawScore,
              null,
              v.status,
              req.user!.id,
              reason,
              v.componentId,
              v.paperCode,
              v.componentName
            );
            changes++;
          } else if (prev.raw_score !== v.rawScore || prev.status !== v.status) {
            upsertComp.run(
              examId,
              v.studentId,
              subjectId,
              v.componentId,
              v.rawScore,
              v.status,
              req.user!.id,
              req.user!.id
            );
            insertCompAudit.run(
              examId,
              v.studentId,
              subjectId,
              prev.raw_score,
              v.rawScore,
              prev.status,
              v.status,
              req.user!.id,
              reason,
              v.componentId,
              v.paperCode,
              v.componentName
            );
            changes++;
          }
        }

        for (const studentId of affectedStudents) {
          recomputeAndPersistSubjectFinalMark(db, {
            examinationId: examId,
            studentId,
            subjectId,
            format: assessmentFormat,
            actorUserId: req.user!.id,
            reason,
          });
        }
        return changes;
      })();

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'COMPONENT_MARKS_SAVED',
        entityType: 'EXAMINATION',
        entityId: examId,
        details: { classId, subjectId, singleComponentId, updatedComponents: savedCount },
        ipAddress: req.ip,
      });

      return res.json({
        ok: true,
        savedCount,
        message: `Saved ${savedCount} component mark update(s) and updated consolidated marks.`,
      });
    }

    // Legacy single-score entry path (0–100); also mirrors into single-component formats if applicable
    const validated: Array<{ studentId: number; score: number | null; status: MarkStatus }> = [];
    for (const item of entries) {
      const studentId = Number(item.studentId);
      const status = item.status as MarkStatus;
      const check = validateMarkValue(item.score, status);
      if (!Number.isInteger(studentId) || !check.valid) {
        return res.status(400).json({
          error: check.error || `Invalid mark entry for student ID ${studentId}.`,
        });
      }
      validated.push({ studentId, score: check.normalizedScore, status });
    }

    const singleComp =
      assessmentFormat && assessmentFormat.components.length === 1
        ? assessmentFormat.components[0]
        : null;

    const savedCount = db.transaction(() => {
      const getExisting = db.prepare(
        'SELECT id, score, status FROM marks WHERE examination_id = ? AND student_id = ? AND subject_id = ?'
      );
      const insertMark = db.prepare(`
        INSERT INTO marks (examination_id, student_id, subject_id, score, status, entered_by, entered_at)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
      `);
      const updateMark = db.prepare(`
        UPDATE marks
        SET score = ?, status = ?, modified_by = ?, modified_at = datetime('now')
        WHERE id = ?
      `);
      const insertHistory = db.prepare(`
        INSERT INTO marks_audit_history (
          mark_id, examination_id, student_id, subject_id,
          previous_score, new_score, previous_status, new_status, changed_by, reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const upsertSingleComp = db.prepare(`
        INSERT INTO mark_components (
          examination_id, student_id, subject_id, component_id, raw_score, status, entered_by, entered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(examination_id, student_id, component_id) DO UPDATE SET
          raw_score = excluded.raw_score, status = excluded.status, modified_by = ?, modified_at = datetime('now')
      `);

      let count = 0;
      for (const v of validated) {
        const prev = getExisting.get(examId, v.studentId, subjectId) as
          | { id: number; score: number | null; status: string }
          | undefined;

        if (!prev) {
          const ins = insertMark.run(examId, v.studentId, subjectId, v.score, v.status, req.user!.id);
          insertHistory.run(
            Number(ins.lastInsertRowid),
            examId,
            v.studentId,
            subjectId,
            null,
            v.score,
            null,
            v.status,
            req.user!.id,
            reason
          );
          count++;
        } else if (prev.score !== v.score || prev.status !== v.status) {
          updateMark.run(v.score, v.status, req.user!.id, prev.id);
          insertHistory.run(
            prev.id,
            examId,
            v.studentId,
            subjectId,
            prev.score,
            v.score,
            prev.status,
            v.status,
            req.user!.id,
            reason
          );
          count++;
        }

        if (singleComp) {
          const rawVal =
            v.status === 'PRESENT' && v.score !== null
              ? Math.round((v.score / 100) * singleComp.maxMarks * 100) / 100
              : null;
          upsertSingleComp.run(
            examId,
            v.studentId,
            subjectId,
            singleComp.id,
            rawVal,
            v.status,
            req.user!.id,
            req.user!.id
          );
        }
      }
      return count;
    })();

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'MARKS_SAVED',
      entityType: 'EXAMINATION',
      entityId: examId,
      details: { classId, subjectId, updatedRows: savedCount },
      ipAddress: req.ip,
    });

    res.json({ ok: true, savedCount, message: `Saved ${savedCount} mark update(s) successfully.` });
  });

  app.get('/api/examinations/:id/marks/template', requireAuth, async (req: AuthenticatedRequest, res) => {
    const examId = Number(req.params.id);
    const classId = Number(req.query.classId);
    const subjectId = Number(req.query.subjectId);
    const fileFormat = req.query.format === 'csv' ? 'csv' : 'xlsx';
    if (!examId || !classId || !subjectId) {
      return res.status(400).json({ error: 'examinationId, classId, and subjectId are required.' });
    }

    const db = getDb();
    const examInfo = getExamWithRules(db, examId);
    if (!examInfo) return res.status(404).json({ error: 'Examination not found.' });
    if (!isAuthorizedForClassSubject(req.user!, classId, subjectId, examInfo.exam.academic_year_id)) {
      return res.status(403).json({ error: 'Access denied for this class and subject.' });
    }

    const assessmentFormat = resolveExamSubjectFormat(db, examInfo.exam, subjectId);
    const subRow = db.prepare('SELECT code, name FROM subjects WHERE id = ?').get(subjectId) as
      | { code: string; name: string }
      | undefined;
    const clsRow = db.prepare('SELECT name FROM classes WHERE id = ?').get(classId) as
      | { name: string }
      | undefined;

    const students = db
      .prepare(`
        SELECT s.id AS student_id, s.admission_number, s.full_name, COALESCE(ss.is_exempted, 0) AS is_exempted
        FROM students s
        LEFT JOIN student_subjects ss ON ss.student_id = s.id AND ss.subject_id = ? AND ss.academic_year_id = ?
        WHERE s.class_id = ? AND s.academic_year_id = ? AND s.status = 'ACTIVE'
          AND (ss.student_id IS NOT NULL OR NOT EXISTS (
            SELECT 1 FROM student_subjects ss2 WHERE ss2.student_id = s.id AND ss2.academic_year_id = ?
          ))
        ORDER BY s.full_name ASC
      `)
      .all(
        subjectId,
        examInfo.exam.academic_year_id,
        classId,
        examInfo.exam.academic_year_id,
        examInfo.exam.academic_year_id
      ) as Array<{ student_id: number; admission_number: string; full_name: string; is_exempted: number }>;

    const compRows = db
      .prepare('SELECT student_id, component_id, raw_score, status FROM mark_components WHERE examination_id = ? AND subject_id = ?')
      .all(examId, subjectId) as Array<{
      student_id: number;
      component_id: number;
      raw_score: number | null;
      status: MarkStatus;
    }>;
    const compMap = new Map(compRows.map((r) => [`${r.student_id}:${r.component_id}`, r]));

    const components = assessmentFormat?.components ?? [];
    const headers = [
      'Admission No',
      'Student Name',
      ...(components.length > 0
        ? components.map((c) => `${c.paperCode} ${c.componentName} (Max ${c.maxMarks})`)
        : ['Score (Max 100)']),
      'Status (Optional: PRESENT/ABSENT/INCOMPLETE/EXEMPTED)',
    ];

    const dataRows = students.map((st) => {
      const vals = components.map((c) => {
        const saved = compMap.get(`${st.student_id}:${c.id}`);
        if (!saved) return st.is_exempted ? 'EX' : '';
        if (saved.status === 'ABSENT') return 'X';
        if (saved.status === 'EXEMPTED') return 'EX';
        if (saved.status === 'INCOMPLETE') return 'I';
        return saved.raw_score ?? '';
      });
      return [
        st.admission_number,
        st.full_name,
        ...(components.length > 0 ? vals : ['']),
        st.is_exempted ? 'EXEMPTED' : '',
      ];
    });

    const baseName = `${subRow?.code || 'SUB'}_${clsRow?.name || 'Class'}_Marks_Template`.replace(/[^a-zA-Z0-9_-]+/g, '_');

    if (fileFormat === 'csv') {
      const esc = (v: string | number) => {
        const s = String(v ?? '');
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const csv = `\uFEFF${[headers.map(esc).join(','), ...dataRows.map((r) => r.map(esc).join(','))].join('\r\n')}`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.csv"`);
      return res.send(csv);
    }

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Marks Template');
    ws.addRow(headers);
    ws.getRow(1).font = { bold: true };
    for (const r of dataRows) ws.addRow(r);
    ws.columns.forEach((col) => {
      col.width = 24;
    });

    const buf = await wb.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}.xlsx"`);
    return res.send(Buffer.from(buf));
  });

  function parseCsvLines(text: string): string[][] {
    const clean = text.replace(/^\uFEFF/, '');
    const rows: string[][] = [];
    let currentRow: string[] = [];
    let currentCell = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"' && clean[i + 1] === '"') {
          currentCell += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          currentCell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        currentRow.push(currentCell.trim());
        currentCell = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && clean[i + 1] === '\n') i++;
        currentRow.push(currentCell.trim());
        if (currentRow.some((c) => c !== '')) rows.push(currentRow);
        currentRow = [];
        currentCell = '';
      } else {
        currentCell += ch;
      }
    }
    currentRow.push(currentCell.trim());
    if (currentRow.some((c) => c !== '')) rows.push(currentRow);
    return rows;
  }

  app.post(
    '/api/examinations/:id/marks/import',
    requireAuth,
    marksFileUpload.single('file'),
    async (req: AuthenticatedRequest, res) => {
      const examId = Number(req.params.id);
      const classId = Number(req.body?.classId || req.query.classId);
      const subjectId = Number(req.body?.subjectId || req.query.subjectId);
      const dryRun = String(req.body?.dryRun || req.query.dryRun || '') === 'true';
      const reason = sanitizeText(req.body?.reason, 200) || 'Bulk Excel/CSV marks import';

      if (!examId || !classId || !subjectId || !req.file) {
        return res.status(400).json({ error: 'Examination, class, subject, and CSV/Excel file are required.' });
      }

      const db = getDb();
      const examInfo = getExamWithRules(db, examId);
      if (!examInfo) return res.status(404).json({ error: 'Examination not found.' });

      const canOverrideWindow =
        req.user!.roles.includes('IT_ADMIN') || req.user!.permissions.includes('exams.marks.entry_all');
      if (!isAuthorizedForClassSubject(req.user!, classId, subjectId, examInfo.exam.academic_year_id)) {
        return res.status(403).json({
          error: 'Access denied: you are not authorized to import marks for this class and subject.',
        });
      }
      if (!examInfo.exam.marks_entry_open && !canOverrideWindow) {
        return res.status(403).json({ error: 'Marks entry window is currently closed for this examination.' });
      }
      if (['APPROVED', 'PUBLISHED'].includes(examInfo.exam.status) && !req.user!.roles.includes('IT_ADMIN')) {
        return res.status(403).json({
          error: 'Cannot import marks after examination approval/publication without IT Administrator override.',
        });
      }

      const ext = path.extname(req.file.originalname || '').toLowerCase();
      let grid: string[][] = [];
      try {
        if (ext === '.csv' || req.file.mimetype === 'text/csv') {
          grid = parseCsvLines(req.file.buffer.toString('utf8'));
        } else if (ext === '.xlsx' || req.file.mimetype.includes('spreadsheetml')) {
          const wb = new ExcelJS.Workbook();
          await wb.xlsx.load(req.file.buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
          const ws = wb.worksheets[0];
          if (!ws) return res.status(400).json({ error: 'Uploaded Excel workbook contains no worksheets.' });
          ws.eachRow((row) => {
            const vals = row.values as Array<unknown>;
            grid.push(vals.slice(1).map((v) => (v === null || v === undefined ? '' : String(v).trim())));
          });
        } else {
          return res.status(400).json({ error: 'Only .xlsx (Excel) or .csv files are supported.' });
        }
      } catch (parseErr: unknown) {
        return res.status(400).json({
          error: parseErr instanceof Error ? `Failed to parse file: ${parseErr.message}` : 'Failed to parse uploaded file.',
        });
      }

      if (grid.length < 2) {
        return res.status(400).json({ error: 'Uploaded sheet must contain a header row and at least one student row.' });
      }

      const headerRow = grid[0].map((h) => h.trim());
      const admColIdx = headerRow.findIndex((h) => /admission|reg/i.test(h));
      const statusColIdx = headerRow.findIndex((h) => /^status/i.test(h));
      if (admColIdx === -1) {
        return res.status(400).json({ error: 'Missing "Admission No" column in uploaded template.' });
      }

      const assessmentFormat = resolveExamSubjectFormat(db, examInfo.exam, subjectId);
      if (!assessmentFormat || assessmentFormat.components.length === 0) {
        return res.status(400).json({ error: 'No assessment components configured for this subject.' });
      }

      // Match headers to components by paperCode prefix or component name
      const componentCols: Array<{ colIdx: number; comp: typeof assessmentFormat.components[number] }> = [];
      for (const comp of assessmentFormat.components) {
        const idx = headerRow.findIndex((h) => {
          const upper = h.toUpperCase();
          return (
            upper.startsWith(comp.paperCode.toUpperCase()) ||
            upper.includes(comp.componentName.toUpperCase()) ||
            (assessmentFormat.components.length === 1 && /^score|^mark/i.test(h))
          );
        });
        if (idx !== -1) componentCols.push({ colIdx: idx, comp });
      }

      if (componentCols.length === 0) {
        return res.status(400).json({
          error: `No matching component columns found. Expected paper codes: ${assessmentFormat.components
            .map((c) => c.paperCode)
            .join(', ')}.`,
        });
      }

      const enrolledStudents = db
        .prepare(`
          SELECT s.id, UPPER(s.admission_number) AS adm, s.full_name
          FROM students s
          LEFT JOIN student_subjects ss ON ss.student_id = s.id AND ss.subject_id = ? AND ss.academic_year_id = ?
          WHERE s.class_id = ? AND s.academic_year_id = ? AND s.status = 'ACTIVE'
            AND (ss.student_id IS NOT NULL OR NOT EXISTS (
              SELECT 1 FROM student_subjects ss2 WHERE ss2.student_id = s.id AND ss2.academic_year_id = ?
            ))
        `)
        .all(
          subjectId,
          examInfo.exam.academic_year_id,
          classId,
          examInfo.exam.academic_year_id,
          examInfo.exam.academic_year_id
        ) as Array<{ id: number; adm: string; full_name: string }>;
      const studentByAdm = new Map(enrolledStudents.map((s) => [s.adm, s]));

      const rowErrors: Array<{ row: number; admissionNumber: string; message: string }> = [];
      const parsedUpdates: Array<{
        studentId: number;
        admissionNumber: string;
        studentName: string;
        componentId: number;
        paperCode: string;
        componentName: string;
        rawScore: number | null;
        status: MarkStatus;
      }> = [];

      for (let rIdx = 1; rIdx < grid.length; rIdx++) {
        const row = grid[rIdx];
        const admRaw = (row[admColIdx] || '').trim().toUpperCase();
        if (!admRaw) continue;
        const st = studentByAdm.get(admRaw);
        if (!st) {
          rowErrors.push({
            row: rIdx + 1,
            admissionNumber: admRaw,
            message: `Student ${admRaw} is not enrolled in this class and subject.`,
          });
          continue;
        }
        const rowStatusRaw = statusColIdx !== -1 ? (row[statusColIdx] || '').trim().toUpperCase() : '';

        for (const { colIdx, comp } of componentCols) {
          const cellRaw = (row[colIdx] || '').trim();
          const token = cellRaw.toUpperCase();
          if (cellRaw === '' && !rowStatusRaw) continue;

          let status: MarkStatus = 'PRESENT';
          let rawVal: number | null = null;
          if (token === 'X' || token === 'ABS' || token === 'ABSENT' || rowStatusRaw === 'ABSENT') {
            status = 'ABSENT';
          } else if (token === 'EX' || token === 'EXEMPTED' || rowStatusRaw === 'EXEMPTED') {
            status = 'EXEMPTED';
          } else if (token === 'I' || token === 'INC' || token === 'INCOMPLETE' || (cellRaw === '' && rowStatusRaw === 'INCOMPLETE')) {
            status = 'INCOMPLETE';
          } else {
            const check = validateComponentMarkValue(cellRaw, comp.maxMarks, 'PRESENT');
            if (!check.valid) {
              rowErrors.push({
                row: rIdx + 1,
                admissionNumber: admRaw,
                message: `${comp.paperCode}: ${check.error}`,
              });
              continue;
            }
            rawVal = check.normalizedScore;
          }

          parsedUpdates.push({
            studentId: st.id,
            admissionNumber: admRaw,
            studentName: st.full_name,
            componentId: comp.id,
            paperCode: comp.paperCode,
            componentName: comp.componentName,
            rawScore: rawVal,
            status,
          });
        }
      }

      if (dryRun || rowErrors.length > 0) {
        return res.status(rowErrors.length > 0 && !dryRun ? 400 : 200).json({
          ok: rowErrors.length === 0,
          dryRun,
          matchedUpdates: parsedUpdates.length,
          errors: rowErrors,
          matchedColumns: componentCols.map((c) => `${c.comp.paperCode} (${c.comp.componentName})`),
          preview: parsedUpdates.slice(0, 20),
        });
      }

      const savedCount = db.transaction(() => {
        const upsertComp = db.prepare(`
          INSERT INTO mark_components (
            examination_id, student_id, subject_id, component_id, raw_score, status, entered_by, entered_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
          ON CONFLICT(examination_id, student_id, component_id) DO UPDATE SET
            raw_score = excluded.raw_score, status = excluded.status, modified_by = ?, modified_at = datetime('now')
        `);
        const insertCompAudit = db.prepare(`
          INSERT INTO marks_audit_history (
            mark_id, examination_id, student_id, subject_id,
            previous_score, new_score, previous_status, new_status, changed_by, reason,
            component_id, paper_code, component_name
          ) VALUES (NULL, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?, ?, ?)
        `);

        const affectedStudents = new Set<number>();
        for (const u of parsedUpdates) {
          affectedStudents.add(u.studentId);
          upsertComp.run(
            examId,
            u.studentId,
            subjectId,
            u.componentId,
            u.rawScore,
            u.status,
            req.user!.id,
            req.user!.id
          );
          insertCompAudit.run(
            examId,
            u.studentId,
            subjectId,
            u.rawScore,
            u.status,
            req.user!.id,
            reason,
            u.componentId,
            u.paperCode,
            u.componentName
          );
        }

        for (const studentId of affectedStudents) {
          recomputeAndPersistSubjectFinalMark(db, {
            examinationId: examId,
            studentId,
            subjectId,
            format: assessmentFormat,
            actorUserId: req.user!.id,
            reason,
          });
        }
        return parsedUpdates.length;
      })();

      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'MARKS_BULK_IMPORTED',
        entityType: 'EXAMINATION',
        entityId: examId,
        details: { classId, subjectId, importedEntries: savedCount },
        ipAddress: req.ip,
      });

      return res.json({
        ok: true,
        importedCount: savedCount,
        errors: [],
        message: `Imported ${savedCount} component mark entry/entries and recalculated subject totals.`,
      });
    }
  );

  app.get('/api/examinations/:id/missing-marks', requireAuth, requirePermission('exams.marks.verify', 'analytics.view_school'), (req, res) => {
    const examId = Number(req.params.id);
    const db = getDb();
    const evalData = buildExamEvaluation(db, examId);
    if (!evalData) return res.status(404).json({ error: 'Examination not found.' });

    const missingRows: Array<{
      studentId: number;
      admissionNumber: string;
      studentName: string;
      className: string;
      stream: string;
      subjectCode: string;
      subjectName: string;
      componentCode: string | null;
      componentName: string | null;
      componentType: string | null;
      status: string;
    }> = [];

    for (const r of evalData.results) {
      for (const s of r.subjects) {
        if (s.components && s.components.length > 0) {
          const incompleteComps = s.components.filter((c) => c.status === 'INCOMPLETE');
          if (incompleteComps.length > 0) {
            for (const comp of incompleteComps) {
              missingRows.push({
                studentId: r.studentId,
                admissionNumber: r.admissionNumber,
                studentName: r.fullName,
                className: r.className,
                stream: r.stream,
                subjectCode: s.subjectCode,
                subjectName: s.subjectName,
                componentCode: comp.paperCode,
                componentName: comp.componentName,
                componentType: comp.componentType,
                status: `Missing ${comp.componentType === 'PRACTICAL' ? 'Practical' : comp.componentType === 'THEORY' ? 'Theory' : 'Component'} (${comp.paperCode})`,
              });
            }
            continue;
          }
        }
        if (s.status === 'INCOMPLETE') {
          missingRows.push({
            studentId: r.studentId,
            admissionNumber: r.admissionNumber,
            studentName: r.fullName,
            className: r.className,
            stream: r.stream,
            subjectCode: s.subjectCode,
            subjectName: s.subjectName,
            componentCode: null,
            componentName: null,
            componentType: null,
            status: 'Missing / Incomplete',
          });
        }
      }
    }

    const missingPracticalCount = missingRows.filter((m) => m.componentType === 'PRACTICAL').length;
    const missingTheoryCount = missingRows.filter((m) => m.componentType === 'THEORY').length;

    res.json({
      totalMissing: missingRows.length,
      missingPracticalCount,
      missingTheoryCount,
      missingRows,
    });
  });

  app.get('/api/examinations/:id/marks-audit', requireAuth, requirePermission('exams.marks.verify', 'system.audit.view'), (req, res) => {
    const examId = Number(req.params.id);
    const db = getDb();
    const rows = db
      .prepare(`
        SELECT mah.*, st.admission_number, st.full_name AS student_name,
               sub.code AS subject_code, sub.name AS subject_name,
               u.full_name AS changed_by_name
        FROM marks_audit_history mah
        JOIN students st ON st.id = mah.student_id
        JOIN subjects sub ON sub.id = mah.subject_id
        LEFT JOIN users u ON u.id = mah.changed_by
        WHERE mah.examination_id = ?
        ORDER BY mah.changed_at DESC, mah.id DESC
        LIMIT 250
      `)
      .all(examId);
    res.json({ history: rows });
  });

  // =========================================================================
  // RESULTS, ANALYTICS, PRACTICAL REPORTS, REPORT CARDS & CERTIFICATES
  // =========================================================================
  app.get('/api/examinations/:id/results', requireAuth, requirePermission('analytics.view_school', 'reports.view_all'), (req, res) => {
    const examId = Number(req.params.id);
    const classId = req.query.classId ? Number(req.query.classId) : undefined;
    const formLevel = req.query.formLevel ? Number(req.query.formLevel) : undefined;
    const gender = req.query.gender === 'M' || req.query.gender === 'F' ? (req.query.gender as Gender) : undefined;
    const division = req.query.division ? String(req.query.division) : undefined;
    const search = sanitizeText(req.query.search, 100).toLowerCase();

    const db = getDb();
    const evalData = buildExamEvaluation(db, examId, { classId, formLevel, gender });
    if (!evalData) return res.status(404).json({ error: 'Examination not found.' });

    let filteredResults = evalData.results;
    if (division && division !== 'ALL') {
      filteredResults = filteredResults.filter((r) => r.division === division);
    }
    if (search) {
      filteredResults = filteredResults.filter(
        (r) =>
          r.fullName.toLowerCase().includes(search) ||
          r.admissionNumber.toLowerCase().includes(search)
      );
    }

    res.json({
      exam: evalData.exam,
      rules: evalData.rules,
      results: filteredResults,
      subjectAnalytics: evalData.subjectAnalytics,
      summary: evalData.summary,
      topRankings: evalData.topRankings,
    });
  });

  app.get(
    '/api/examinations/:id/practical-reports',
    requireAuth,
    requirePermission('analytics.view_school', 'reports.view_all', 'reports.generate'),
    (req, res) => {
      const examId = Number(req.params.id);
      const classId = req.query.classId ? Number(req.query.classId) : undefined;
      const formLevel = req.query.formLevel ? Number(req.query.formLevel) : undefined;
      const subjectIdFilter = req.query.subjectId ? Number(req.query.subjectId) : undefined;

      const db = getDb();
      const evalData = buildExamEvaluation(db, examId, { classId, formLevel });
      if (!evalData) return res.status(404).json({ error: 'Examination not found.' });

      const allFormats = listAssessmentFormatsWithComponents(db, { level: evalData.exam.level });
      const practicalSubjectIds = new Set<number>();
      for (const fmt of allFormats) {
        if (fmt.components.some((c) => c.componentType === 'PRACTICAL')) {
          practicalSubjectIds.add(fmt.subjectId);
        }
      }

      const individualPracticalRows: Array<{
        studentId: number;
        admissionNumber: string;
        studentName: string;
        gender: Gender;
        className: string;
        subjectId: number;
        subjectCode: string;
        subjectName: string;
        theoryPercent: number | null;
        practicalPercent: number | null;
        otherPercent: number | null;
        finalPercent: number | null;
        grade: string;
        remark: string;
        gapTheoryToPractical: number | null;
        status: MarkStatus;
        components: Array<{
          paperCode: string;
          componentName: string;
          componentType: string;
          rawScore: number | null;
          maxMarks: number;
          percentScore: number | null;
          status: MarkStatus;
        }>;
      }> = [];

      const missingPracticalRows: Array<{
        studentId: number;
        admissionNumber: string;
        studentName: string;
        className: string;
        subjectCode: string;
        subjectName: string;
        paperCode: string;
        componentName: string;
        status: string;
      }> = [];

      const subjAccum = new Map<
        number,
        {
          subjectId: number;
          subjectCode: string;
          subjectName: string;
          registered: number;
          theoryScores: number[];
          practicalScores: number[];
          finalScores: number[];
          missingPractical: number;
          missingTheory: number;
          passCount: number;
        }
      >();

      const classAccum = new Map<
        string,
        {
          className: string;
          studentIds: Set<number>;
          completedPracticalEntries: number;
          missingPracticalCount: number;
          theoryScores: number[];
          practicalScores: number[];
          finalScores: number[];
          passCount: number;
          totalEntries: number;
        }
      >();

      for (const r of evalData.results) {
        for (const s of r.subjects) {
          if (subjectIdFilter && s.subjectId !== subjectIdFilter) continue;
          const isPracticalSubject = s.hasPractical || practicalSubjectIds.has(s.subjectId);
          if (!isPracticalSubject) continue;

          const theoryPct = s.theoryScore ?? null;
          const pracPct = s.practicalScore ?? null;
          const gap =
            theoryPct !== null && pracPct !== null
              ? Math.round((pracPct - theoryPct) * 100) / 100
              : null;

          individualPracticalRows.push({
            studentId: r.studentId,
            admissionNumber: r.admissionNumber,
            studentName: r.fullName,
            gender: r.gender,
            className: r.className,
            subjectId: s.subjectId,
            subjectCode: s.subjectCode,
            subjectName: s.subjectName,
            theoryPercent: theoryPct,
            practicalPercent: pracPct,
            otherPercent: s.otherScore ?? null,
            finalPercent: s.score,
            grade: s.grade,
            remark: s.remark,
            gapTheoryToPractical: gap,
            status: s.status,
            components: (s.components ?? []).map((c) => ({
              paperCode: c.paperCode,
              componentName: c.componentName,
              componentType: c.componentType,
              rawScore: c.rawScore,
              maxMarks: c.maxMarks,
              percentScore: c.percentScore,
              status: c.status,
            })),
          });

          const subEntry = subjAccum.get(s.subjectId) ?? {
            subjectId: s.subjectId,
            subjectCode: s.subjectCode,
            subjectName: s.subjectName,
            registered: 0,
            theoryScores: [],
            practicalScores: [],
            finalScores: [],
            missingPractical: 0,
            missingTheory: 0,
            passCount: 0,
          };
          subEntry.registered++;
          if (theoryPct !== null) subEntry.theoryScores.push(theoryPct);
          else if (s.status !== 'EXEMPTED' && s.status !== 'ABSENT') subEntry.missingTheory++;

          if (pracPct !== null) subEntry.practicalScores.push(pracPct);
          else if (s.status !== 'EXEMPTED' && s.status !== 'ABSENT') subEntry.missingPractical++;

          if (s.score !== null) {
            subEntry.finalScores.push(s.score);
            if (!['F', 'I', 'X', 'EX'].includes(s.grade)) subEntry.passCount++;
          }
          subjAccum.set(s.subjectId, subEntry);

          const clsEntry = classAccum.get(r.className) ?? {
            className: r.className,
            studentIds: new Set<number>(),
            completedPracticalEntries: 0,
            missingPracticalCount: 0,
            theoryScores: [],
            practicalScores: [],
            finalScores: [],
            passCount: 0,
            totalEntries: 0,
          };
          clsEntry.studentIds.add(r.studentId);
          clsEntry.totalEntries++;
          if (theoryPct !== null) clsEntry.theoryScores.push(theoryPct);
          if (pracPct !== null) {
            clsEntry.practicalScores.push(pracPct);
            clsEntry.completedPracticalEntries++;
          } else if (s.status !== 'EXEMPTED' && s.status !== 'ABSENT') {
            clsEntry.missingPracticalCount++;
          }
          if (s.score !== null) {
            clsEntry.finalScores.push(s.score);
            if (!['F', 'I', 'X', 'EX'].includes(s.grade)) clsEntry.passCount++;
          }
          classAccum.set(r.className, clsEntry);

          const practicalComps = (s.components ?? []).filter((c) => c.componentType === 'PRACTICAL');
          for (const pc of practicalComps) {
            if (pc.status === 'INCOMPLETE') {
              missingPracticalRows.push({
                studentId: r.studentId,
                admissionNumber: r.admissionNumber,
                studentName: r.fullName,
                className: r.className,
                subjectCode: s.subjectCode,
                subjectName: s.subjectName,
                paperCode: pc.paperCode,
                componentName: pc.componentName,
                status: 'Missing Practical Mark',
              });
            }
          }
        }
      }

      const avgOf = (arr: number[]) =>
        arr.length > 0 ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 100) / 100 : null;

      const subjectPracticalAnalysis = Array.from(subjAccum.values()).map((sa) => ({
        subjectId: sa.subjectId,
        subjectCode: sa.subjectCode,
        subjectName: sa.subjectName,
        registered: sa.registered,
        theorySat: sa.theoryScores.length,
        practicalSat: sa.practicalScores.length,
        missingTheory: sa.missingTheory,
        missingPractical: sa.missingPractical,
        theoryMean: avgOf(sa.theoryScores),
        practicalMean: avgOf(sa.practicalScores),
        finalMean: avgOf(sa.finalScores),
        highestPractical: sa.practicalScores.length > 0 ? Math.max(...sa.practicalScores) : null,
        lowestPractical: sa.practicalScores.length > 0 ? Math.min(...sa.practicalScores) : null,
        passRate:
          sa.finalScores.length > 0
            ? Math.round((sa.passCount / sa.finalScores.length) * 1000) / 10
            : null,
      }));

      const classPracticalAnalysis = Array.from(classAccum.values()).map((ca) => ({
        className: ca.className,
        studentsEvaluated: ca.studentIds.size,
        completedPracticalEntries: ca.completedPracticalEntries,
        missingPracticalCount: ca.missingPracticalCount,
        avgTheory: avgOf(ca.theoryScores),
        avgPractical: avgOf(ca.practicalScores),
        avgFinal: avgOf(ca.finalScores),
        passRate:
          ca.finalScores.length > 0
            ? Math.round((ca.passCount / ca.finalScores.length) * 1000) / 10
            : null,
      }));

      const theoryVsPracticalComparison = subjectPracticalAnalysis.map((s) => ({
        subjectCode: s.subjectCode,
        subjectName: s.subjectName,
        theoryMean: s.theoryMean,
        practicalMean: s.practicalMean,
        finalMean: s.finalMean,
        difference:
          s.theoryMean !== null && s.practicalMean !== null
            ? Math.round((s.practicalMean - s.theoryMean) * 100) / 100
            : null,
      }));

      res.json({
        exam: evalData.exam,
        individualPracticalRows,
        theoryVsPracticalComparison,
        subjectPracticalAnalysis,
        classPracticalAnalysis,
        missingPracticalRows,
        finalCombinedResults: evalData.results,
        topRankings: evalData.topRankings,
      });
    }
  );

  app.get('/api/examinations/:id/report-cards', requireAuth, requirePermission('reports.view_all', 'reports.generate'), (req, res) => {
    const examId = Number(req.params.id);
    const classId = req.query.classId ? Number(req.query.classId) : undefined;
    const formLevel = req.query.formLevel ? Number(req.query.formLevel) : undefined;
    const studentId = req.query.studentId ? Number(req.query.studentId) : undefined;

    const db = getDb();
    const evalData = buildExamEvaluation(db, examId, { classId, formLevel });
    if (!evalData) return res.status(404).json({ error: 'Examination not found.' });

    let cards = evalData.results;
    if (studentId) {
      cards = cards.filter((c) => c.studentId === studentId);
    }

    const commentRows = db
      .prepare('SELECT * FROM report_comments WHERE examination_id = ?')
      .all(examId) as Array<Record<string, unknown>>;
    const commentMap = new Map(commentRows.map((c) => [c.student_id as number, c]));

    const school = db.prepare('SELECT * FROM school_settings WHERE id = 1').get();

    res.json({
      school,
      exam: evalData.exam,
      cards: cards.map((c) => ({
        ...c,
        comments: commentMap.get(c.studentId) ?? null,
      })),
    });
  });

  app.get(
    '/api/examinations/:id/certificates',
    requireAuth,
    requirePermission('certificates.view', 'reports.view_all', 'reports.generate'),
    (req, res) => {
      const examId = Number(req.params.id);
      const formLevelFilter = req.query.formLevel ? Number(req.query.formLevel) : undefined;
      const db = getDb();
      const evalData = buildExamEvaluation(db, examId, { formLevel: formLevelFilter });
      if (!evalData) return res.status(404).json({ error: 'Examination not found.' });

      const studentMetaRows = db
        .prepare(`
          SELECT s.id, s.photo_url, c.form_level
          FROM students s
          JOIN classes c ON c.id = s.class_id
        `)
        .all() as Array<{ id: number; photo_url: string; form_level: number }>;
      const studentMetaMap = new Map(studentMetaRows.map((s) => [s.id, s]));

      const formsMap = new Map<number, { className: string; results: typeof evalData.results }>();
      for (const r of evalData.results) {
        if (r.division === 'INC' || r.division === 'ABS') continue;
        const meta = studentMetaMap.get(r.studentId);
        const fLevel = meta?.form_level ?? 1;
        const existing = formsMap.get(fLevel) ?? { className: r.className, results: [] };
        existing.results.push(r);
        formsMap.set(fLevel, existing);
      }

      const certificates: Array<Record<string, unknown>> = [];
      const sortedFormLevels = Array.from(formsMap.keys()).sort((a, b) => a - b);

      for (const fLevel of sortedFormLevels) {
        const group = formsMap.get(fLevel)!;
        const bestBoy = group.results.find((r) => r.gender === 'M');
        const bestGirl = group.results.find((r) => r.gender === 'F');

        for (const [genderLabel, candidate] of [
          ['BEST MALE STUDENT', bestBoy],
          ['BEST FEMALE STUDENT', bestGirl],
        ] as const) {
          if (!candidate) continue;
          const meta = studentMetaMap.get(candidate.studentId);
          certificates.push({
            studentId: candidate.studentId,
            admissionNumber: candidate.admissionNumber,
            fullName: candidate.fullName,
            gender: candidate.gender,
            photoUrl: meta?.photo_url || '',
            classId: candidate.classId,
            className: candidate.className,
            formLevel: fLevel,
            level: candidate.level,
            combinationCode: candidate.combinationCode ?? null,
            totalMarks: candidate.totalMarks,
            averageMark: candidate.averageMark,
            nectaPoints: candidate.nectaPoints,
            nectaGpa: candidate.nectaGpa,
            division: candidate.division,
            positionInClass: candidate.positionInClass,
            totalInClass: candidate.totalInClass,
            awardTitle: `${genderLabel} — ${candidate.className.toUpperCase()}`,
          });
        }
      }

      const school = db.prepare('SELECT * FROM school_settings WHERE id = 1').get();
      res.json({
        school,
        exam: evalData.exam,
        certificates,
      });
    }
  );

  app.put('/api/examinations/:id/comments/:studentId', requireAuth, (req: AuthenticatedRequest, res) => {
    const examId = Number(req.params.id);
    const studentId = Number(req.params.studentId);
    const b = req.body || {};

    const isAdmin = req.user!.roles.includes('IT_ADMIN');
    const canTeacher = isAdmin || req.user!.permissions.includes('reports.comments.teacher');
    const canAcademic = isAdmin || req.user!.permissions.includes('reports.comments.academic');
    const canHeadmaster = isAdmin || req.user!.permissions.includes('reports.comments.headmaster');

    if (!canTeacher && !canAcademic && !canHeadmaster) {
      return res.status(403).json({ error: 'Insufficient permissions to edit report comments.' });
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT * FROM report_comments WHERE examination_id = ? AND student_id = ?')
      .get(examId, studentId) as Record<string, unknown> | undefined;

    const classTeacherComment = canTeacher
      ? sanitizeText(b.class_teacher_comment, 400)
      : (existing?.class_teacher_comment as string | null) ?? null;
    const academicMasterComment = canAcademic
      ? sanitizeText(b.academic_master_comment, 400)
      : (existing?.academic_master_comment as string | null) ?? null;
    const headmasterComment = canHeadmaster
      ? sanitizeText(b.headmaster_comment, 400)
      : (existing?.headmaster_comment as string | null) ?? null;
    const attendanceDays =
      canTeacher && b.attendance_days !== undefined && b.attendance_days !== ''
        ? Number(b.attendance_days)
        : (existing?.attendance_days as number | null) ?? null;
    const totalSchoolDays =
      canTeacher && b.total_school_days !== undefined && b.total_school_days !== ''
        ? Number(b.total_school_days)
        : (existing?.total_school_days as number | null) ?? null;

    db.prepare(`
      INSERT INTO report_comments (
        examination_id, student_id, class_teacher_comment, academic_master_comment,
        headmaster_comment, attendance_days, total_school_days, updated_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(examination_id, student_id) DO UPDATE SET
        class_teacher_comment = excluded.class_teacher_comment,
        academic_master_comment = excluded.academic_master_comment,
        headmaster_comment = excluded.headmaster_comment,
        attendance_days = excluded.attendance_days,
        total_school_days = excluded.total_school_days,
        updated_by = excluded.updated_by,
        updated_at = datetime('now')
    `).run(
      examId,
      studentId,
      classTeacherComment,
      academicMasterComment,
      headmasterComment,
      attendanceDays,
      totalSchoolDays,
      req.user!.id
    );

    res.json({ ok: true });
  });

  app.get('/api/analytics/historical', requireAuth, requirePermission('analytics.view_school'), (req, res) => {
    const level = req.query.level === 'A_LEVEL' ? 'A_LEVEL' : 'O_LEVEL';
    const db = getDb();
    const exams = db
      .prepare(`
        SELECT e.id, e.name, e.exam_type, e.start_date, ay.name AS academic_year_name, e.status
        FROM examinations e
        JOIN academic_years ay ON ay.id = e.academic_year_id
        WHERE e.level = ?
        ORDER BY ay.name ASC, e.start_date ASC
      `)
      .all(level) as Array<{
      id: number;
      name: string;
      exam_type: string;
      start_date: string;
      academic_year_name: string;
      status: string;
    }>;

    const series = exams.map((ex) => {
      const ev = buildExamEvaluation(db, ex.id);
      return {
        examinationId: ex.id,
        label: `${ex.academic_year_name} · ${ex.name}`,
        status: ex.status,
        meanAverage: ev?.summary.meanAverage ?? null,
        passRate: ev?.summary.passRate ?? null,
        schoolGpa: ev?.summary.schoolGpa ?? null,
        divisionCounts: ev?.summary.divisionCounts ?? null,
        totalSat: ev?.summary.totalSat ?? 0,
      };
    });

    res.json({ level, series });
  });

  // =========================================================================
  // GENERAL TEACHING TIMETABLE SETTINGS, ALLOCATIONS & GENERATOR
  // =========================================================================
  function parseClassStreamsMap(rawJson: string | null | undefined): Record<string, string[]> {
    const defaults: Record<string, string[]> = {
      '1': ['A'],
      '2': ['A'],
      '3': ['A'],
      '4': ['A'],
      '5': ['A'],
      '6': ['A'],
    };
    if (!rawJson) return defaults;
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      for (const formKey of ['1', '2', '3', '4', '5', '6']) {
        const val = parsed[formKey];
        if (Array.isArray(val) && val.length > 0) {
          const cleaned = Array.from(
            new Set(val.map((s) => sanitizeText(s, 12).toUpperCase()).filter(Boolean))
          );
          if (cleaned.length > 0) defaults[formKey] = cleaned;
        }
      }
    } catch {
      // keep defaults
    }
    return defaults;
  }

  function getTeacherConflictKeys(
    teacherUserId: number | null | undefined,
    teacherInitials: string | null | undefined,
    teacherName: string | null | undefined
  ): string[] {
    const keys: string[] = [];
    if (teacherUserId) keys.push(`U:${teacherUserId}`);
    const cleanInit = (teacherInitials || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleanInit) keys.push(`I:${cleanInit}`);
    const cleanName = (teacherName || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (cleanName) keys.push(`N:${cleanName}`);
    return keys;
  }

  app.get('/api/timetable', requireAuth, requirePermission('academic.timetable.manage', 'timetable.view'), (req, res) => {
    const db = getDb();
    const years = db.prepare('SELECT * FROM academic_years ORDER BY name DESC').all() as Array<{ id: number; name: string; is_current: number }>;
    const requestedYearId = req.query.academicYearId ? Number(req.query.academicYearId) : null;
    const activeYear = requestedYearId
      ? years.find((y) => y.id === requestedYearId)
      : years.find((y) => y.is_current) || years[0];
    const yearId = activeYear?.id ?? 0;

    const settingsRow = db.prepare('SELECT * FROM timetable_settings WHERE id = 1').get() as
      | { id: number; working_days_json: string; slots_json: string; class_streams_json?: string; updated_at: string }
      | undefined;

    const settings = settingsRow
      ? {
          id: settingsRow.id,
          working_days: JSON.parse(settingsRow.working_days_json) as string[],
          slots: (JSON.parse(settingsRow.slots_json) as Array<Record<string, unknown>>).sort((a, b) =>
            String(a.startTime || '').localeCompare(String(b.startTime || ''))
          ),
          class_streams: parseClassStreamsMap(settingsRow.class_streams_json),
          updated_at: settingsRow.updated_at,
        }
      : {
          id: 1,
          working_days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
          slots: [],
          class_streams: parseClassStreamsMap(null),
          updated_at: '',
        };

    const classes = db
      .prepare('SELECT * FROM classes WHERE academic_year_id = ? ORDER BY form_level ASC')
      .all(yearId);

    const allocations = db
      .prepare(`
        SELECT ta.*, c.name AS class_name, c.form_level, sub.code AS subject_code, sub.name AS subject_name
        FROM timetable_allocations ta
        JOIN classes c ON c.id = ta.class_id
        JOIN subjects sub ON sub.id = ta.subject_id
        WHERE ta.academic_year_id = ?
        ORDER BY c.form_level ASC, sub.name ASC, ta.id ASC
      `)
      .all(yearId);

    const entries = db
      .prepare(`
        SELECT * FROM timetable_entries
        WHERE academic_year_id = ?
        ORDER BY class_id ASC, stream_code ASC, day_of_week ASC
      `)
      .all(yearId);

    res.json({
      academicYearId: yearId,
      years,
      settings,
      classes,
      allocations,
      entries,
    });
  });

  app.put('/api/timetable/settings', requireAuth, requirePermission('academic.timetable.manage'), (req: AuthenticatedRequest, res) => {
    const workingDays = Array.isArray(req.body?.working_days)
      ? req.body.working_days.map((d: unknown) => sanitizeText(d, 20)).filter(Boolean)
      : [];
    const rawSlots = Array.isArray(req.body?.slots) ? req.body.slots : [];

    if (workingDays.length === 0 || rawSlots.length === 0) {
      return res.status(400).json({ error: 'Working days and at least one time slot are required.' });
    }

    const cleanedSlots = rawSlots
      .map((s: Record<string, unknown>, idx: number) => ({
        key: sanitizeText(s.key, 30) || `SLOT_${idx + 1}`,
        label: sanitizeText(s.label, 60) || `Slot ${idx + 1}`,
        startTime: sanitizeText(s.startTime, 10) || '08:00',
        endTime: sanitizeText(s.endTime, 10) || '08:40',
        slotType: ['LESSON', 'BREAK', 'PRAYER'].includes(String(s.slotType)) ? String(s.slotType) : 'LESSON',
        days: Array.isArray(s.days)
          ? s.days.map((d: unknown) => sanitizeText(d, 20)).filter((d: string) => workingDays.includes(d))
          : workingDays,
      }))
      .sort((a: { startTime: string }, b: { startTime: string }) => a.startTime.localeCompare(b.startTime));

    const classStreams = parseClassStreamsMap(
      req.body?.class_streams ? JSON.stringify(req.body.class_streams) : null
    );

    const db = getDb();
    db.prepare(`
      INSERT INTO timetable_settings (id, working_days_json, slots_json, class_streams_json, updated_at)
      VALUES (1, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        working_days_json = excluded.working_days_json,
        slots_json = excluded.slots_json,
        class_streams_json = excluded.class_streams_json,
        updated_at = datetime('now')
    `).run(JSON.stringify(workingDays), JSON.stringify(cleanedSlots), JSON.stringify(classStreams));

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'TIMETABLE_SETTINGS_UPDATED',
      entityType: 'TIMETABLE_SETTINGS',
      entityId: 1,
      ipAddress: req.ip,
    });

    res.json({ ok: true, working_days: workingDays, slots: cleanedSlots, class_streams: classStreams });
  });

  app.post('/api/timetable/allocations', requireAuth, requirePermission('academic.timetable.manage'), (req: AuthenticatedRequest, res) => {
    const academicYearId = Number(req.body?.academic_year_id);
    const classId = Number(req.body?.class_id);
    const subjectId = Number(req.body?.subject_id);
    const teacherUserId = req.body?.teacher_user_id ? Number(req.body.teacher_user_id) : null;
    const teacherName = sanitizeText(req.body?.teacher_name, 100);
    const teacherInitials = sanitizeText(req.body?.teacher_initials, 16).toUpperCase();
    const periodsPerWeek = Number(req.body?.periods_per_week);

    const rawTargetStreams = Array.isArray(req.body?.target_streams)
      ? req.body.target_streams.map((s: unknown) => sanitizeText(s, 12).toUpperCase()).filter(Boolean)
      : typeof req.body?.target_streams === 'string' && req.body.target_streams.trim() !== '' && req.body.target_streams.trim().toUpperCase() !== 'ALL'
        ? req.body.target_streams.split(',').map((s: string) => sanitizeText(s, 12).toUpperCase()).filter(Boolean)
        : [];
    const targetStreamsStr = rawTargetStreams.length > 0 ? Array.from(new Set(rawTargetStreams)).join(',') : 'ALL';

    const rawCombineStreams = Array.isArray(req.body?.combine_streams)
      ? req.body.combine_streams.map((s: unknown) => sanitizeText(s, 12).toUpperCase()).filter(Boolean)
      : typeof req.body?.combine_streams === 'string'
        ? req.body.combine_streams.split(',').map((s: string) => sanitizeText(s, 12).toUpperCase()).filter(Boolean)
        : [];
    const uniqueCombine = Array.from(new Set(rawCombineStreams));

    if (uniqueCombine.length > 2) {
      return res.status(400).json({
        error: 'One teacher can combine at most 2 streams at once (e.g., A & B).',
      });
    }
    const combineStreamsStr = uniqueCombine.length === 2 ? uniqueCombine.join(',') : '';

    const db = getDb();
    const ttSettings = db
      .prepare('SELECT working_days_json FROM timetable_settings WHERE id = 1')
      .get() as { working_days_json: string } | undefined;
    const workingDaysCount = ttSettings
      ? Math.max(1, (JSON.parse(ttSettings.working_days_json) as string[]).length)
      : 5;
    const maxWeeklyPerSubject = workingDaysCount * 2;

    if (!academicYearId || !classId || !subjectId || !teacherName || !teacherInitials || !Number.isInteger(periodsPerWeek) || periodsPerWeek < 1) {
      return res.status(400).json({
        error: 'Class, subject, teacher name, teacher initials, and valid periods per week are required.',
      });
    }
    if (periodsPerWeek > maxWeeklyPerSubject) {
      return res.status(400).json({
        error: `Maximum teaching frequency for one subject is 2 periods per day (at most ${maxWeeklyPerSubject} periods/week across ${workingDaysCount} working days).`,
      });
    }
    db.prepare(`
      INSERT INTO timetable_allocations (
        academic_year_id, class_id, subject_id, teacher_user_id, teacher_name, teacher_initials, periods_per_week, target_streams, combine_streams
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(academic_year_id, class_id, subject_id, target_streams) DO UPDATE SET
        teacher_user_id = excluded.teacher_user_id,
        teacher_name = excluded.teacher_name,
        teacher_initials = excluded.teacher_initials,
        periods_per_week = excluded.periods_per_week,
        combine_streams = excluded.combine_streams
    `).run(
      academicYearId,
      classId,
      subjectId,
      teacherUserId,
      teacherName,
      teacherInitials,
      periodsPerWeek,
      targetStreamsStr,
      combineStreamsStr
    );

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'TIMETABLE_ALLOCATION_SAVED',
      entityType: 'TIMETABLE',
      details: { classId, subjectId, teacherName, teacherInitials, periodsPerWeek, targetStreamsStr, combineStreamsStr },
      ipAddress: req.ip,
    });

    res.status(201).json({ ok: true });
  });

  app.delete('/api/timetable/allocations/:id', requireAuth, requirePermission('academic.timetable.manage'), (req, res) => {
    getDb().prepare('DELETE FROM timetable_allocations WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/timetable/generate', requireAuth, requirePermission('academic.timetable.manage'), (req: AuthenticatedRequest, res) => {
    const academicYearId = Number(req.body?.academic_year_id);
    if (!academicYearId) return res.status(400).json({ error: 'academic_year_id is required.' });

    const db = getDb();
    const settingsRow = db
      .prepare('SELECT working_days_json, slots_json, class_streams_json FROM timetable_settings WHERE id = 1')
      .get() as { working_days_json: string; slots_json: string; class_streams_json?: string } | undefined;
    if (!settingsRow) return res.status(400).json({ error: 'Timetable settings not initialized.' });

    const workingDays = JSON.parse(settingsRow.working_days_json) as string[];
    const slots = (
      JSON.parse(settingsRow.slots_json) as Array<{
        key: string;
        label: string;
        startTime: string;
        endTime: string;
        slotType: 'LESSON' | 'BREAK' | 'PRAYER';
        days: string[];
      }>
    ).sort((a, b) => a.startTime.localeCompare(b.startTime));
    const classStreamsMap = parseClassStreamsMap(settingsRow.class_streams_json);

    const classes = db
      .prepare('SELECT id, name, form_level FROM classes WHERE academic_year_id = ? ORDER BY form_level ASC')
      .all(academicYearId) as Array<{ id: number; name: string; form_level: number }>;

    const allocations = db
      .prepare(`
        SELECT ta.*, sub.code AS subject_code, sub.name AS subject_name
        FROM timetable_allocations ta
        JOIN subjects sub ON sub.id = ta.subject_id
        WHERE ta.academic_year_id = ?
        ORDER BY ta.periods_per_week DESC, ta.id ASC
      `)
      .all(academicYearId) as Array<{
      id: number;
      class_id: number;
      subject_id: number;
      subject_code: string;
      subject_name: string;
      teacher_user_id: number | null;
      teacher_name: string;
      teacher_initials: string;
      periods_per_week: number;
      target_streams: string;
      combine_streams: string;
    }>;

    const warnings: string[] = [];

    db.transaction(() => {
      db.prepare('DELETE FROM timetable_entries WHERE academic_year_id = ?').run(academicYearId);
      const insEntry = db.prepare(`
        INSERT INTO timetable_entries (
          academic_year_id, class_id, stream_code, day_of_week, slot_key,
          subject_id, subject_code, subject_name, teacher_user_id, teacher_name, teacher_initials,
          entry_type, label
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      // Teacher conflict keys occupied at `(day|slotKey)` across ALL classes & streams
      const teacherBusy = new Map<string, Set<string>>();
      // Track filled `(classId|streamCode|day|slotKey)` slots
      const classSlotFilled = new Set<string>();

      // 1. Stamp BREAK and PRAYER entries on their configured active days for every configured Form stream
      for (const cls of classes) {
        const formStreams = classStreamsMap[String(cls.form_level)] || ['A'];
        for (const streamCode of formStreams) {
          for (const day of workingDays) {
            for (const slot of slots) {
              const activeOnDay = !slot.days || slot.days.length === 0 || slot.days.includes(day);
              if ((slot.slotType === 'BREAK' || slot.slotType === 'PRAYER') && activeOnDay) {
                insEntry.run(
                  academicYearId,
                  cls.id,
                  streamCode,
                  day,
                  slot.key,
                  null,
                  null,
                  null,
                  null,
                  null,
                  null,
                  slot.slotType,
                  slot.label
                );
                classSlotFilled.add(`${cls.id}|${streamCode}|${day}|${slot.key}`);
              }
            }
          }
        }
      }

      // 2. Schedule LESSON units across Forms & Streams without teacher clashes
      // Combined streams (strictly max 2 at once) are scheduled as a single shared teacher unit
      const lessonSlots = slots.filter((s) => s.slotType === 'LESSON');
      for (const cls of classes) {
        const formStreams = classStreamsMap[String(cls.form_level)] || ['A'];
        const classAllocs = allocations.filter((a) => a.class_id === cls.id);
        const streamDaySubCount = new Map<string, number>();

        interface ScheduleUnit {
          alloc: (typeof classAllocs)[number];
          streamsGroup: string[]; // 1 stream (e.g. ['C']) or max 2 combined streams (e.g. ['A', 'B'])
        }
        const units: ScheduleUnit[] = [];

        for (const alloc of classAllocs) {
          const targetStreams =
            !alloc.target_streams || alloc.target_streams === 'ALL'
              ? [...formStreams]
              : alloc.target_streams
                  .split(',')
                  .map((s) => s.trim().toUpperCase())
                  .filter((s) => formStreams.includes(s));

          const activeTargets = targetStreams.length > 0 ? targetStreams : [formStreams[0]];
          const combinePair = alloc.combine_streams
            ? alloc.combine_streams
                .split(',')
                .map((s) => s.trim().toUpperCase())
                .filter((s) => activeTargets.includes(s))
                .slice(0, 2)
            : [];

          if (combinePair.length === 2) {
            units.push({ alloc, streamsGroup: combinePair });
            for (const s of activeTargets) {
              if (!combinePair.includes(s)) {
                units.push({ alloc, streamsGroup: [s] });
              }
            }
          } else {
            for (const s of activeTargets) {
              units.push({ alloc, streamsGroup: [s] });
            }
          }
        }

        // Schedule combined units first (harder constraint) then single streams
        units.sort((a, b) => b.streamsGroup.length - a.streamsGroup.length);

        for (let uIdx = 0; uIdx < units.length; uIdx++) {
          const { alloc, streamsGroup } = units[uIdx];
          const teacherKeys = getTeacherConflictKeys(
            alloc.teacher_user_id,
            alloc.teacher_initials,
            alloc.teacher_name
          );

          let remaining = alloc.periods_per_week;
          let dayCursor = uIdx % Math.max(1, workingDays.length);
          let safety = 0;

          // Strictly cap at maxPerDay = 2 (pass 1 spreads 1/day; pass 2 allows up to 2/day, never >= 3)
          for (let pass = 1; pass <= 2 && remaining > 0; pass++) {
            const maxPerDay = pass;
            let attempts = 0;
            while (
              remaining > 0 &&
              attempts < workingDays.length * Math.max(1, lessonSlots.length) * 2 &&
              safety < 600
            ) {
              safety++;
              attempts++;
              const day = workingDays[dayCursor % workingDays.length];
              dayCursor++;
              const exceedsSubjectDailyLimit = streamsGroup.some(
                (st) => (streamDaySubCount.get(`${st}|${day}|${alloc.subject_id}`) ?? 0) >= maxPerDay
              );
              if (exceedsSubjectDailyLimit) continue;

              for (const slot of lessonSlots) {
                if (slot.days && slot.days.length > 0 && !slot.days.includes(day)) continue;

                // All streams in this unit (1 stream or max-2 combined pair) must be free in this slot
                const allStreamsFree = streamsGroup.every(
                  (st) => !classSlotFilled.has(`${cls.id}|${st}|${day}|${slot.key}`)
                );
                if (!allStreamsFree) continue;

                // Teacher must NOT be teaching ANY other class or uncombined stream at this day & slot
                const tSlotKey = `${day}|${slot.key}`;
                const busySet = teacherBusy.get(tSlotKey) ?? new Set<string>();
                if (teacherKeys.some((k) => busySet.has(k))) continue;

                // Place period for every stream in this unit (1 or 2 streams)
                for (const st of streamsGroup) {
                  insEntry.run(
                    academicYearId,
                    cls.id,
                    st,
                    day,
                    slot.key,
                    alloc.subject_id,
                    alloc.subject_code,
                    alloc.subject_name,
                    alloc.teacher_user_id,
                    alloc.teacher_name,
                    alloc.teacher_initials,
                    'LESSON',
                    streamsGroup.length === 2 ? `Combined ${streamsGroup.join(' & ')}` : null
                  );
                  classSlotFilled.add(`${cls.id}|${st}|${day}|${slot.key}`);
                  const stSubKey = `${st}|${day}|${alloc.subject_id}`;
                  streamDaySubCount.set(stSubKey, (streamDaySubCount.get(stSubKey) ?? 0) + 1);
                }
                for (const k of teacherKeys) busySet.add(k);
                teacherBusy.set(tSlotKey, busySet);
                remaining--;
                break;
              }
            }
          }

          if (remaining > 0) {
            warnings.push(
              `${cls.name} (${streamsGroup.join(' & ')}) — ${alloc.subject_code} (${alloc.teacher_initials}): ${remaining} period(s) could not be placed due to max 2 periods/day per subject, slot capacity, or teacher clash.`
            );
          }
        }
      }
    })();

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'GENERAL_TIMETABLE_GENERATED',
      entityType: 'TIMETABLE',
      entityId: academicYearId,
      details: { allocationsCount: allocations.length, warningsCount: warnings.length },
      ipAddress: req.ip,
    });

    res.json({ ok: true, warnings });
  });

  app.put('/api/timetable/entry', requireAuth, requirePermission('academic.timetable.manage'), (req: AuthenticatedRequest, res) => {
    const academicYearId = Number(req.body?.academic_year_id);
    const classId = Number(req.body?.class_id);
    const streamCode = sanitizeText(req.body?.stream_code, 12).toUpperCase() || 'A';
    const dayOfWeek = sanitizeText(req.body?.day_of_week, 20);
    const slotKey = sanitizeText(req.body?.slot_key, 30);
    const entryType = ['LESSON', 'BREAK', 'PRAYER', 'FREE'].includes(String(req.body?.entry_type))
      ? String(req.body.entry_type)
      : 'LESSON';
    const subjectId = req.body?.subject_id ? Number(req.body.subject_id) : null;
    const teacherName = sanitizeText(req.body?.teacher_name, 100) || null;
    const teacherInitials = sanitizeText(req.body?.teacher_initials, 16).toUpperCase() || null;
    const label = sanitizeText(req.body?.label, 60) || null;

    if (!academicYearId || !classId || !dayOfWeek || !slotKey) {
      return res.status(400).json({ error: 'Academic year, class, day, and slot key are required.' });
    }

    const db = getDb();

    // Prevent more than 2 periods of the same subject in one class/stream on the same day
    if (entryType === 'LESSON' && subjectId) {
      const sameDaySubjectRow = db
        .prepare(`
          SELECT COUNT(*) AS cnt
          FROM timetable_entries
          WHERE academic_year_id = ?
            AND class_id = ?
            AND stream_code = ?
            AND day_of_week = ?
            AND entry_type = 'LESSON'
            AND subject_id = ?
            AND slot_key <> ?
        `)
        .get(academicYearId, classId, streamCode, dayOfWeek, subjectId, slotKey) as { cnt: number };

      if (sameDaySubjectRow.cnt >= 2) {
        const subInfo = db.prepare('SELECT code, name FROM subjects WHERE id = ?').get(subjectId) as
          | { code: string; name: string }
          | undefined;
        const clsInfo = db.prepare('SELECT name FROM classes WHERE id = ?').get(classId) as
          | { name: string }
          | undefined;
        return res.status(409).json({
          error: `Daily subject frequency limit exceeded: ${subInfo?.code || 'Subject'} already has 2 periods in ${clsInfo?.name || 'this class'} (Stream ${streamCode}) on ${dayOfWeek}. Maximum is 2 periods per subject per day.`,
        });
      }
    }

    // Prevent teacher interference across different classes or >2 combined streams at the same time
    if (entryType === 'LESSON' && (teacherInitials || teacherName)) {
      const targetKeys = getTeacherConflictKeys(null, teacherInitials, teacherName);
      const concurrent = db
        .prepare(`
          SELECT te.class_id, te.stream_code, te.subject_id, te.subject_code, te.teacher_user_id, te.teacher_name, te.teacher_initials, c.name AS class_name
          FROM timetable_entries te
          JOIN classes c ON c.id = te.class_id
          WHERE te.academic_year_id = ?
            AND te.day_of_week = ?
            AND te.slot_key = ?
            AND te.entry_type = 'LESSON'
            AND NOT (te.class_id = ? AND te.stream_code = ?)
        `)
        .all(academicYearId, dayOfWeek, slotKey, classId, streamCode) as Array<{
        class_id: number;
        stream_code: string;
        subject_id: number | null;
        subject_code: string | null;
        teacher_user_id: number | null;
        teacher_name: string | null;
        teacher_initials: string | null;
        class_name: string;
      }>;

      const sameTeacherConcurrent = concurrent.filter((row) => {
        const rowKeys = getTeacherConflictKeys(
          row.teacher_user_id,
          row.teacher_initials,
          row.teacher_name
        );
        return targetKeys.some((k) => rowKeys.includes(k));
      });

      const differentClassOrSubject = sameTeacherConcurrent.find(
        (row) => row.class_id !== classId || row.subject_id !== subjectId
      );
      if (differentClassOrSubject) {
        return res.status(409).json({
          error: `Teacher clash: ${teacherInitials || teacherName} is already teaching ${differentClassOrSubject.subject_code || 'a lesson'} in ${differentClassOrSubject.class_name} (Stream ${differentClassOrSubject.stream_code}) on ${dayOfWeek} at this time.`,
        });
      }

      if (sameTeacherConcurrent.length >= 2) {
        return res.status(409).json({
          error: `Combined limit exceeded: ${teacherInitials || teacherName} can teach at most 2 streams simultaneously (already assigned to streams ${sameTeacherConcurrent.map((r) => r.stream_code).join(' & ')} at this time).`,
        });
      }
    }

    let subjectCode: string | null = null;
    let subjectName: string | null = null;
    if (subjectId) {
      const sub = db.prepare('SELECT code, name FROM subjects WHERE id = ?').get(subjectId) as
        | { code: string; name: string }
        | undefined;
      if (sub) {
        subjectCode = sub.code;
        subjectName = sub.name;
      }
    }

    db.prepare(`
      INSERT INTO timetable_entries (
        academic_year_id, class_id, stream_code, day_of_week, slot_key,
        subject_id, subject_code, subject_name, teacher_name, teacher_initials,
        entry_type, label
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(academic_year_id, class_id, stream_code, day_of_week, slot_key) DO UPDATE SET
        subject_id = excluded.subject_id,
        subject_code = excluded.subject_code,
        subject_name = excluded.subject_name,
        teacher_name = excluded.teacher_name,
        teacher_initials = excluded.teacher_initials,
        entry_type = excluded.entry_type,
        label = excluded.label
    `).run(
      academicYearId,
      classId,
      streamCode,
      dayOfWeek,
      slotKey,
      entryType === 'LESSON' ? subjectId : null,
      entryType === 'LESSON' ? subjectCode : null,
      entryType === 'LESSON' ? subjectName : null,
      entryType === 'LESSON' ? teacherName : null,
      entryType === 'LESSON' ? teacherInitials : null,
      entryType,
      label
    );

    res.json({ ok: true });
  });

  // =========================================================================
  // PARENT NOTIFICATIONS (PUBLISHED EXAMS ONLY, REAL PROVIDERS, RETRY)
  // =========================================================================
  app.get('/api/examinations/:id/notifications', requireAuth, requirePermission('parents.notify', 'parents.manage'), (req, res) => {
    const examId = Number(req.params.id);
    const db = getDb();
    const logs = db
      .prepare(`
        SELECT nl.*, s.admission_number, s.full_name AS student_name, p.full_name AS parent_name
        FROM notifications_log nl
        JOIN students s ON s.id = nl.student_id
        LEFT JOIN parents p ON p.id = nl.parent_id
        WHERE nl.examination_id = ?
        ORDER BY nl.sent_at DESC
        LIMIT 300
      `)
      .all(examId);

    res.json({
      logs,
      providers: {
        email: getEmailConfigStatus(),
        sms: getSmsConfigStatus(),
        whatsapp: getWhatsAppConfigStatus(),
      },
    });
  });

  async function dispatchParentNotification(params: {
    examId: number;
    examName: string;
    schoolName: string;
    studentId: number;
    studentName: string;
    admissionNumber: string;
    division: string;
    averageMark: number | null;
    parentId: number;
    channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
    recipient: string;
    baseUrl: string;
    actorId: number;
    retryCount?: number;
  }) {
    const db = getDb();
    // Create secure parent report access token (valid 30 days)
    const rawToken = generateSecureToken(24);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare(
      'INSERT INTO report_access_tokens (token_hash, examination_id, student_id, expires_at) VALUES (?, ?, ?, ?)'
    ).run(hashToken(rawToken), params.examId, params.studentId, expiresAt);

    const reportUrl = `${params.baseUrl}/?parentReport=${encodeURIComponent(rawToken)}`;
    const avgText = params.averageMark !== null ? `${params.averageMark}%` : 'N/A';
    const messageBody = `${params.schoolName}: Official results for ${params.studentName} (${params.admissionNumber}) in ${params.examName} are published. Division: ${params.division}, Average: ${avgText}. View report card: ${reportUrl}`;

    let result: { delivered: boolean; messageId?: string; error?: string };
    if (params.channel === 'EMAIL') {
      result = await sendRealEmail({
        to: params.recipient,
        subject: `${params.schoolName} — Official Results for ${params.studentName}`,
        text: messageBody,
        html: `<p>Dear Parent/Guardian,</p><p>Official examination results for <strong>${params.studentName}</strong> (${params.admissionNumber}) in <strong>${params.examName}</strong> have been approved and published by <strong>${params.schoolName}</strong>.</p><ul><li>Division: <strong>${params.division}</strong></li><li>Average Mark: <strong>${avgText}</strong></li></ul><p>Open the secure official report card link below:</p><p><a href="${reportUrl}">${reportUrl}</a></p>`,
      });
    } else if (params.channel === 'SMS') {
      result = await sendRealSms({ to: params.recipient, message: messageBody });
    } else {
      result = await sendRealWhatsApp({ to: params.recipient, bodyText: messageBody });
    }

    const ins = db
      .prepare(`
        INSERT INTO notifications_log (
          examination_id, student_id, parent_id, channel, recipient, status,
          provider_message_id, error_message, sent_by, retry_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        params.examId,
        params.studentId,
        params.parentId,
        params.channel,
        params.recipient,
        result.delivered ? 'SENT' : 'FAILED',
        result.messageId || null,
        result.error || null,
        params.actorId,
        params.retryCount ?? 0
      );

    return {
      logId: Number(ins.lastInsertRowid),
      delivered: result.delivered,
      error: result.error,
    };
  }

  app.post('/api/examinations/:id/notify-parents', requireAuth, requirePermission('parents.notify'), async (req: AuthenticatedRequest, res) => {
    const examId = Number(req.params.id);
    const channel = req.body?.channel as 'EMAIL' | 'SMS' | 'WHATSAPP';
    const studentIds = Array.isArray(req.body?.studentIds)
      ? req.body.studentIds.map(Number).filter(Number.isInteger)
      : null;

    if (!['EMAIL', 'SMS', 'WHATSAPP'].includes(channel)) {
      return res.status(400).json({ error: 'Valid notification channel (EMAIL, SMS, WHATSAPP) is required.' });
    }

    const db = getDb();
    const evalData = buildExamEvaluation(db, examId);
    if (!evalData) return res.status(404).json({ error: 'Examination not found.' });

    if (evalData.exam.status !== 'PUBLISHED') {
      return res.status(403).json({
        error: 'Unapproved or unpublished results cannot be sent to parents. Headmaster approval and publication are required first.',
      });
    }

    const school = db.prepare('SELECT school_name FROM school_settings WHERE id = 1').get() as { school_name: string };
    const targetResults = studentIds
      ? evalData.results.filter((r) => studentIds.includes(r.studentId))
      : evalData.results;

    const baseUrl = getBaseUrl(req);
    let sentCount = 0;
    let failedCount = 0;
    let skippedDuplicate = 0;
    let skippedNoContact = 0;
    const errors: string[] = [];

    for (const st of targetResults) {
      const parents = db.prepare('SELECT * FROM parents WHERE student_id = ?').all(st.studentId) as Array<{
        id: number;
        phone: string | null;
        email: string | null;
      }>;

      const matched = parents.filter((p) => (channel === 'EMAIL' ? Boolean(p.email) : Boolean(p.phone)));
      if (matched.length === 0) {
        skippedNoContact++;
        continue;
      }

      for (const parent of matched) {
        const recipient = channel === 'EMAIL' ? parent.email! : parent.phone!;
        const alreadySent = db
          .prepare(
            "SELECT id FROM notifications_log WHERE examination_id = ? AND student_id = ? AND channel = ? AND recipient = ? AND status = 'SENT'"
          )
          .get(examId, st.studentId, channel, recipient);

        if (alreadySent) {
          skippedDuplicate++;
          continue;
        }

        const out = await dispatchParentNotification({
          examId,
          examName: evalData.exam.name,
          schoolName: school.school_name,
          studentId: st.studentId,
          studentName: st.fullName,
          admissionNumber: st.admissionNumber,
          division: st.division,
          averageMark: st.averageMark,
          parentId: parent.id,
          channel,
          recipient,
          baseUrl,
          actorId: req.user!.id,
        });

        if (out.delivered) sentCount++;
        else {
          failedCount++;
          if (out.error && errors.length < 3) errors.push(out.error);
        }
      }
    }

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'PARENT_NOTIFICATIONS_DISPATCHED',
      entityType: 'EXAMINATION',
      entityId: examId,
      details: { channel, sentCount, failedCount, skippedDuplicate, skippedNoContact },
      ipAddress: req.ip,
    });

    res.json({
      sentCount,
      failedCount,
      skippedDuplicate,
      skippedNoContact,
      errors,
    });
  });

  app.post('/api/notifications/:logId/retry', requireAuth, requirePermission('parents.notify'), async (req: AuthenticatedRequest, res) => {
    const logId = Number(req.params.logId);
    const db = getDb();
    const row = db.prepare('SELECT * FROM notifications_log WHERE id = ?').get(logId) as
      | {
          id: number;
          examination_id: number;
          student_id: number;
          parent_id: number;
          channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
          recipient: string;
          retry_count: number;
        }
      | undefined;

    if (!row) return res.status(404).json({ error: 'Notification log entry not found.' });
    const evalData = buildExamEvaluation(db, row.examination_id);
    if (!evalData || evalData.exam.status !== 'PUBLISHED') {
      return res.status(403).json({ error: 'Examination must be published before sending notifications.' });
    }
    const st = evalData.results.find((r) => r.studentId === row.student_id);
    if (!st) return res.status(404).json({ error: 'Student not found.' });
    const school = db.prepare('SELECT school_name FROM school_settings WHERE id = 1').get() as { school_name: string };

    const out = await dispatchParentNotification({
      examId: row.examination_id,
      examName: evalData.exam.name,
      schoolName: school.school_name,
      studentId: st.studentId,
      studentName: st.fullName,
      admissionNumber: st.admissionNumber,
      division: st.division,
      averageMark: st.averageMark,
      parentId: row.parent_id,
      channel: row.channel,
      recipient: row.recipient,
      baseUrl: getBaseUrl(req),
      actorId: req.user!.id,
      retryCount: row.retry_count + 1,
    });

    res.json(out);
  });

  // =========================================================================
  // IT ADMIN: AUDIT LOGS, REAL PROVIDER VERIFICATION & DATABASE BACKUPS
  // =========================================================================
  app.get('/api/admin/audit-logs', requireAuth, requirePermission('system.audit.view'), (req, res) => {
    const action = sanitizeText(req.query.action, 80);
    const search = sanitizeText(req.query.search, 100);
    const db = getDb();

    const where: string[] = ['1=1'];
    const params: string[] = [];
    if (action) {
      where.push('action = ?');
      params.push(action);
    }
    if (search) {
      where.push('(user_email LIKE ? OR action LIKE ? OR entity_type LIKE ? OR details_json LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    const logs = db
      .prepare(`SELECT * FROM audit_logs WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT 300`)
      .all(...params);
    res.json({ logs });
  });

  app.get('/api/admin/providers-status', requireAuth, requirePermission('system.notifications.config'), (_req, res) => {
    res.json({
      email: getEmailConfigStatus(),
      sms: getSmsConfigStatus(),
      whatsapp: getWhatsAppConfigStatus(),
    });
  });

  app.post('/api/admin/test-email', requireAuth, requirePermission('system.notifications.config'), async (req: AuthenticatedRequest, res) => {
    const to = sanitizeText(req.body?.to, 160).toLowerCase() || req.user!.email;
    if (!isValidEmail(to)) return res.status(400).json({ error: 'Valid recipient email is required.' });

    const verify = await verifySmtpTransport();
    if (!verify.ok) {
      return res.status(503).json({ delivered: false, error: verify.error });
    }

    const sent = await sendRealEmail({
      to,
      subject: 'SMTP Verification Test — Mabira Secondary School SRMS',
      text: 'This is a real SMTP delivery test from the Mabira Secondary School Results Management System.',
      html: '<p>This is a real <strong>SMTP delivery verification test</strong> from the <strong>Mabira Secondary School Results Management System</strong>.</p>',
    });

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'SMTP_TEST_EMAIL',
      entityType: 'SYSTEM',
      details: { to, delivered: sent.delivered, error: sent.error },
      ipAddress: req.ip,
    });

    if (!sent.delivered) {
      return res.status(503).json(sent);
    }
    return res.json(sent);
  });

  app.get('/api/admin/backups', requireAuth, requirePermission('system.backups.manage'), (_req, res) => {
    const db = getDb();
    const backups = db
      .prepare(`
        SELECT bm.*, u.full_name AS created_by_name
        FROM backups_metadata bm
        LEFT JOIN users u ON u.id = bm.created_by
        ORDER BY bm.created_at DESC
      `)
      .all();
    res.json({ backups });
  });

  app.post('/api/admin/backups', requireAuth, requirePermission('system.backups.manage'), async (req: AuthenticatedRequest, res) => {
    const notes = sanitizeText(req.body?.notes, 200) || 'Manual IT Administrator backup';
    const created = await createDatabaseBackup({
      backupType: 'MANUAL',
      createdBy: req.user!.id,
      notes,
    });

    logAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: 'DATABASE_BACKUP_CREATED',
      entityType: 'BACKUP',
      entityId: created.id,
      details: { filename: created.filename, sizeBytes: created.sizeBytes },
      ipAddress: req.ip,
    });

    res.status(201).json(created);
  });

  app.get('/api/admin/backups/:filename/download', requireAuth, requirePermission('system.backups.manage'), (req, res) => {
    const clean = path.basename(req.params.filename);
    const fullPath = path.resolve(BACKUPS_DIR, clean);
    if (!fullPath.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(fullPath)) {
      return res.status(404).json({ error: 'Backup file not found.' });
    }
    return res.download(fullPath, clean);
  });

  app.post('/api/admin/backups/:filename/restore', requireAuth, requirePermission('system.backups.manage'), async (req: AuthenticatedRequest, res) => {
    const clean = path.basename(req.params.filename);
    const fullPath = path.resolve(BACKUPS_DIR, clean);
    if (!fullPath.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(fullPath)) {
      return res.status(404).json({ error: 'Backup file not found.' });
    }

    try {
      await restoreDatabaseFromFile(fullPath, req.user!.id);
      logAuditEvent({
        userId: req.user!.id,
        userEmail: req.user!.email,
        action: 'DATABASE_RESTORED',
        entityType: 'BACKUP',
        entityId: clean,
        ipAddress: req.ip,
      });
      res.json({ ok: true, message: `Database restored successfully from ${clean}.` });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Restore failed.' });
    }
  });

  app.post(
    '/api/admin/backups/upload-restore',
    requireAuth,
    requirePermission('system.backups.manage'),
    backupUpload.single('file'),
    async (req: AuthenticatedRequest, res) => {
      if (!req.file) return res.status(400).json({ error: 'Backup .db file is required.' });
      const tempName = `uploaded_restore_${crypto.randomUUID()}.db`;
      const tempPath = path.resolve(BACKUPS_DIR, tempName);
      if (!tempPath.startsWith(BACKUPS_DIR + path.sep)) {
        return res.status(400).json({ error: 'Invalid temporary backup path.' });
      }
      fs.writeFileSync(tempPath, req.file.buffer);
      const check = validateSqliteBackupFile(tempPath);
      if (!check.valid) {
        fs.unlinkSync(tempPath);
        return res.status(400).json({ error: check.error });
      }
      try {
        await restoreDatabaseFromFile(tempPath, req.user!.id);
        logAuditEvent({
          userId: req.user!.id,
          userEmail: req.user!.email,
          action: 'DATABASE_RESTORED_FROM_UPLOAD',
          entityType: 'BACKUP',
          entityId: tempName,
          ipAddress: req.ip,
        });
        res.json({ ok: true, message: 'Database restored from uploaded backup file.' });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Restore failed.' });
      }
    }
  );

  return app;
}

async function startServer() {
  getDb();
  const app = createApp();
  const port = Number(process.env.PORT || 3000);

  // Schedule lightweight daily automated backup check
  const runScheduledBackupCheck = async () => {
    try {
      const db = getDb();
      const recent = db
        .prepare("SELECT id FROM backups_metadata WHERE backup_type = 'AUTOMATED' AND created_at > datetime('now', '-24 hours')")
        .get();
      if (!recent) {
        await createDatabaseBackup({
          backupType: 'AUTOMATED',
          notes: 'Automated 24-hour scheduled SQLite snapshot',
        });
      }
    } catch {
      // Non-fatal background check
    }
  };
  void runScheduledBackupCheck();
  setInterval(() => void runScheduledBackupCheck(), 6 * 60 * 60 * 1000);

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Mabira Secondary School SRMS running on http://0.0.0.0:${port}`);
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  void startServer();
}
