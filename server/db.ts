import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_A_LEVEL_RULES, DEFAULT_O_LEVEL_RULES } from '../src/shared/nectaEngine.ts';
import type { FlyingImageItem } from '../src/shared/types.ts';
import { deriveUsernameFromEmail } from './security.ts';

const ROOT_DIR = process.cwd();
export const DATA_DIR = path.resolve(ROOT_DIR, 'data');
export const UPLOADS_DIR = process.env.MABIRA_UPLOADS_DIR
  ? path.resolve(process.env.MABIRA_UPLOADS_DIR)
  : path.resolve(ROOT_DIR, 'uploads');
export const BACKUPS_DIR = process.env.MABIRA_BACKUPS_DIR
  ? path.resolve(process.env.MABIRA_BACKUPS_DIR)
  : path.resolve(ROOT_DIR, 'backups');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

export function getDbPath(): string {
  return process.env.MABIRA_DB_PATH
    ? path.resolve(process.env.MABIRA_DB_PATH)
    : path.resolve(DATA_DIR, 'mabira_srms.db');
}

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!dbInstance) {
    dbInstance = openAndMigrateDatabase(getDbPath());
  }
  return dbInstance;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export function openAndMigrateDatabase(dbPath: string): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = DELETE');
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  runMigrations(db);
  seedReferenceData(db);
  return db;
}

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const applied = new Set<number>(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map(
      (r) => r.version
    )
  );

  const migrations: Array<{ version: number; name: string; sql: string }> = [
    {
      version: 1,
      name: 'initial_mabira_srms_schema',
      sql: `
        CREATE TABLE IF NOT EXISTS school_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          school_name TEXT NOT NULL,
          district TEXT NOT NULL,
          region TEXT NOT NULL,
          country TEXT NOT NULL,
          address TEXT NOT NULL,
          phone_primary TEXT NOT NULL,
          phone_secondary TEXT NOT NULL,
          email TEXT NOT NULL,
          motto TEXT NOT NULL,
          registration_number TEXT NOT NULL,
          headmaster_name TEXT NOT NULL,
          headmaster_title TEXT NOT NULL,
          report_header TEXT NOT NULL,
          report_footer TEXT NOT NULL,
          primary_color TEXT NOT NULL DEFAULT '#064E3B',
          accent_color TEXT NOT NULL DEFAULT '#B45309',
          logo_url TEXT NOT NULL,
          hero_image_url TEXT NOT NULL,
          study_image_url TEXT NOT NULL,
          show_ambient_images INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS roles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          description TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          full_name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          phone TEXT,
          password_hash TEXT,
          status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION' CHECK (status IN ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED')),
          is_email_verified INTEGER NOT NULL DEFAULT 0,
          verification_token_hash TEXT,
          verification_expires_at TEXT,
          reset_token_hash TEXT,
          reset_expires_at TEXT,
          failed_login_attempts INTEGER NOT NULL DEFAULT 0,
          locked_until TEXT,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

        CREATE TABLE IF NOT EXISTS user_roles (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
          assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, role_id)
        );

        CREATE TABLE IF NOT EXISTS role_assignment_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role_code TEXT NOT NULL,
          action TEXT NOT NULL CHECK (action IN ('ASSIGNED', 'REMOVED')),
          performed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          performed_at TEXT NOT NULL DEFAULT (datetime('now')),
          notes TEXT
        );

        CREATE TABLE IF NOT EXISTS sessions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          token_hash TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at TEXT NOT NULL,
          ip_address TEXT,
          user_agent TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          last_active_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

        CREATE TABLE IF NOT EXISTS academic_years (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          is_current INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS classes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          form_level INTEGER NOT NULL CHECK (form_level BETWEEN 1 AND 6),
          level TEXT NOT NULL CHECK (level IN ('O_LEVEL', 'A_LEVEL')),
          name TEXT NOT NULL,
          stream TEXT NOT NULL,
          academic_year_id INTEGER NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
          class_teacher_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          UNIQUE (form_level, stream, academic_year_id)
        );

        CREATE TABLE IF NOT EXISTS subjects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          level TEXT NOT NULL CHECK (level IN ('O_LEVEL', 'A_LEVEL', 'BOTH')),
          category TEXT NOT NULL CHECK (category IN ('CORE_COMPULSORY', 'ELECTIVE', 'PRINCIPAL', 'SUBSIDIARY')),
          is_compulsory INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS combinations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          cluster TEXT NOT NULL,
          principal_subject_ids_json TEXT NOT NULL,
          subsidiary_subject_ids_json TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS students (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          admission_number TEXT NOT NULL UNIQUE,
          full_name TEXT NOT NULL,
          gender TEXT NOT NULL CHECK (gender IN ('M', 'F')),
          date_of_birth TEXT,
          boarding_status TEXT NOT NULL DEFAULT 'DAY' CHECK (boarding_status IN ('DAY', 'BOARDING')),
          class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE RESTRICT,
          academic_year_id INTEGER NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
          combination_id INTEGER REFERENCES combinations(id) ON DELETE SET NULL,
          status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'GRADUATED', 'TRANSFERRED')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_id);
        CREATE INDEX IF NOT EXISTS idx_students_year ON students(academic_year_id);

        CREATE TABLE IF NOT EXISTS student_subjects (
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
          subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
          academic_year_id INTEGER NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
          is_exempted INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (student_id, subject_id, academic_year_id)
        );

        CREATE TABLE IF NOT EXISTS parents (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
          full_name TEXT NOT NULL,
          relationship TEXT NOT NULL,
          phone TEXT,
          email TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_parents_student ON parents(student_id);

        CREATE TABLE IF NOT EXISTS teacher_assignments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          teacher_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
          subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
          academic_year_id INTEGER NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
          UNIQUE (teacher_user_id, class_id, subject_id, academic_year_id)
        );

        CREATE TABLE IF NOT EXISTS grading_profiles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          level TEXT NOT NULL CHECK (level IN ('O_LEVEL', 'A_LEVEL')),
          exam_category TEXT NOT NULL,
          rules_json TEXT NOT NULL,
          verified_against_necta INTEGER NOT NULL DEFAULT 1,
          verification_notes TEXT,
          updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS examinations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          exam_type TEXT NOT NULL CHECK (exam_type IN (
            'INTERNAL_MIDTERM', 'INTERNAL_TERMINAL', 'INTERNAL_ANNUAL',
            'NECTA_MOCK', 'NECTA_FTNA', 'NECTA_CSEE', 'NECTA_ACSEE'
          )),
          is_official_necta INTEGER NOT NULL DEFAULT 0,
          level TEXT NOT NULL CHECK (level IN ('O_LEVEL', 'A_LEVEL')),
          academic_year_id INTEGER NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
          grading_profile_id INTEGER NOT NULL REFERENCES grading_profiles(id) ON DELETE RESTRICT,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL,
          marks_entry_open INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'MARKS_ENTRY' CHECK (status IN (
            'DRAFT', 'MARKS_ENTRY', 'VERIFIED', 'SUBMITTED_FOR_APPROVAL', 'APPROVED', 'REJECTED', 'PUBLISHED'
          )),
          headmaster_comment TEXT,
          approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          approved_at TEXT,
          published_at TEXT,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS examination_subjects (
          examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
          subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
          PRIMARY KEY (examination_id, subject_id)
        );

        CREATE TABLE IF NOT EXISTS marks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
          subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
          score REAL,
          status TEXT NOT NULL DEFAULT 'INCOMPLETE' CHECK (status IN ('PRESENT', 'ABSENT', 'INCOMPLETE', 'EXEMPTED')),
          entered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          entered_at TEXT,
          modified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          modified_at TEXT,
          verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          verified_at TEXT,
          UNIQUE (examination_id, student_id, subject_id)
        );

        CREATE INDEX IF NOT EXISTS idx_marks_exam ON marks(examination_id);
        CREATE INDEX IF NOT EXISTS idx_marks_student ON marks(student_id);

        CREATE TABLE IF NOT EXISTS marks_audit_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          mark_id INTEGER REFERENCES marks(id) ON DELETE SET NULL,
          examination_id INTEGER NOT NULL,
          student_id INTEGER NOT NULL,
          subject_id INTEGER NOT NULL,
          previous_score REAL,
          new_score REAL,
          previous_status TEXT,
          new_status TEXT NOT NULL,
          changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          changed_at TEXT NOT NULL DEFAULT (datetime('now')),
          reason TEXT
        );

        CREATE TABLE IF NOT EXISTS report_comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
          class_teacher_comment TEXT,
          academic_master_comment TEXT,
          headmaster_comment TEXT,
          attendance_days INTEGER,
          total_school_days INTEGER,
          updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (examination_id, student_id)
        );

        CREATE TABLE IF NOT EXISTS report_access_tokens (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          token_hash TEXT NOT NULL UNIQUE,
          examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS notifications_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
          parent_id INTEGER REFERENCES parents(id) ON DELETE SET NULL,
          channel TEXT NOT NULL CHECK (channel IN ('EMAIL', 'SMS', 'WHATSAPP')),
          recipient TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
          provider_message_id TEXT,
          error_message TEXT,
          sent_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          sent_at TEXT NOT NULL DEFAULT (datetime('now')),
          retry_count INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          user_email TEXT,
          action TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT,
          details_json TEXT,
          ip_address TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

        CREATE TABLE IF NOT EXISTS backups_metadata (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          filename TEXT NOT NULL UNIQUE,
          size_bytes INTEGER NOT NULL,
          backup_type TEXT NOT NULL DEFAULT 'MANUAL' CHECK (backup_type IN ('MANUAL', 'AUTOMATED', 'PRE_RESTORE')),
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          notes TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `,
    },
    {
      version: 2,
      name: 'timetable_certificates_and_streamless_classes',
      sql: `
        ALTER TABLE students ADD COLUMN photo_url TEXT NOT NULL DEFAULT '';
        ALTER TABLE school_settings ADD COLUMN national_logo_url TEXT NOT NULL DEFAULT '';

        CREATE TABLE IF NOT EXISTS timetable_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          working_days_json TEXT NOT NULL,
          slots_json TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS timetable_allocations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          academic_year_id INTEGER NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
          class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
          subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
          teacher_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          teacher_name TEXT NOT NULL,
          teacher_initials TEXT NOT NULL,
          periods_per_week INTEGER NOT NULL CHECK (periods_per_week BETWEEN 1 AND 30),
          UNIQUE (academic_year_id, class_id, subject_id)
        );

        CREATE TABLE IF NOT EXISTS timetable_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          academic_year_id INTEGER NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
          class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
          day_of_week TEXT NOT NULL,
          slot_key TEXT NOT NULL,
          subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
          subject_code TEXT,
          subject_name TEXT,
          teacher_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          teacher_name TEXT,
          teacher_initials TEXT,
          entry_type TEXT NOT NULL DEFAULT 'LESSON' CHECK (entry_type IN ('LESSON', 'BREAK', 'PRAYER', 'FREE')),
          label TEXT,
          UNIQUE (academic_year_id, class_id, day_of_week, slot_key)
        );
      `,
    },
    {
      version: 3,
      name: 'timetable_streams_and_combined_sessions',
      sql: `
        ALTER TABLE timetable_settings ADD COLUMN class_streams_json TEXT NOT NULL DEFAULT '{"1":["A"],"2":["A"],"3":["A"],"4":["A"],"5":["A"],"6":["A"]}';

        CREATE TABLE timetable_allocations_v3 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          academic_year_id INTEGER NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
          class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
          subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
          teacher_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          teacher_name TEXT NOT NULL,
          teacher_initials TEXT NOT NULL,
          periods_per_week INTEGER NOT NULL CHECK (periods_per_week BETWEEN 1 AND 30),
          target_streams TEXT NOT NULL DEFAULT 'ALL',
          combine_streams TEXT NOT NULL DEFAULT '',
          UNIQUE (academic_year_id, class_id, subject_id, target_streams)
        );
        INSERT INTO timetable_allocations_v3 (
          id, academic_year_id, class_id, subject_id, teacher_user_id, teacher_name, teacher_initials, periods_per_week, target_streams, combine_streams
        )
        SELECT id, academic_year_id, class_id, subject_id, teacher_user_id, teacher_name, teacher_initials, periods_per_week, 'ALL', ''
        FROM timetable_allocations;
        DROP TABLE timetable_allocations;
        ALTER TABLE timetable_allocations_v3 RENAME TO timetable_allocations;

        CREATE TABLE timetable_entries_v3 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          academic_year_id INTEGER NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
          class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
          stream_code TEXT NOT NULL DEFAULT 'A',
          day_of_week TEXT NOT NULL,
          slot_key TEXT NOT NULL,
          subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
          subject_code TEXT,
          subject_name TEXT,
          teacher_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          teacher_name TEXT,
          teacher_initials TEXT,
          entry_type TEXT NOT NULL DEFAULT 'LESSON' CHECK (entry_type IN ('LESSON', 'BREAK', 'PRAYER', 'FREE')),
          label TEXT,
          UNIQUE (academic_year_id, class_id, stream_code, day_of_week, slot_key)
        );
        INSERT INTO timetable_entries_v3 (
          id, academic_year_id, class_id, stream_code, day_of_week, slot_key, subject_id, subject_code, subject_name, teacher_user_id, teacher_name, teacher_initials, entry_type, label
        )
        SELECT id, academic_year_id, class_id, 'A', day_of_week, slot_key, subject_id, subject_code, subject_name, teacher_user_id, teacher_name, teacher_initials, entry_type, label
        FROM timetable_entries;
        DROP TABLE timetable_entries;
        ALTER TABLE timetable_entries_v3 RENAME TO timetable_entries;
      `,
    },
    {
      version: 4,
      name: 'necta_practical_and_component_assessment',
      sql: `
        CREATE TABLE IF NOT EXISTS subject_assessment_formats (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
          level TEXT NOT NULL CHECK (level IN ('O_LEVEL', 'A_LEVEL')),
          exam_category TEXT NOT NULL DEFAULT 'STANDARD',
          format_name TEXT NOT NULL,
          source_authority TEXT NOT NULL DEFAULT 'OFFICIAL_NECTA' CHECK (source_authority IN ('OFFICIAL_NECTA', 'SCHOOL_CONFIGURABLE')),
          official_doc_ref TEXT NOT NULL DEFAULT '',
          official_doc_url TEXT NOT NULL DEFAULT '',
          aggregation_mode TEXT NOT NULL DEFAULT 'RAW_SUM_TO_100' CHECK (aggregation_mode IN ('SINGLE_PAPER', 'RAW_SUM_TO_100', 'WEIGHTED_COMPONENTS', 'BEST_COMPONENTS')),
          total_raw_marks REAL NOT NULL DEFAULT 100,
          requires_all_required_components INTEGER NOT NULL DEFAULT 1,
          notes TEXT NOT NULL DEFAULT '',
          is_default INTEGER NOT NULL DEFAULT 1,
          is_active INTEGER NOT NULL DEFAULT 1,
          updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (subject_id, level, exam_category, format_name)
        );

        CREATE INDEX IF NOT EXISTS idx_saf_subject_level ON subject_assessment_formats(subject_id, level);

        CREATE TABLE IF NOT EXISTS subject_assessment_components (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          format_id INTEGER NOT NULL REFERENCES subject_assessment_formats(id) ON DELETE CASCADE,
          paper_code TEXT NOT NULL,
          component_name TEXT NOT NULL,
          component_type TEXT NOT NULL CHECK (component_type IN ('THEORY', 'PRACTICAL', 'OTHER', 'CA')),
          max_marks REAL NOT NULL CHECK (max_marks > 0),
          weight_percent REAL,
          duration_minutes INTEGER,
          is_required INTEGER NOT NULL DEFAULT 1,
          rubric_summary TEXT NOT NULL DEFAULT '',
          sort_order INTEGER NOT NULL DEFAULT 1,
          UNIQUE (format_id, paper_code)
        );

        CREATE INDEX IF NOT EXISTS idx_sac_format ON subject_assessment_components(format_id);

        CREATE TABLE IF NOT EXISTS examination_subject_formats (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
          subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
          assessment_format_id INTEGER NOT NULL REFERENCES subject_assessment_formats(id) ON DELETE RESTRICT,
          aggregation_mode_override TEXT CHECK (aggregation_mode_override IN ('SINGLE_PAPER', 'RAW_SUM_TO_100', 'WEIGHTED_COMPONENTS', 'BEST_COMPONENTS')),
          weights_override_json TEXT,
          updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (examination_id, subject_id)
        );

        CREATE TABLE IF NOT EXISTS mark_components (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
          student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
          subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
          component_id INTEGER NOT NULL REFERENCES subject_assessment_components(id) ON DELETE CASCADE,
          raw_score REAL,
          max_marks_snapshot REAL NOT NULL DEFAULT 100,
          status TEXT NOT NULL DEFAULT 'INCOMPLETE' CHECK (status IN ('PRESENT', 'ABSENT', 'INCOMPLETE', 'EXEMPTED')),
          entered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          entered_at TEXT,
          modified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          modified_at TEXT,
          verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          verified_at TEXT,
          UNIQUE (examination_id, student_id, component_id)
        );

        CREATE INDEX IF NOT EXISTS idx_mc_exam_sub ON mark_components(examination_id, subject_id);
        CREATE INDEX IF NOT EXISTS idx_mc_student ON mark_components(student_id);

        ALTER TABLE marks_audit_history ADD COLUMN component_id INTEGER;
        ALTER TABLE marks_audit_history ADD COLUMN paper_code TEXT;
        ALTER TABLE marks_audit_history ADD COLUMN component_name TEXT;
      `,
    },
    {
      version: 5,
      name: 'it_admin_username_recovery_and_permissions',
      sql: `
        ALTER TABLE users ADD COLUMN username TEXT;
        ALTER TABLE users ADD COLUMN account_state TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (account_state IN ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED'));
        ALTER TABLE users ADD COLUMN responsibilities TEXT NOT NULL DEFAULT '';
        ALTER TABLE users ADD COLUMN custom_permissions_json TEXT;
        ALTER TABLE users ADD COLUMN last_login_at TEXT;
        ALTER TABLE users ADD COLUMN deactivated_at TEXT;
      `,
    },
    {
      version: 6,
      name: 'flying_images_carousel_settings',
      sql: `
        ALTER TABLE school_settings ADD COLUMN flying_images_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE school_settings ADD COLUMN flying_image_interval_sec INTEGER NOT NULL DEFAULT 5;
      `,
    },
  ];

  for (const m of migrations) {
    if (!applied.has(m.version)) {
      const tx = db.transaction(() => {
        db.exec(m.sql);
        if (m.version === 2) {
          consolidateStreamClassesToForms(db);
        }
        if (m.version === 5) {
          backfillUsernamesAndAccountStates(db);
        }
        db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
          m.version,
          m.name
        );
      });
      tx();
    }
  }
}

function backfillUsernamesAndAccountStates(db: Database.Database): void {
  const existingUsers = db
    .prepare('SELECT id, email, status, username FROM users ORDER BY id ASC')
    .all() as Array<{ id: number; email: string; status: string; username: string | null }>;

  const usedUsernames = new Set<string>();
  const upd = db.prepare('UPDATE users SET username = ?, account_state = ? WHERE id = ?');

  for (const u of existingUsers) {
    let candidate = (u.username || deriveUsernameFromEmail(u.email)).toLowerCase();
    let suffix = 1;
    while (usedUsernames.has(candidate)) {
      candidate = `${deriveUsernameFromEmail(u.email).slice(0, 28)}_${suffix++}`;
    }
    usedUsernames.add(candidate);
    const state = ['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED'].includes(u.status)
      ? u.status
      : 'ACTIVE';
    upd.run(candidate, state, u.id);
  }

  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username COLLATE NOCASE);');
}

function consolidateStreamClassesToForms(db: Database.Database): void {
  const rows = db
    .prepare('SELECT id, form_level, academic_year_id, stream, class_teacher_id FROM classes ORDER BY academic_year_id ASC, form_level ASC, id ASC')
    .all() as Array<{ id: number; form_level: number; academic_year_id: number; stream: string; class_teacher_id: number | null }>;

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.academic_year_id}:${row.form_level}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  for (const group of groups.values()) {
    const canonical = group.find((g) => g.stream === '') || group[0];
    if (!canonical) continue;

    for (const other of group) {
      if (other.id === canonical.id) continue;
      db.prepare('UPDATE students SET class_id = ? WHERE class_id = ?').run(canonical.id, other.id);

      // Move teacher assignments cleanly without violating UNIQUE constraint
      const assignments = db
        .prepare('SELECT id, teacher_user_id, subject_id, academic_year_id FROM teacher_assignments WHERE class_id = ?')
        .all(other.id) as Array<{ id: number; teacher_user_id: number; subject_id: number; academic_year_id: number }>;
      for (const a of assignments) {
        db.prepare(
          'INSERT OR IGNORE INTO teacher_assignments (teacher_user_id, class_id, subject_id, academic_year_id) VALUES (?, ?, ?, ?)'
        ).run(a.teacher_user_id, canonical.id, a.subject_id, a.academic_year_id);
        db.prepare('DELETE FROM teacher_assignments WHERE id = ?').run(a.id);
      }

      if (!canonical.class_teacher_id && other.class_teacher_id) {
        db.prepare('UPDATE classes SET class_teacher_id = ? WHERE id = ?').run(other.class_teacher_id, canonical.id);
        canonical.class_teacher_id = other.class_teacher_id;
      }

      db.prepare('DELETE FROM classes WHERE id = ?').run(other.id);
    }

    if (canonical.stream !== '') {
      db.prepare("UPDATE classes SET stream = '' WHERE id = ?").run(canonical.id);
    }
  }
}

function seedReferenceData(db: Database.Database): void {
  const tx = db.transaction(() => {
    // 1. School settings (Idempotent)
    const settingsExists = db.prepare('SELECT id FROM school_settings WHERE id = 1').get();
    if (!settingsExists) {
      db.prepare(`
        INSERT INTO school_settings (
          id, school_name, district, region, country, address,
          phone_primary, phone_secondary, email, motto, registration_number,
          headmaster_name, headmaster_title, report_header, report_footer,
          primary_color, accent_color, logo_url, hero_image_url, study_image_url, show_ambient_images
        ) VALUES (
          1,
          'Mabira Secondary School',
          'Kyerwa District Council',
          'Kagera Region',
          'Tanzania',
          'P.O. Box 72, Kyerwa, Kagera, Tanzania',
          '0769387817',
          '0614387817',
          'kijasamson1230@gmail.com',
          'Elimu ni Mwanga wa Maendeleo',
          'S.XXXX (Verify Official Reg. No.)',
          'Head of School',
          'Headmaster',
          'THE UNITED REPUBLIC OF TANZANIA — PRESIDENT''S OFFICE, REGIONAL ADMINISTRATION AND LOCAL GOVERNMENT',
          'Mabira Secondary School · Kyerwa District Council · Kagera Region · Official Academic Transcript',
          '#064E3B',
          '#B45309',
          '/src/assets/images/school_crest_emblem_1795675454794.jpg',
          '/src/assets/images/campus_hero_kagera_1795675455732.jpg',
          '/src/assets/images/library_study_subtle_1795675455783.jpg',
          1
        )
      `).run();
    }

    // 2. Roles
    const roles: Array<[string, string, string]> = [
      ['IT_ADMIN', 'IT Administrator', 'Highest system authority with full access to security, users, school branding, backups, audit logs, and all academic modules.'],
      ['HEADMASTER', 'Headmaster', 'School-wide academic oversight, class/subject rankings, gender & historical comparisons, report cards, certificates, and final approval/publication of results.'],
      ['ACADEMIC_MASTER', 'Academic Master', 'Manages students, classes (Forms I-VI), teachers, timetable, academic years, combinations, report verification, and submissions for approval.'],
      ['EXAM_MASTER', 'Examination Master', 'Creates examinations, configures NECTA/internal rules, enters and verifies examination marks, checks missing marks, and submits examinations for approval.'],
      ['TEACHER', 'Subject / Class Teacher', 'Enters marks for assigned subjects and classes during active examination windows and views the teaching timetable.'],
    ];
    const insertRole = db.prepare(
      'INSERT OR IGNORE INTO roles (code, name, description) VALUES (?, ?, ?)'
    );
    for (const r of roles) insertRole.run(...r);

    // 3. Official TIE & NECTA O-Level & A-Level Subjects (idempotent additions preserved on existing DBs)
    const subjects: Array<[string, string, string, string, number]> = [
      ['HTM', 'Historia ya Tanzania na Maadili', 'O_LEVEL', 'CORE_COMPULSORY', 1],
      ['KIS', 'Kiswahili', 'BOTH', 'CORE_COMPULSORY', 1],
      ['ENG', 'English Language', 'BOTH', 'CORE_COMPULSORY', 1],
      ['BMA', 'Basic Mathematics', 'O_LEVEL', 'CORE_COMPULSORY', 1],
      ['BIO', 'Biology', 'BOTH', 'CORE_COMPULSORY', 1],
      ['GEO', 'Geography', 'BOTH', 'CORE_COMPULSORY', 1],
      ['CIV', 'Civics', 'O_LEVEL', 'ELECTIVE', 0],
      ['HIS', 'History', 'BOTH', 'ELECTIVE', 0],
      ['PHY', 'Physics', 'BOTH', 'ELECTIVE', 0],
      ['CHE', 'Chemistry', 'BOTH', 'ELECTIVE', 0],
      ['BUS', 'Business Studies', 'O_LEVEL', 'ELECTIVE', 0],
      ['BKK', 'Bookkeeping', 'O_LEVEL', 'ELECTIVE', 0],
      ['COM', 'Commerce', 'BOTH', 'ELECTIVE', 0],
      ['CS', 'Computer Science', 'BOTH', 'ELECTIVE', 0],
      ['ICS', 'Information and Computer Studies', 'O_LEVEL', 'ELECTIVE', 0],
      ['LIT', 'Literature in English', 'BOTH', 'ELECTIVE', 0],
      ['AGR', 'Agriculture', 'BOTH', 'ELECTIVE', 0],
      ['FHN', 'Food and Human Nutrition', 'BOTH', 'ELECTIVE', 0],
      ['TGC', 'Textiles and Garment Construction', 'O_LEVEL', 'ELECTIVE', 0],
      ['HEC', 'Home Economics', 'O_LEVEL', 'ELECTIVE', 0],
      ['MUS', 'Music', 'O_LEVEL', 'ELECTIVE', 0],
      ['ENS', 'Engineering Science', 'O_LEVEL', 'ELECTIVE', 0],
      ['EDK', 'Elimu ya Dini ya Kiislamu', 'BOTH', 'ELECTIVE', 0],
      ['BKS', 'Bible Knowledge', 'O_LEVEL', 'ELECTIVE', 0],
      ['FRE', 'French', 'BOTH', 'ELECTIVE', 0],
      ['AMA', 'Advanced Mathematics', 'A_LEVEL', 'PRINCIPAL', 0],
      ['ECO', 'Economics', 'A_LEVEL', 'PRINCIPAL', 0],
      ['ACC', 'Accountancy', 'A_LEVEL', 'PRINCIPAL', 0],
      ['DIV', 'Divinity', 'A_LEVEL', 'PRINCIPAL', 0],
      ['ARA', 'Arabic', 'A_LEVEL', 'PRINCIPAL', 0],
      ['CHN', 'Chinese', 'A_LEVEL', 'PRINCIPAL', 0],
      ['PHE', 'Physical Education', 'BOTH', 'ELECTIVE', 0],
      ['FIN', 'Fine Art', 'BOTH', 'ELECTIVE', 0],
      ['GS', 'General Studies', 'A_LEVEL', 'SUBSIDIARY', 1],
      ['BAM', 'Basic Applied Mathematics', 'A_LEVEL', 'SUBSIDIARY', 0],
    ];
    const insertSub = db.prepare(
      'INSERT OR IGNORE INTO subjects (code, name, level, category, is_compulsory) VALUES (?, ?, ?, ?, ?)'
    );
    for (const s of subjects) insertSub.run(...s);
    db.prepare("UPDATE subjects SET level = 'BOTH' WHERE code IN ('FIN', 'PHE') AND level = 'A_LEVEL'").run();

    // 4. Configurable TIE A-Level Combinations (Editable & Expandable)
    const comboCount = (db.prepare('SELECT COUNT(*) as c FROM combinations').get() as { c: number }).c;
    if (comboCount === 0) {
      const subIdByCode = new Map<string, number>();
      const rows = db.prepare('SELECT id, code FROM subjects').all() as Array<{ id: number; code: string }>;
      for (const r of rows) subIdByCode.set(r.code, r.id);
      const idOf = (code: string) => subIdByCode.get(code)!;
      const gsId = idOf('GS');
      const bamId = idOf('BAM');

      const combinations: Array<[string, string, string, string[], string[]]> = [
        ['PCM', 'Physics, Chemistry, Mathematics', 'Sciences & STEM', ['PHY', 'CHE', 'AMA'], ['GS']],
        ['PCB', 'Physics, Chemistry, Biology', 'Sciences & STEM', ['PHY', 'CHE', 'BIO'], ['GS', 'BAM']],
        ['PGM', 'Physics, Geography, Mathematics', 'Sciences & STEM', ['PHY', 'GEO', 'AMA'], ['GS']],
        ['PMC', 'Physics, Mathematics, Computer Science', 'Sciences & STEM', ['PHY', 'AMA', 'CS'], ['GS']],
        ['CBG', 'Chemistry, Biology, Geography', 'Sciences & STEM', ['CHE', 'BIO', 'GEO'], ['GS', 'BAM']],
        ['CBA', 'Chemistry, Biology, Agriculture', 'Sciences & STEM', ['CHE', 'BIO', 'AGR'], ['GS', 'BAM']],
        ['CBN', 'Chemistry, Biology, Food & Human Nutrition', 'Sciences & STEM', ['CHE', 'BIO', 'FHN'], ['GS', 'BAM']],
        ['EGM', 'Economics, Geography, Mathematics', 'Business Studies', ['ECO', 'GEO', 'AMA'], ['GS']],
        ['ECA', 'Economics, Commerce, Accountancy', 'Business Studies', ['ECO', 'COM', 'ACC'], ['GS', 'BAM']],
        ['ECMs', 'Economics, Computer Science, Mathematics', 'Business Studies', ['ECO', 'CS', 'AMA'], ['GS']],
        ['HGL', 'History, Geography, English Language', 'Social Sciences', ['HIS', 'GEO', 'ENG'], ['GS']],
        ['HGK', 'History, Geography, Kiswahili', 'Social Sciences', ['HIS', 'GEO', 'KIS'], ['GS']],
        ['HKL', 'History, Kiswahili, English Language', 'Social Sciences', ['HIS', 'KIS', 'ENG'], ['GS']],
        ['HGE', 'History, Geography, Economics', 'Social Sciences', ['HIS', 'GEO', 'ECO'], ['GS', 'BAM']],
        ['HGLi', 'History, Geography, Literature in English', 'Social Sciences', ['HIS', 'GEO', 'LIT'], ['GS']],
        ['KLF', 'Kiswahili, English Language, French', 'Languages', ['KIS', 'ENG', 'FRE'], ['GS']],
        ['KLA', 'Kiswahili, English Language, Arabic', 'Languages', ['KIS', 'ENG', 'ARA'], ['GS']],
        ['KLC', 'Kiswahili, English Language, Chinese', 'Languages', ['KIS', 'ENG', 'CHN'], ['GS']],
        ['HDiL', 'History, Divinity, Literature in English', 'Religious Studies', ['HIS', 'DIV', 'LIT'], ['GS']],
        ['HEkG', 'History, Elimu ya Dini ya Kiislamu, Geography', 'Religious Studies', ['HIS', 'EDK', 'GEO'], ['GS']],
        ['BPhG', 'Biology, Physical Education, Geography', 'Sports & Physical Education', ['BIO', 'PHE', 'GEO'], ['GS']],
        ['HFiL', 'History, Fine Art, Literature in English', 'Arts & Humanities', ['HIS', 'FIN', 'LIT'], ['GS']],
      ];

      const insertCombo = db.prepare(
        'INSERT INTO combinations (code, name, cluster, principal_subject_ids_json, subsidiary_subject_ids_json) VALUES (?, ?, ?, ?, ?)'
      );
      for (const [code, name, cluster, principals, subs] of combinations) {
        const pIds = principals.map(idOf).filter(Boolean);
        const sIds = subs.map((c) => (c === 'GS' ? gsId : c === 'BAM' ? bamId : idOf(c))).filter(Boolean);
        insertCombo.run(code, name, cluster, JSON.stringify(pIds), JSON.stringify(sIds));
      }
    }

    // 5. Configurable Grading Profiles
    const profileCount = (db.prepare('SELECT COUNT(*) as c FROM grading_profiles').get() as { c: number }).c;
    if (profileCount === 0) {
      db.prepare(`
        INSERT INTO grading_profiles (name, level, exam_category, rules_json, verified_against_necta, verification_notes)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        'NECTA CSEE / FTNA Standard (O-Level)',
        'O_LEVEL',
        'CSEE',
        JSON.stringify(DEFAULT_O_LEVEL_RULES),
        1,
        'Aligned with NECTA 2016+ CSEE/FTNA 5-grade system (A=1..F=5, Best 7 subjects, Div I 7-17, II 18-21, III 22-25, IV 26-33 with >=1 C or >=2 Ds). Verify TIE 2024-2026 continuous assessment weightings when official NECTA circular updates.'
      );

      db.prepare(`
        INSERT INTO grading_profiles (name, level, exam_category, rules_json, verified_against_necta, verification_notes)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        'NECTA ACSEE Standard (A-Level)',
        'A_LEVEL',
        'ACSEE',
        JSON.stringify(DEFAULT_A_LEVEL_RULES),
        1,
        'Aligned with NECTA ACSEE principal + subsidiary scale (A=1..E=5, S=6, F=7, Div I 3-9, II 10-12, III 13-17, IV 18-19 with >=1 E or >=2 S; General Studies fail caps Division at III). Verify annually against NECTA ACSEE regulations.'
      );

      const internalOLevel = {
        ...DEFAULT_O_LEVEL_RULES,
        minSubjectsForDivision: 7,
      };
      db.prepare(`
        INSERT INTO grading_profiles (name, level, exam_category, rules_json, verified_against_necta, verification_notes)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        'Internal School Assessment (O-Level)',
        'O_LEVEL',
        'INTERNAL',
        JSON.stringify(internalOLevel),
        1,
        'Uses NECTA O-Level grade bands for internal Midterm, Terminal, and Annual examinations. Minimum subjects for division can be adjusted per form.'
      );
    }

    // 6. Default Academic Year & Form-Based Classes (Form I–VI, no stream split)
    const yearCount = (db.prepare('SELECT COUNT(*) as c FROM academic_years').get() as { c: number }).c;
    if (yearCount === 0) {
      db.prepare('INSERT INTO academic_years (name, is_current, status) VALUES (?, ?, ?)').run('2025', 0, 'ARCHIVED');
      const res = db.prepare('INSERT INTO academic_years (name, is_current, status) VALUES (?, ?, ?)').run('2026', 1, 'ACTIVE');
      const currentYearId = Number(res.lastInsertRowid);

      const defaultClasses: Array<[number, string, string, string]> = [
        [1, 'O_LEVEL', 'Form I', ''],
        [2, 'O_LEVEL', 'Form II', ''],
        [3, 'O_LEVEL', 'Form III', ''],
        [4, 'O_LEVEL', 'Form IV', ''],
        [5, 'A_LEVEL', 'Form V', ''],
        [6, 'A_LEVEL', 'Form VI', ''],
      ];
      const insertClass = db.prepare(
        'INSERT INTO classes (form_level, level, name, stream, academic_year_id) VALUES (?, ?, ?, ?, ?)'
      );
      for (const c of defaultClasses) insertClass.run(c[0], c[1], c[2], c[3], currentYearId);
    }

    // 7. Default General Teaching Timetable Settings (Periods, Break & Prayer Days/Times & Form Streams)
    const ttExists = db.prepare('SELECT id FROM timetable_settings WHERE id = 1').get();
    if (!ttExists) {
      const defaultWorkingDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
      const defaultSlots = [
        { key: 'PRAYER_AM', label: 'Prayer', startTime: '07:30', endTime: '07:55', slotType: 'PRAYER', days: ['Monday', 'Friday'] },
        { key: 'P1', label: 'Period 1', startTime: '08:00', endTime: '08:40', slotType: 'LESSON', days: defaultWorkingDays },
        { key: 'P2', label: 'Period 2', startTime: '08:40', endTime: '09:20', slotType: 'LESSON', days: defaultWorkingDays },
        { key: 'P3', label: 'Period 3', startTime: '09:20', endTime: '10:00', slotType: 'LESSON', days: defaultWorkingDays },
        { key: 'BREAK_1', label: 'Break Time', startTime: '10:00', endTime: '10:30', slotType: 'BREAK', days: defaultWorkingDays },
        { key: 'P4', label: 'Period 4', startTime: '10:30', endTime: '11:10', slotType: 'LESSON', days: defaultWorkingDays },
        { key: 'P5', label: 'Period 5', startTime: '11:10', endTime: '11:50', slotType: 'LESSON', days: defaultWorkingDays },
        { key: 'P6', label: 'Period 6', startTime: '11:50', endTime: '12:30', slotType: 'LESSON', days: defaultWorkingDays },
        { key: 'BREAK_LUNCH', label: 'Lunch Time', startTime: '12:30', endTime: '13:15', slotType: 'BREAK', days: defaultWorkingDays },
        { key: 'P7', label: 'Period 7', startTime: '13:15', endTime: '13:55', slotType: 'LESSON', days: defaultWorkingDays },
        { key: 'P8', label: 'Period 8', startTime: '13:55', endTime: '14:35', slotType: 'LESSON', days: defaultWorkingDays },
      ];
      const defaultStreams = { '1': ['A'], '2': ['A'], '3': ['A'], '4': ['A'], '5': ['A'], '6': ['A'] };
      db.prepare('INSERT INTO timetable_settings (id, working_days_json, slots_json, class_streams_json) VALUES (1, ?, ?, ?)').run(
        JSON.stringify(defaultWorkingDays),
        JSON.stringify(defaultSlots),
        JSON.stringify(defaultStreams)
      );
    }

    // 8. Official NECTA & School-Configurable Subject Assessment Formats (Theory + Practical + Other)
    seedAssessmentFormats(db);
  });
  tx();
}

function seedAssessmentFormats(db: Database.Database): void {
  const existingCount = (
    db.prepare('SELECT COUNT(*) AS c FROM subject_assessment_formats').get() as { c: number }
  ).c;
  if (existingCount > 0) return;

  const subjectRows = db
    .prepare('SELECT id, code, name, level FROM subjects')
    .all() as Array<{ id: number; code: string; name: string; level: string }>;
  const subByCode = new Map(subjectRows.map((s) => [s.code, s]));

  const insertFormat = db.prepare(`
    INSERT INTO subject_assessment_formats (
      subject_id, level, exam_category, format_name, source_authority,
      official_doc_ref, official_doc_url, aggregation_mode, total_raw_marks,
      requires_all_required_components, notes, is_default, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const insertComp = db.prepare(`
    INSERT INTO subject_assessment_components (
      format_id, paper_code, component_name, component_type, max_marks,
      weight_percent, duration_minutes, is_required, rubric_summary, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const CSEE_URL = 'https://www.necta.go.tz/publications/Approved%20Exam%20Formats/CSEE_FORMATS_2022.pdf';
  const FTNA_URL = 'https://www.necta.go.tz/publications/Approved%20Exam%20Formats/FTNA_FORMATS_2022.pdf';
  const ACSEE_URL = 'https://www.necta.go.tz/publications/Approved%20Exam%20Formats/ACSEE_FORMATS_2019.pdf';

  interface ComponentSeed {
    paperCode: string;
    componentName: string;
    componentType: 'THEORY' | 'PRACTICAL' | 'OTHER' | 'CA';
    maxMarks: number;
    weightPercent: number | null;
    durationMinutes: number | null;
    isRequired?: boolean;
    rubricSummary: string;
  }

  function addFormat(
    subjectCode: string,
    level: 'O_LEVEL' | 'A_LEVEL',
    examCategory: string,
    formatName: string,
    sourceAuthority: 'OFFICIAL_NECTA' | 'SCHOOL_CONFIGURABLE',
    docRef: string,
    docUrl: string,
    aggregationMode: 'SINGLE_PAPER' | 'RAW_SUM_TO_100' | 'WEIGHTED_COMPONENTS',
    notes: string,
    isDefault: boolean,
    components: ComponentSeed[]
  ) {
    const sub = subByCode.get(subjectCode);
    if (!sub) return;
    const totalRaw = components.reduce((s, c) => s + c.maxMarks, 0);
    const ins = insertFormat.run(
      sub.id,
      level,
      examCategory,
      formatName,
      sourceAuthority,
      docRef,
      docUrl,
      aggregationMode,
      totalRaw,
      1,
      notes,
      isDefault ? 1 : 0
    );
    const formatId = Number(ins.lastInsertRowid);
    components.forEach((c, idx) => {
      insertComp.run(
        formatId,
        c.paperCode,
        c.componentName,
        c.componentType,
        c.maxMarks,
        c.weightPercent,
        c.durationMinutes,
        c.isRequired === false ? 0 : 1,
        c.rubricSummary,
        idx + 1
      );
    });
  }

  // O-Level CSEE Official Practical Sciences, Agriculture & ICS (Paper 1 Theory 100 + Paper 2 Practical 50)
  const cseeScienceSpecs: Array<[string, string, string]> = [
    ['PHY', '031', 'Physics'],
    ['CHE', '032', 'Chemistry'],
    ['BIO', '033', 'Biology'],
    ['AGR', '034', 'Agriculture'],
  ];
  for (const [code, nectaCode, label] of cseeScienceSpecs) {
    const isBio = code === 'BIO';
    const isAgr = code === 'AGR';
    addFormat(
      code,
      'O_LEVEL',
      'CSEE',
      `NECTA CSEE ${nectaCode} ${label} (Theory + Practical)`,
      'OFFICIAL_NECTA',
      'NECTA CSEE Formats (Oct 2022, effective 2023)',
      CSEE_URL,
      'RAW_SUM_TO_100',
      'Official NECTA CSEE papers: 100m Theory + 50m Practical (150m total raw). NECTA internal statistical weighting between papers and 30% PReMS CA is unpublished; raw sum normalized to 100% by default or switchable to school-configured weights.',
      true,
      [
        {
          paperCode: `${nectaCode}/1`,
          componentName: `${label} 1 (Theory)`,
          componentType: 'THEORY',
          maxMarks: 100,
          weightPercent: 66.67,
          durationMinutes: 180,
          rubricSummary: '3 hours; Sec A (16m), Sec B (54m), Sec C (30m).',
        },
        {
          paperCode: `${nectaCode}/2`,
          componentName: `${label} 2 (Practical${isAgr ? '' : ' 2A/2B/2C'})`,
          componentType: 'PRACTICAL',
          maxMarks: 50,
          weightPercent: 33.33,
          durationMinutes: 150,
          rubricSummary: isBio
            ? '2h 30m actual practical; 2 compulsory structured questions @ 25m = 50m; 3h advance lab instructions.'
            : isAgr
              ? '2h 30m actual practical; 2 compulsory questions @ 25m = 50m; 3h advance instructions.'
              : '2h 30m actual practical; Alternatives 2A/2B/2C (2 questions @ 25m = 50m); 3h advance lab instructions.',
        },
      ]
    );

    // Also provide official FTNA 1-paper theory format for Form I-II
    addFormat(
      code,
      'O_LEVEL',
      'FTNA',
      `NECTA FTNA ${nectaCode} ${label} (Form II Theory Paper)`,
      'OFFICIAL_NECTA',
      'NECTA FTNA Formats (Revised Dec 2021, effective 2022)',
      FTNA_URL,
      'SINGLE_PAPER',
      'Form Two National Assessment (FTNA) comprises one (1) 2h 30m theory paper weighing 100 marks (no separate practical paper in FTNA).',
      false,
      [
        {
          paperCode: `${nectaCode}`,
          componentName: `${label} (FTNA Theory)`,
          componentType: 'THEORY',
          maxMarks: 100,
          weightPercent: 100,
          durationMinutes: 150,
          rubricSummary: '2h 30m theory; Sec A (15m), Sec B (70m), Sec C (15m).',
        },
      ]
    );
  }

  // 036 ICS (O-Level)
  addFormat(
    'ICS',
    'O_LEVEL',
    'CSEE',
    'NECTA CSEE 036 Information & Computer Studies (Theory + Practical)',
    'OFFICIAL_NECTA',
    'NECTA CSEE Formats (Oct 2022, effective 2023)',
    CSEE_URL,
    'RAW_SUM_TO_100',
    '036/1 Theory (100m, 3h) + 036/2 Practical (50m, 2h 30m, answer 2 of 3 questions @ 25m; submit softcopy on CD + printed hardcopy).',
    true,
    [
      {
        paperCode: '036/1',
        componentName: 'ICS 1 (Theory)',
        componentType: 'THEORY',
        maxMarks: 100,
        weightPercent: 66.67,
        durationMinutes: 180,
        rubricSummary: '3 hours; Sec A (16m), Sec B (54m), Sec C (30m).',
      },
      {
        paperCode: '036/2',
        componentName: 'ICS 2 (Practical)',
        componentType: 'PRACTICAL',
        maxMarks: 50,
        weightPercent: 33.33,
        durationMinutes: 150,
        rubricSummary: '2h 30m; answer 2 of 3 questions @ 25m = 50m; softcopy CD + hardcopy.',
      },
    ]
  );
  addFormat(
    'ICS',
    'O_LEVEL',
    'FTNA',
    'NECTA FTNA 036 ICS (Form II Theory Paper)',
    'OFFICIAL_NECTA',
    'NECTA FTNA Formats (Revised Dec 2021, effective 2022)',
    FTNA_URL,
    'SINGLE_PAPER',
    'FTNA 036 consists of 1 theory paper (2h 30m, 100 marks).',
    false,
    [
      {
        paperCode: '036',
        componentName: 'ICS (FTNA Theory)',
        componentType: 'THEORY',
        maxMarks: 100,
        weightPercent: 100,
        durationMinutes: 150,
        rubricSummary: '2h 30m theory; 10 questions weighing 100 marks.',
      },
    ]
  );

  // School-configurable O-Level Computer Science
  addFormat(
    'CS',
    'O_LEVEL',
    'CSEE',
    'O-Level Computer Science (Theory + Practical · School Configurable)',
    'SCHOOL_CONFIGURABLE',
    'Modelled on NECTA 036 ICS CSEE Rubric',
    CSEE_URL,
    'RAW_SUM_TO_100',
    'Configurable O-Level Computer Science split matching NECTA 036 rubric (100m Theory + 50m Practical).',
    true,
    [
      {
        paperCode: 'CS/1',
        componentName: 'Computer Science 1 (Theory)',
        componentType: 'THEORY',
        maxMarks: 100,
        weightPercent: 66.67,
        durationMinutes: 180,
        rubricSummary: '3 hours written theory paper.',
      },
      {
        paperCode: 'CS/2',
        componentName: 'Computer Science 2 (Practical)',
        componentType: 'PRACTICAL',
        maxMarks: 50,
        weightPercent: 33.33,
        durationMinutes: 150,
        rubricSummary: '2h 30m hands-on computer laboratory practical.',
      },
    ]
  );

  // 051 Food and Human Nutrition (CSEE)
  addFormat(
    'FHN',
    'O_LEVEL',
    'CSEE',
    'NECTA CSEE 051 Food & Human Nutrition (Theory + Practical)',
    'OFFICIAL_NECTA',
    'NECTA CSEE Formats (Oct 2022, effective 2023)',
    CSEE_URL,
    'RAW_SUM_TO_100',
    '051/1 Theory (100m, 3h) + 051/2 Practical (100m: 1h 30m Planning + 2h 30m Practical Session).',
    true,
    [
      {
        paperCode: '051/1',
        componentName: 'Food & Human Nutrition 1 (Theory)',
        componentType: 'THEORY',
        maxMarks: 100,
        weightPercent: 50,
        durationMinutes: 180,
        rubricSummary: '3 hours; Sec A (16m), Sec B (54m), Sec C (30m).',
      },
      {
        paperCode: '051/2',
        componentName: 'Food & Human Nutrition 2 (Practical)',
        componentType: 'PRACTICAL',
        maxMarks: 100,
        weightPercent: 50,
        durationMinutes: 150,
        rubricSummary: '1.5h planning + 2.5h practical; Choice 10, Order 5, Shopping 5, Skill 35, Quality 30, Cleanliness 5, Impression 5, Serving 5.',
      },
    ]
  );

  // 052 Textiles and Garment Construction (CSEE: Theory + Practical Exam + Coursework)
  addFormat(
    'TGC',
    'O_LEVEL',
    'CSEE',
    'NECTA CSEE 052 Textiles & Garment Construction (Theory + Practical + Coursework)',
    'OFFICIAL_NECTA',
    'NECTA CSEE Formats (Oct 2022, effective 2023)',
    CSEE_URL,
    'RAW_SUM_TO_100',
    '052/1 Theory (100m, 3h) + 052/2 Practical Examination (75m, 3h) + Coursework Garment & Portfolio (25m) = 200 raw marks.',
    true,
    [
      {
        paperCode: '052/1',
        componentName: 'Textiles & Garment 1 (Theory)',
        componentType: 'THEORY',
        maxMarks: 100,
        weightPercent: 50,
        durationMinutes: 180,
        rubricSummary: '3 hours; Sec A (16m), Sec B (54m), Sec C (30m).',
      },
      {
        paperCode: '052/2A',
        componentName: 'Textiles & Garment 2 (Practical Exam)',
        componentType: 'PRACTICAL',
        maxMarks: 75,
        weightPercent: 37.5,
        durationMinutes: 180,
        rubricSummary: '3 hours practical examination; 75 marks.',
      },
      {
        paperCode: '052/2B',
        componentName: 'Form III-IV Coursework (Garment & Portfolio)',
        componentType: 'OTHER',
        maxMarks: 25,
        weightPercent: 12.5,
        durationMinutes: null,
        rubricSummary: 'Assessed garment + 60-page portfolio submitted for 25 marks.',
      },
    ]
  );

  // 016 Fine Art (CSEE) & 017 Music (CSEE)
  addFormat(
    'FIN',
    'O_LEVEL',
    'CSEE',
    'NECTA CSEE 016 Fine Art (Theory + Practical)',
    'OFFICIAL_NECTA',
    'NECTA CSEE Formats (Oct 2022, effective 2023)',
    CSEE_URL,
    'RAW_SUM_TO_100',
    '016/1 Theory (100m, 3h) + 016/2 Practical (100m, 5h: Drawing 50 + Designing/Painting 50).',
    true,
    [
      {
        paperCode: '016/1',
        componentName: 'Fine Art 1 (Theory)',
        componentType: 'THEORY',
        maxMarks: 100,
        weightPercent: 50,
        durationMinutes: 180,
        rubricSummary: '3 hours theory paper; 100 marks.',
      },
      {
        paperCode: '016/2',
        componentName: 'Fine Art 2 (Practical)',
        componentType: 'PRACTICAL',
        maxMarks: 100,
        weightPercent: 50,
        durationMinutes: 300,
        rubricSummary: '5 hours practical paper; Sec A Drawing (50m) + Sec B Design/Painting (50m).',
      },
    ]
  );

  addFormat(
    'MUS',
    'O_LEVEL',
    'CSEE',
    'NECTA CSEE 017 Music (Theory + Practical)',
    'OFFICIAL_NECTA',
    'NECTA CSEE Formats (Oct 2022, effective 2023)',
    CSEE_URL,
    'RAW_SUM_TO_100',
    '017/1 Theory (100m, 3h) + 017/2 Practical (100m, 2h, 10 tasks @ 10m).',
    true,
    [
      {
        paperCode: '017/1',
        componentName: 'Music 1 (Theory)',
        componentType: 'THEORY',
        maxMarks: 100,
        weightPercent: 50,
        durationMinutes: 180,
        rubricSummary: '3 hours theory paper; 100 marks.',
      },
      {
        paperCode: '017/2',
        componentName: 'Music 2 (Practical)',
        componentType: 'PRACTICAL',
        maxMarks: 100,
        weightPercent: 50,
        durationMinutes: 120,
        rubricSummary: '2 hours practical paper; 10 questions @ 10m = 100 marks.',
      },
    ]
  );

  // Theory-only O-Level subjects (1 paper, 100 marks)
  const oTheoryOnly: Array<[string, string]> = [
    ['CIV', '011'], ['HIS', '012'], ['GEO', '013'], ['BKS', '014'], ['EDK', '015'],
    ['PHE', '018'], ['KIS', '021'], ['ENG', '022'], ['FRE', '023'], ['LIT', '024'],
    ['ENS', '035'], ['BMA', '041'], ['HEC', '050'], ['COM', '061'], ['BKK', '062'],
    ['BUS', 'BUS'], ['HTM', 'HTM'],
  ];
  for (const [code, nectaCode] of oTheoryOnly) {
    const sub = subByCode.get(code);
    if (!sub) continue;
    const isOfficial = !['BUS', 'HTM'].includes(code);
    addFormat(
      code,
      'O_LEVEL',
      'CSEE',
      `${sub.name} (Single Theory Paper)`,
      isOfficial ? 'OFFICIAL_NECTA' : 'SCHOOL_CONFIGURABLE',
      isOfficial ? 'NECTA CSEE Formats (Oct 2022) / FTNA (Dec 2021)' : 'TIE 2023-2026 Curriculum Structure',
      CSEE_URL,
      'SINGLE_PAPER',
      'Single written theory paper weighing 100 marks; no practical paper in CSEE/FTNA formats.',
      true,
      [
        {
          paperCode: `${nectaCode}/1`,
          componentName: `${sub.name} (Theory)`,
          componentType: 'THEORY',
          maxMarks: 100,
          weightPercent: 100,
          durationMinutes: 180,
          rubricSummary: 'Written examination paper weighing 100 marks.',
        },
      ]
    );
  }

  // A-Level ACSEE 3-Paper Practical Subjects (131 PHY, 132 CHE, 133 BIO, 134 AGR, 155 FHN)
  const acseeThreePaperSpecs: Array<[string, string, string]> = [
    ['PHY', '131', 'Physics'],
    ['CHE', '132', 'Chemistry'],
    ['BIO', '133', 'Biology'],
    ['AGR', '134', 'Agriculture'],
    ['FHN', '155', 'Food and Human Nutrition'],
  ];
  for (const [code, nectaCode, label] of acseeThreePaperSpecs) {
    const isChem = code === 'CHE';
    addFormat(
      code,
      'A_LEVEL',
      'ACSEE',
      `NECTA ACSEE ${nectaCode} ${label} (Papers 1, 2 & Practical 3)`,
      'OFFICIAL_NECTA',
      'NECTA ACSEE Formats (July 2019, effective 2020)',
      ACSEE_URL,
      'RAW_SUM_TO_100',
      'ACSEE 3-paper format: Paper 1 Theory (100m, 3h) + Paper 2 Theory (100m, 3h) + Paper 3 Actual Practical (50m, 3h 20m; Q1=20, Q2=15, Q3=15; Alternatives 3A/3B/3C). Raw sum (250m) normalized to 100% by default or switchable to school-configured percentages.',
      true,
      [
        {
          paperCode: `${nectaCode}/1`,
          componentName: `${label} 1 (Theory Paper 1)`,
          componentType: 'THEORY',
          maxMarks: 100,
          weightPercent: 40,
          durationMinutes: 180,
          rubricSummary: isChem ? '3 hours; Sec A (70m) + Sec B (30m).' : '3 hours; Sec A (70m) + Sec B (30m).',
        },
        {
          paperCode: `${nectaCode}/2`,
          componentName: `${label} 2 (Theory Paper 2)`,
          componentType: 'THEORY',
          maxMarks: 100,
          weightPercent: 40,
          durationMinutes: 180,
          rubricSummary: isChem ? '3 hours; Sec A (60m) + Sec B (40m).' : '3 hours; answer 5 of 6 questions @ 20m = 100m.',
        },
        {
          paperCode: `${nectaCode}/3`,
          componentName: `${label} 3 (Actual Practical 3A/3B/3C)`,
          componentType: 'PRACTICAL',
          maxMarks: 50,
          weightPercent: 20,
          durationMinutes: 200,
          rubricSummary: '3h 20m actual practical; Q1 (20m), Q2 (15m), Q3 (15m) = 50m; 24-hour advance instructions.',
        },
      ]
    );
  }

  // ACSEE 136 Computer Science (2 papers: Theory 100 + Practical 50)
  addFormat(
    'CS',
    'A_LEVEL',
    'ACSEE',
    'NECTA ACSEE 136 Computer Science (Theory + Practical)',
    'OFFICIAL_NECTA',
    'NECTA ACSEE Formats (July 2019, effective 2020)',
    ACSEE_URL,
    'RAW_SUM_TO_100',
    '136/1 Theory (100m, 3h) + 136/2 Practical (50m, 3h: answer 2 of 3 incl. Q1 C++, CD softcopy + hardcopy).',
    true,
    [
      {
        paperCode: '136/1',
        componentName: 'Computer Science 1 (Theory)',
        componentType: 'THEORY',
        maxMarks: 100,
        weightPercent: 66.67,
        durationMinutes: 180,
        rubricSummary: '3 hours; Sec A (70m) + Sec B (30m).',
      },
      {
        paperCode: '136/2',
        componentName: 'Computer Science 2 (Practical)',
        componentType: 'PRACTICAL',
        maxMarks: 50,
        weightPercent: 33.33,
        durationMinutes: 180,
        rubricSummary: '3 hours; answer 2 of 3 questions (Q1 compulsory C++) @ 25m = 50m.',
      },
    ]
  );

  // ACSEE 2-Paper Theory Subjects (100 + 100)
  const aTwoPaperTheory: Array<[string, string, string?]> = [
    ['HIS', '112'],
    ['GEO', '113', 'Paper 1 covers Practical & Physical Geography (written map/photo/stats), Paper 2 covers Human & World Economic Geography.'],
    ['DIV', '114'], ['EDK', '115'], ['KIS', '121'], ['ENG', '122'],
    ['FRE', '123'], ['LIT', '124'], ['ARA', '125'], ['AMA', '142'],
    ['ECO', '151'], ['COM', '152'], ['ACC', '153'],
    ['FIN', 'FIN'], ['PHE', 'PHE'], ['CHN', 'CHN'],
  ];
  for (const [code, nectaCode, extraNote] of aTwoPaperTheory) {
    const sub = subByCode.get(code);
    if (!sub) continue;
    addFormat(
      code,
      'A_LEVEL',
      'ACSEE',
      `NECTA ACSEE ${nectaCode} ${sub.name} (2 Theory Papers)`,
      ['FIN', 'PHE', 'CHN', 'LIT'].includes(code) ? 'SCHOOL_CONFIGURABLE' : 'OFFICIAL_NECTA',
      'NECTA ACSEE Formats (July 2019, effective 2020)',
      ACSEE_URL,
      'RAW_SUM_TO_100',
      extraNote || '2 theory papers (100 marks each = 200 raw marks); no separate laboratory practical paper.',
      true,
      [
        {
          paperCode: `${nectaCode}/1`,
          componentName: `${sub.name} 1 (Paper 1)`,
          componentType: 'THEORY',
          maxMarks: 100,
          weightPercent: 50,
          durationMinutes: 180,
          rubricSummary: '3 hours written paper; 100 marks.',
        },
        {
          paperCode: `${nectaCode}/2`,
          componentName: `${sub.name} 2 (Paper 2)`,
          componentType: 'THEORY',
          maxMarks: 100,
          weightPercent: 50,
          durationMinutes: 180,
          rubricSummary: '3 hours written paper; 100 marks.',
        },
      ]
    );
  }

  // ACSEE 1-Paper Subsidiaries (111 GS, 141 BAM)
  for (const [code, nectaCode] of [['GS', '111'], ['BAM', '141']] as const) {
    const sub = subByCode.get(code);
    if (!sub) continue;
    addFormat(
      code,
      'A_LEVEL',
      'ACSEE',
      `NECTA ACSEE ${nectaCode} ${sub.name} (Single Paper)`,
      'OFFICIAL_NECTA',
      'NECTA ACSEE Formats (July 2019, effective 2020)',
      ACSEE_URL,
      'SINGLE_PAPER',
      'Single 3-hour written subsidiary examination weighing 100 marks.',
      true,
      [
        {
          paperCode: `${nectaCode}`,
          componentName: `${sub.name} (${nectaCode})`,
          componentType: 'THEORY',
          maxMarks: 100,
          weightPercent: 100,
          durationMinutes: 180,
          rubricSummary: '3 hours written paper; 100 marks.',
        },
      ]
    );
  }
}

export function logAuditEvent(params: {
  userId?: number | null;
  userEmail?: string | null;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  details?: Record<string, unknown>;
  ipAddress?: string | null;
}): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO audit_logs (user_id, user_email, action, entity_type, entity_id, details_json, ip_address)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    params.userId ?? null,
    params.userEmail ?? null,
    params.action,
    params.entityType,
    params.entityId != null ? String(params.entityId) : null,
    params.details ? JSON.stringify(params.details) : null,
    params.ipAddress ?? null
  );
}

export async function createDatabaseBackup(options: {
  backupType: 'MANUAL' | 'AUTOMATED' | 'PRE_RESTORE';
  createdBy?: number | null;
  notes?: string;
}): Promise<{ id: number; filename: string; sizeBytes: number }> {
  const db = getDb();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `mabira_srms_${options.backupType.toLowerCase()}_${stamp}.db`;
  const destPath = path.resolve(BACKUPS_DIR, filename);

  if (!destPath.startsWith(BACKUPS_DIR + path.sep)) {
    throw new Error('Invalid backup destination path.');
  }

  await db.backup(destPath);
  const stat = fs.statSync(destPath);

  const res = db
    .prepare(
      'INSERT INTO backups_metadata (filename, size_bytes, backup_type, created_by, notes) VALUES (?, ?, ?, ?, ?)'
    )
    .run(filename, stat.size, options.backupType, options.createdBy ?? null, options.notes ?? null);

  return {
    id: Number(res.lastInsertRowid),
    filename,
    sizeBytes: stat.size,
  };
}

export function validateSqliteBackupFile(filePath: string): { valid: boolean; error?: string } {
  if (!fs.existsSync(filePath)) return { valid: false, error: 'Backup file does not exist.' };
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    fs.readSync(fd, header, 0, 16, 0);
    if (header.toString('utf8') !== 'SQLite format 3\0') {
      return { valid: false, error: 'Invalid SQLite database file header.' };
    }
  } finally {
    fs.closeSync(fd);
  }

  const tempCheckPath = path.join(path.dirname(filePath), `.validate_${process.pid}_${Date.now()}.db`);
  let testDb: Database.Database | null = null;
  try {
    fs.copyFileSync(filePath, tempCheckPath);
    testDb = new Database(tempCheckPath);
    const integrity = testDb.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') {
      return { valid: false, error: `Backup failed SQLite integrity check: ${String(integrity)}` };
    }
    const tables = (
      testDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>
    ).map((t) => t.name);
    const required = ['users', 'students', 'examinations', 'marks', 'school_settings'];
    for (const reqTable of required) {
      if (!tables.includes(reqTable)) {
        return { valid: false, error: `Backup is missing required table: ${reqTable}` };
      }
    }
    return { valid: true };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : 'Unable to read SQLite backup.' };
  } finally {
    try {
      testDb?.close();
    } catch {
      // ignore close errors
    }
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(tempCheckPath + suffix)) {
        fs.unlinkSync(tempCheckPath + suffix);
      }
    }
  }
}

export async function restoreDatabaseFromFile(sourcePath: string, actorId: number): Promise<void> {
  const check = validateSqliteBackupFile(sourcePath);
  if (!check.valid) {
    throw new Error(check.error || 'Backup validation failed.');
  }

  // Create safety pre-restore snapshot first
  await createDatabaseBackup({
    backupType: 'PRE_RESTORE',
    createdBy: actorId,
    notes: `Safety snapshot before restoring ${path.basename(sourcePath)}`,
  });

  const targetDbPath = getDbPath();
  const stagedPath = `${targetDbPath}.restoring`;
  fs.copyFileSync(sourcePath, stagedPath);

  try {
    if (dbInstance) {
      try {
        dbInstance.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        // ignore checkpoint error if closing
      }
    }
    closeDb();
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(targetDbPath + suffix)) {
        fs.unlinkSync(targetDbPath + suffix);
      }
    }
    fs.renameSync(stagedPath, targetDbPath);
    getDb();
  } catch (err) {
    if (fs.existsSync(stagedPath)) {
      fs.unlinkSync(stagedPath);
    }
    throw err;
  }
}

export function parseFlyingImagesJson(raw: unknown): FlyingImageItem[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is FlyingImageItem =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.url === 'string' &&
          (item.url.startsWith('/uploads/') || item.url.startsWith('/src/assets/'))
      )
      .slice(0, 12)
      .map((item) => ({
        id: item.id,
        url: item.url,
        title: typeof item.title === 'string' ? item.title.slice(0, 80) : '',
        caption: typeof item.caption === 'string' ? item.caption.slice(0, 160) : '',
      }));
  } catch {
    return [];
  }
}

export function hydrateSchoolSettings<T extends Record<string, unknown>>(row: T | undefined): T | undefined {
  if (!row) return row;
  const intervalRaw = Number(row.flying_image_interval_sec);
  const flying_image_interval_sec =
    Number.isFinite(intervalRaw) && intervalRaw >= 2 && intervalRaw <= 120
      ? Math.round(intervalRaw)
      : 5;
  return {
    ...row,
    flying_image_interval_sec,
    flying_images: parseFlyingImagesJson(row.flying_images_json),
  };
}
