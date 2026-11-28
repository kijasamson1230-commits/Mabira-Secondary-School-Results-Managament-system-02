import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { RoleCode } from '../src/shared/types.ts';

export const ALL_PERMISSIONS = [
  'system.settings.manage',
  'system.media.manage',
  'system.backups.manage',
  'system.audit.view',
  'system.notifications.config',
  'users.manage',
  'roles.assign',
  'academic.years.manage',
  'academic.classes.manage',
  'academic.subjects.manage',
  'academic.combinations.manage',
  'academic.students.manage',
  'academic.teachers.assign',
  'academic.timetable.manage',
  'timetable.view',
  'exams.create',
  'exams.rules.manage',
  'exams.marks.entry_assigned',
  'exams.marks.entry_all',
  'exams.marks.verify',
  'exams.submit_for_approval',
  'exams.approve_reject',
  'exams.publish',
  'reports.view_all',
  'reports.generate',
  'reports.comments.teacher',
  'reports.comments.academic',
  'reports.comments.headmaster',
  'certificates.view',
  'parents.manage',
  'parents.notify',
  'analytics.view_school',
] as const;

export type Permission = (typeof ALL_PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<RoleCode, Permission[]> = {
  IT_ADMIN: [...ALL_PERMISSIONS],
  HEADMASTER: [
    'analytics.view_school',
    'reports.view_all',
    'reports.generate',
    'reports.comments.headmaster',
    'certificates.view',
    'timetable.view',
    'exams.approve_reject',
    'exams.publish',
    'parents.notify',
  ],
  ACADEMIC_MASTER: [
    'analytics.view_school',
    'academic.years.manage',
    'academic.classes.manage',
    'academic.subjects.manage',
    'academic.combinations.manage',
    'academic.students.manage',
    'academic.teachers.assign',
    'academic.timetable.manage',
    'timetable.view',
    'exams.marks.verify',
    'exams.submit_for_approval',
    'reports.view_all',
    'reports.generate',
    'reports.comments.academic',
    'certificates.view',
    'parents.manage',
    'parents.notify',
  ],
  EXAM_MASTER: [
    'exams.create',
    'exams.rules.manage',
    'exams.marks.entry_all',
    'exams.marks.verify',
    'exams.submit_for_approval',
  ],
  TEACHER: [
    'exams.marks.entry_assigned',
    'timetable.view',
  ],
};

export function resolvePermissions(roles: RoleCode[]): Permission[] {
  const set = new Set<Permission>();
  for (const role of roles) {
    const perms = ROLE_PERMISSIONS[role];
    if (perms) {
      for (const p of perms) set.add(p);
    }
  }
  return Array.from(set);
}

export function resolveEffectivePermissions(
  roles: RoleCode[],
  customPermissionsJson?: string | null
): Permission[] {
  if (roles.includes('IT_ADMIN')) {
    return [...ALL_PERMISSIONS];
  }
  const base = new Set<Permission>(resolvePermissions(roles));
  if (customPermissionsJson) {
    try {
      const parsed = JSON.parse(customPermissionsJson) as {
        grant?: string[];
        revoke?: string[];
      };
      const validSet = new Set<string>(ALL_PERMISSIONS);
      if (Array.isArray(parsed.grant)) {
        for (const p of parsed.grant) {
          if (validSet.has(p)) base.add(p as Permission);
        }
      }
      if (Array.isArray(parsed.revoke)) {
        for (const p of parsed.revoke) {
          base.delete(p as Permission);
        }
      }
    } catch {
      // Ignore malformed custom JSON safely
    }
  }
  return Array.from(base);
}

export function safeTimingEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexKey] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(hexKey, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function validateStrongPassword(password: string): { valid: boolean; message?: string } {
  if (typeof password !== 'string' || password.length < 10) {
    return { valid: false, message: 'Password must be at least 10 characters long.' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, message: 'Password must include at least one uppercase letter.' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, message: 'Password must include at least one lowercase letter.' };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, message: 'Password must include at least one number.' };
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return { valid: false, message: 'Password must include at least one special character.' };
  }
  return { valid: true };
}

export function generateSecureToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function isValidEmail(email: unknown): email is string {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed) && trimmed.length <= 160;
}

export function isValidUsername(username: unknown): username is string {
  if (typeof username !== 'string') return false;
  const trimmed = username.trim();
  return /^[a-zA-Z0-9._-]{3,40}$/.test(trimmed);
}

export function deriveUsernameFromEmail(email: string): string {
  const local = email.split('@')[0] || 'staff';
  const cleaned = local.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 32).toLowerCase();
  return cleaned.length >= 3 ? cleaned : `user_${cleaned || 'mabira'}`;
}

export function sanitizeText(value: unknown, maxLen = 500): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

export function createRateLimiter(options: { windowMs: number; max: number; keyPrefix: string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${ip}`;
    const now = Date.now();
    const record = hits.get(key);

    if (!record || record.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }

    if (record.count >= options.max) {
      const retryAfterSec = Math.ceil((record.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: `Too many requests. Please wait ${retryAfterSec} seconds before trying again.`,
      });
    }

    record.count++;
    return next();
  };
}
