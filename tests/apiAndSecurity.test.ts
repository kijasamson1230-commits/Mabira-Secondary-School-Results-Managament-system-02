import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateSecureToken, hashToken } from '../server/security.ts';

const tempDbPath = path.join(os.tmpdir(), `mabira_test_${Date.now()}.db`);

let server: Server;
let baseUrl = '';
let closeDbRef: () => void;
let getDbRef: typeof import('../server/db.ts').getDb;

async function api(
  route: string,
  options: { method?: string; body?: unknown; token?: string } = {}
) {
  const headers: Record<string, string> = {
    'X-Requested-With': 'MabiraSRMS',
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

describe('Mabira SRMS Security, Direct User Provisioning, Multi-Role & Full IT Admin Privileges', () => {
  const tempBackupsDir = path.join(tempDir, 'backups');
  const tempUploadsDir = path.join(tempDir, 'uploads');

  beforeAll(async () => {
    process.env.MABIRA_DB_PATH = tempDbPath;
    process.env.MABIRA_BACKUPS_DIR = tempBackupsDir;
    process.env.MABIRA_UPLOADS_DIR = tempUploadsDir;
    const dbMod = await import('../server/db.ts');
    const srvMod = await import('../server.ts');
    closeDbRef = dbMod.closeDb;
    getDbRef = dbMod.getDb;
    getDbRef();
    const app = srvMod.createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDbRef();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  let itAdminToken = '';
  let headmasterToken = '';
  let dualMasterToken = '';
  let teacherToken = '';

  it('activates first-run IT Administrator immediately without email verification and blocks duplicate bootstrap', async () => {
    // Reject weak password
    const weak = await api('/api/auth/bootstrap-admin', {
      method: 'POST',
      body: {
        fullName: 'Kija Samson',
        email: 'kijasamson1230@gmail.com',
        password: 'password123',
      },
    });
    expect(weak.status).toBe(400);

    // Valid strong bootstrap immediately activates and signs in IT Admin without email verification
    const boot = await api('/api/auth/bootstrap-admin', {
      method: 'POST',
      body: {
        fullName: 'Kija Samson',
        email: 'kijasamson1230@gmail.com',
        phone: '0769387817',
        password: 'MabiraAdmin#2026!',
      },
    });
    expect(boot.status).toBe(201);
    expect(boot.data.bootstrapVerificationToken).toBeUndefined();
    expect(boot.data.token).toBeTruthy();
    const bootUser = boot.data.user as { status: string; is_email_verified: number; roles: string[] };
    expect(bootUser.status).toBe('ACTIVE');
    expect(bootUser.roles).toContain('IT_ADMIN');

    // Second public bootstrap blocked
    const secondBoot = await api('/api/auth/bootstrap-admin', {
      method: 'POST',
      body: {
        fullName: 'Attacker',
        email: 'attacker@example.com',
        password: 'Attacker#Password2026!',
      },
    });
    expect(secondBoot.status).toBe(403);

    // Immediate login works directly with no email verification step
    const login = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'kijasamson1230@gmail.com', password: 'MabiraAdmin#2026!' },
    });
    expect(login.status).toBe(200);
    itAdminToken = login.data.token as string;
    expect(itAdminToken).toBeTruthy();
  });

  it('allows IT Admin to directly register staff with roles & reset passwords without email verification, while enforcing RBAC', async () => {
    // Weak password rejected on IT Admin direct user registration
    const weakUser = await api('/api/users', {
      method: 'POST',
      token: itAdminToken,
      body: {
        fullName: 'Weak Pass',
        email: 'weak@mabirasecondary.ac.tz',
        password: 'short',
        roles: ['TEACHER'],
      },
    });
    expect(weakUser.status).toBe(400);

    // Register Headmaster, Dual Master (Academic + Exam), and Teacher directly as ACTIVE
    const hmReg = await api('/api/users', {
      method: 'POST',
      token: itAdminToken,
      body: {
        fullName: 'Headmaster User',
        email: 'hm@mabirasecondary.ac.tz',
        phone: '0769000001',
        password: 'StaffPass#2026!',
        roles: ['HEADMASTER'],
      },
    });
    expect(hmReg.status).toBe(201);

    const dualReg = await api('/api/users', {
      method: 'POST',
      token: itAdminToken,
      body: {
        fullName: 'Dual Master',
        email: 'dual@mabirasecondary.ac.tz',
        password: 'StaffPass#2026!',
        roles: ['ACADEMIC_MASTER', 'EXAM_MASTER'],
      },
    });
    expect(dualReg.status).toBe(201);

    const teacherReg = await api('/api/users', {
      method: 'POST',
      token: itAdminToken,
      body: {
        fullName: 'Math Teacher',
        email: 'teacher@mabirasecondary.ac.tz',
        password: 'StaffPass#2026!',
        roles: ['TEACHER'],
      },
    });
    expect(teacherReg.status).toBe(201);
    const teacherUserId = teacherReg.data.userId as number;

    // Newly registered staff can log in immediately without email verification
    headmasterToken = (
      await api('/api/auth/login', {
        method: 'POST',
        body: { email: 'hm@mabirasecondary.ac.tz', password: 'StaffPass#2026!' },
      })
    ).data.token as string;
    expect(headmasterToken).toBeTruthy();

    dualMasterToken = (
      await api('/api/auth/login', {
        method: 'POST',
        body: { email: 'dual@mabirasecondary.ac.tz', password: 'StaffPass#2026!' },
      })
    ).data.token as string;
    expect(dualMasterToken).toBeTruthy();

    // IT Admin can reset a staff member's password directly
    const resetRes = await api(`/api/users/${teacherUserId}/password`, {
      method: 'PATCH',
      token: itAdminToken,
      body: { password: 'NewStaffPass#2026!' },
    });
    expect(resetRes.status).toBe(200);

    const oldPwLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { email: 'teacher@mabirasecondary.ac.tz', password: 'StaffPass#2026!' },
    });
    expect(oldPwLogin.status).toBe(401);

    teacherToken = (
      await api('/api/auth/login', {
        method: 'POST',
        body: { email: 'teacher@mabirasecondary.ac.tz', password: 'NewStaffPass#2026!' },
      })
    ).data.token as string;
    expect(teacherToken).toBeTruthy();

    // Headmaster cannot access IT Admin audit logs, backups, or user management
    expect((await api('/api/admin/audit-logs', { token: headmasterToken })).status).toBe(403);
    expect((await api('/api/admin/backups', { token: headmasterToken })).status).toBe(403);
    expect((await api('/api/users', { token: headmasterToken })).status).toBe(403);

    // Dual Master combines Academic Master + Exam Master permissions, not Headmaster or IT Admin
    const meDual = await api('/api/auth/me', { token: dualMasterToken });
    const perms = (meDual.data.user as { permissions: string[] }).permissions;
    expect(perms).toContain('academic.students.manage');
    expect(perms).toContain('exams.create');
    expect(perms).not.toContain('exams.approve_reject');
    expect(perms).not.toContain('system.backups.manage');
  });

  it('enforces teacher marks rules and grants IT Admin full cross-role privileges (Academic, Examiner, Teacher, Headmaster)', async () => {
    const db = getDbRef();
    const acad = await api('/api/academic/overview', { token: dualMasterToken });
    const classes = acad.data.classes as Array<{ id: number; level: string; form_level: number; academic_year_id: number }>;
    const subjects = acad.data.subjects as Array<{ id: number; code: string }>;
    const profiles = acad.data.gradingProfiles as Array<{ id: number; level: string }>;

    const form4Class = classes.find((c) => c.form_level === 4)!;
    const mathSub = subjects.find((s) => s.code === 'BMA')!;
    const engSub = subjects.find((s) => s.code === 'ENG')!;
    const oProfile = profiles.find((p) => p.level === 'O_LEVEL')!;

    // Register a student with parent contact
    const stRes = await api('/api/students', {
      method: 'POST',
      token: dualMasterToken,
      body: {
        admission_number: 'MSS/2026/099',
        full_name: 'Neema Kelvin',
        gender: 'F',
        class_id: form4Class.id,
        academic_year_id: form4Class.academic_year_id,
        subject_ids: [mathSub.id, engSub.id],
        parent_name: 'Kelvin Parent',
        parent_email: 'parent@example.com',
      },
    });
    expect(stRes.status).toBe(201);
    const studentId = stRes.data.id as number;

    // Create examination
    const exRes = await api('/api/examinations', {
      method: 'POST',
      token: dualMasterToken,
      body: {
        name: 'Form IV Terminal 2026',
        exam_type: 'INTERNAL_TERMINAL',
        level: 'O_LEVEL',
        academic_year_id: form4Class.academic_year_id,
        grading_profile_id: oProfile.id,
        subject_ids: [mathSub.id, engSub.id],
      },
    });
    expect(exRes.status).toBe(201);
    const examId = exRes.data.id as number;

    // Assign teacher ONLY to mathSub in form4Class
    const teacherRow = db.prepare("SELECT id FROM users WHERE email = 'teacher@mabirasecondary.ac.tz'").get() as { id: number };
    await api('/api/academic/teacher-assignments', {
      method: 'POST',
      token: dualMasterToken,
      body: {
        teacher_user_id: teacherRow.id,
        class_id: form4Class.id,
        subject_id: mathSub.id,
        academic_year_id: form4Class.academic_year_id,
      },
    });

    // Teacher blocked from unassigned ENG subject
    const unauthMarks = await api(`/api/examinations/${examId}/marks`, {
      method: 'POST',
      token: teacherToken,
      body: {
        classId: form4Class.id,
        subjectId: engSub.id,
        entries: [{ studentId, score: 70, status: 'PRESENT' }],
      },
    });
    expect(unauthMarks.status).toBe(403);

    // IT Admin can act as Teacher/Examiner and enter marks on ANY subject (even unassigned ENG)
    const itMarks = await api(`/api/examinations/${examId}/marks`, {
      method: 'POST',
      token: itAdminToken,
      body: {
        classId: form4Class.id,
        subjectId: engSub.id,
        entries: [{ studentId, score: 76, status: 'PRESENT' }],
      },
    });
    expect(itMarks.status).toBe(200);

    // Teacher allowed on assigned BMA subject
    const authMarks = await api(`/api/examinations/${examId}/marks`, {
      method: 'POST',
      token: teacherToken,
      body: {
        classId: form4Class.id,
        subjectId: mathSub.id,
        entries: [{ studentId, score: 82, status: 'PRESENT' }],
      },
    });
    expect(authMarks.status).toBe(200);

    // Update mark to verify original -> modified audit log
    await api(`/api/examinations/${examId}/marks`, {
      method: 'POST',
      token: teacherToken,
      body: {
        classId: form4Class.id,
        subjectId: mathSub.id,
        reason: 'Re-check paper total',
        entries: [{ studentId, score: 85, status: 'PRESENT' }],
      },
    });

    const audit = await api(`/api/examinations/${examId}/marks-audit`, { token: dualMasterToken });
    const history = audit.data.history as Array<{ previous_score: number | null; new_score: number | null }>;
    expect(history[0].previous_score).toBe(82);
    expect(history[0].new_score).toBe(85);

    // IT Admin can write Teacher + Academic Master + Headmaster report comments at once
    const itComments = await api(`/api/examinations/${examId}/comments/${studentId}`, {
      method: 'PUT',
      token: itAdminToken,
      body: {
        class_teacher_comment: 'Strong effort in class.',
        academic_master_comment: 'Consistent academic standing.',
        headmaster_comment: 'Promoted with commendation.',
        attendance_days: 92,
        total_school_days: 95,
      },
    });
    expect(itComments.status).toBe(200);

    // Parent notification blocked before approval & publication
    const earlyNotify = await api(`/api/examinations/${examId}/notify-parents`, {
      method: 'POST',
      token: dualMasterToken,
      body: { channel: 'EMAIL' },
    });
    expect(earlyNotify.status).toBe(403);

    // Submit -> Headmaster Approve -> Publish
    await api(`/api/examinations/${examId}/status`, {
      method: 'PATCH',
      token: dualMasterToken,
      body: { action: 'SUBMIT_FOR_APPROVAL' },
    });

    // Dual Master cannot approve own exam
    const selfApprove = await api(`/api/examinations/${examId}/status`, {
      method: 'PATCH',
      token: dualMasterToken,
      body: { action: 'APPROVE' },
    });
    expect(selfApprove.status).toBe(403);

    const hmApprove = await api(`/api/examinations/${examId}/status`, {
      method: 'PATCH',
      token: headmasterToken,
      body: { action: 'APPROVE', comment: 'Approved for release' },
    });
    expect(hmApprove.status).toBe(200);

    const hmPublish = await api(`/api/examinations/${examId}/status`, {
      method: 'PATCH',
      token: headmasterToken,
      body: { action: 'PUBLISH' },
    });
    expect(hmPublish.status).toBe(200);

    // IT Admin can also act as Academic Master + Examiner + Headmaster on a second exam end-to-end
    const itStudent = await api('/api/students', {
      method: 'POST',
      token: itAdminToken,
      body: {
        admission_number: 'MSS/2026/100',
        full_name: 'Baraka Juma',
        gender: 'M',
        class_id: form4Class.id,
        academic_year_id: form4Class.academic_year_id,
        subject_ids: [mathSub.id, engSub.id],
      },
    });
    expect(itStudent.status).toBe(201);

    const itExam = await api('/api/examinations', {
      method: 'POST',
      token: itAdminToken,
      body: {
        name: 'IT Admin Full-Privilege Check Exam',
        exam_type: 'INTERNAL_MIDTERM',
        level: 'O_LEVEL',
        academic_year_id: form4Class.academic_year_id,
        grading_profile_id: oProfile.id,
        subject_ids: [mathSub.id, engSub.id],
      },
    });
    expect(itExam.status).toBe(201);
    const itExamId = itExam.data.id as number;

    expect(
      (
        await api(`/api/examinations/${itExamId}/status`, {
          method: 'PATCH',
          token: itAdminToken,
          body: { action: 'APPROVE', comment: 'Approved with IT Admin Headmaster privilege' },
        })
      ).status
    ).toBe(200);

    expect(
      (
        await api(`/api/examinations/${itExamId}/status`, {
          method: 'PATCH',
          token: itAdminToken,
          body: { action: 'PUBLISH' },
        })
      ).status
    ).toBe(200);

    // IT Admin can still override marks after approval/publication if needed
    expect(
      (
        await api(`/api/examinations/${itExamId}/marks`, {
          method: 'POST',
          token: itAdminToken,
          body: {
            classId: form4Class.id,
            subjectId: mathSub.id,
            reason: 'IT Admin post-publication correction',
            entries: [{ studentId: itStudent.data.id, score: 91, status: 'PRESENT' }],
          },
        })
      ).status
    ).toBe(200);

    // Parent notification reaches dispatch stage on published exam
    const notifyPublished = await api(`/api/examinations/${examId}/notify-parents`, {
      method: 'POST',
      token: dualMasterToken,
      body: { channel: 'EMAIL' },
    });
    expect(notifyPublished.status).toBe(200);
    expect(notifyPublished.data.sentCount).toBe(0);
    expect(notifyPublished.data.failedCount).toBe(1);

    // IT Admin can create a verified hot SQLite backup
    const backupRes = await api('/api/admin/backups', {
      method: 'POST',
      token: itAdminToken,
      body: { notes: 'Automated test verification backup' },
    });
    expect(backupRes.status).toBe(201);
    expect(String(backupRes.data.filename)).toContain('mabira_srms_manual_');

    expect(typeof generateSecureToken(8)).toBe('string');
    expect(typeof hashToken('abc')).toBe('string');
  });

  it('enforces strict Teacher & Examiner restrictions, streamless Form reports/certificates, and clash-free timetable generation', async () => {
    const db = getDbRef();

    // 1. Standalone Examination Officer account (EXAM_MASTER only)
    const examReg = await api('/api/users', {
      method: 'POST',
      token: itAdminToken,
      body: {
        fullName: 'Examiner Officer',
        email: 'examiner@mabirasecondary.ac.tz',
        password: 'StaffPass#2026!',
        roles: ['EXAM_MASTER'],
      },
    });
    expect(examReg.status).toBe(201);

    const examinerToken = (
      await api('/api/auth/login', {
        method: 'POST',
        body: { email: 'examiner@mabirasecondary.ac.tz', password: 'StaffPass#2026!' },
      })
    ).data.token as string;
    expect(examinerToken).toBeTruthy();

    const acad = await api('/api/academic/overview', { token: itAdminToken });
    const classes = acad.data.classes as Array<{
      id: number;
      name: string;
      stream: string;
      form_level: number;
      academic_year_id: number;
    }>;
    const subjects = acad.data.subjects as Array<{ id: number; code: string }>;
    const exams = (await api('/api/examinations', { token: itAdminToken })).data.examinations as Array<{
      id: number;
      name: string;
    }>;
    const examId = exams[0].id;
    const form4Class = classes.find((c) => c.form_level === 4)!;
    const form3Class = classes.find((c) => c.form_level === 3)!;
    const mathSub = subjects.find((s) => s.code === 'BMA')!;
    const engSub = subjects.find((s) => s.code === 'ENG')!;

    // All classes are Form-only (no stream separation)
    expect(classes.every((c) => c.stream === '')).toBe(true);
    expect(form4Class.name).toBe('Form IV');

    // 2. Teacher is strictly blocked from Dashboard analytics, Report Cards, Certificates, and Missing Marks
    expect((await api(`/api/examinations/${examId}/results`, { token: teacherToken })).status).toBe(403);
    expect((await api('/api/analytics/historical?level=O_LEVEL', { token: teacherToken })).status).toBe(403);
    expect((await api(`/api/examinations/${examId}/report-cards`, { token: teacherToken })).status).toBe(403);
    expect((await api(`/api/examinations/${examId}/certificates`, { token: teacherToken })).status).toBe(403);
    expect((await api(`/api/examinations/${examId}/missing-marks`, { token: teacherToken })).status).toBe(403);
    // Teacher CAN view the teaching timetable
    expect((await api('/api/timetable', { token: teacherToken })).status).toBe(200);
    // Teacher CANNOT modify timetable settings
    expect(
      (
        await api('/api/timetable/settings', {
          method: 'PUT',
          token: teacherToken,
          body: { working_days: ['Monday'], slots: [] },
        })
      ).status
    ).toBe(403);

    // 3. Examiner is allowed on exam setup, marks sheet, missing marks, and marks audit ONLY
    expect((await api('/api/examinations', { token: examinerToken })).status).toBe(200);
    expect(
      (
        await api(
          `/api/examinations/${examId}/marks-sheet?classId=${form4Class.id}&subjectId=${mathSub.id}`,
          { token: examinerToken }
        )
      ).status
    ).toBe(200);
    expect((await api(`/api/examinations/${examId}/missing-marks`, { token: examinerToken })).status).toBe(200);
    expect((await api(`/api/examinations/${examId}/marks-audit`, { token: examinerToken })).status).toBe(200);

    // Examiner is blocked from analytics, report cards, certificates, student registration, and parent notifications
    expect((await api(`/api/examinations/${examId}/results`, { token: examinerToken })).status).toBe(403);
    expect((await api('/api/analytics/historical?level=O_LEVEL', { token: examinerToken })).status).toBe(403);
    expect((await api(`/api/examinations/${examId}/report-cards`, { token: examinerToken })).status).toBe(403);
    expect((await api(`/api/examinations/${examId}/certificates`, { token: examinerToken })).status).toBe(403);
    expect(
      (
        await api('/api/students', {
          method: 'POST',
          token: examinerToken,
          body: { admission_number: 'X1', full_name: 'Blocked', gender: 'M', class_id: form4Class.id, academic_year_id: form4Class.academic_year_id },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await api(`/api/examinations/${examId}/notify-parents`, {
          method: 'POST',
          token: examinerToken,
          body: { channel: 'EMAIL' },
        })
      ).status
    ).toBe(403);

    const subjByCode = new Map(subjects.map((s) => [s.code, s.id]));
    const sevenSubjectCodes = ['CIV', 'HIS', 'GEO', 'KIS', 'ENG', 'BIO', 'BMA'];
    const sevenSubjectIds = sevenSubjectCodes.map((c) => subjByCode.get(c)!).filter(Boolean);
    expect(sevenSubjectIds.length).toBe(7);

    // 4. Form-unified Report Cards & Best Male / Best Female Certificates (full 7-subject O-Level exam)
    const certGirlRes = await api('/api/students', {
      method: 'POST',
      token: itAdminToken,
      body: {
        admission_number: 'MSS/2026/201',
        full_name: 'Amina Hassan',
        gender: 'F',
        class_id: form4Class.id,
        academic_year_id: form4Class.academic_year_id,
        subject_ids: sevenSubjectIds,
      },
    });
    expect(certGirlRes.status).toBe(201);
    const certGirlId = certGirlRes.data.id as number;

    const certBoyRes = await api('/api/students', {
      method: 'POST',
      token: itAdminToken,
      body: {
        admission_number: 'MSS/2026/202',
        full_name: 'Juma Ally',
        gender: 'M',
        class_id: form4Class.id,
        academic_year_id: form4Class.academic_year_id,
        subject_ids: sevenSubjectIds,
      },
    });
    expect(certBoyRes.status).toBe(201);
    const certBoyId = certBoyRes.data.id as number;

    const profiles = acad.data.gradingProfiles as Array<{ id: number; level: string }>;
    const oProfile = profiles.find((p) => p.level === 'O_LEVEL')!;

    const certExamRes = await api('/api/examinations', {
      method: 'POST',
      token: itAdminToken,
      body: {
        name: 'Form IV Annual Merit Exam 2026',
        exam_type: 'INTERNAL_ANNUAL',
        level: 'O_LEVEL',
        academic_year_id: form4Class.academic_year_id,
        grading_profile_id: oProfile.id,
        subject_ids: sevenSubjectIds,
      },
    });
    expect(certExamRes.status).toBe(201);
    const certExamId = certExamRes.data.id as number;

    for (const sid of sevenSubjectIds) {
      await api(`/api/examinations/${certExamId}/marks`, {
        method: 'POST',
        token: itAdminToken,
        body: {
          classId: form4Class.id,
          subjectId: sid,
          entries: [
            { studentId: certGirlId, score: 86, status: 'PRESENT' },
            { studentId: certBoyId, score: 91, status: 'PRESENT' },
          ],
        },
      });
    }

    const cardsRes = await api(`/api/examinations/${certExamId}/report-cards?formLevel=4`, { token: itAdminToken });
    expect(cardsRes.status).toBe(200);
    const cards = cardsRes.data.cards as Array<{ fullName: string; stream: string }>;
    expect(cards.length).toBeGreaterThanOrEqual(2);
    expect(cards.every((c) => c.stream === '')).toBe(true);

    const certsRes = await api(`/api/examinations/${certExamId}/certificates?formLevel=4`, { token: itAdminToken });
    expect(certsRes.status).toBe(200);
    const certs = certsRes.data.certificates as Array<{ fullName: string; gender: string; awardTitle: string; division: string }>;
    expect(certs.length).toBe(2);
    expect(certs.find((c) => c.gender === 'M')?.fullName).toBe('Juma Ally');
    expect(certs.find((c) => c.gender === 'F')?.fullName).toBe('Amina Hassan');
    expect(certs.find((c) => c.gender === 'M')?.division).toBe('I');
    expect(certs.find((c) => c.gender === 'F')?.division).toBe('I');
    expect(certs.some((c) => c.awardTitle === 'BEST MALE STUDENT — FORM IV')).toBe(true);
    expect(certs.some((c) => c.awardTitle === 'BEST FEMALE STUDENT — FORM IV')).toBe(true);

    // 5. General Teaching Timetable Settings (Break & Prayer days/times), Allocations & Clash-Free Generation
    const ttSave = await api('/api/timetable/settings', {
      method: 'PUT',
      token: itAdminToken,
      body: {
        working_days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
        slots: [
          { key: 'PRAYER_AM', label: 'MORNING PRAYER', startTime: '07:30', endTime: '07:55', slotType: 'PRAYER', days: ['Monday', 'Friday'] },
          { key: 'P1', label: 'Period 1', startTime: '08:00', endTime: '08:40', slotType: 'LESSON', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
          { key: 'P2', label: 'Period 2', startTime: '08:40', endTime: '09:20', slotType: 'LESSON', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
          { key: 'BREAK_1', label: 'TEA BREAK', startTime: '09:20', endTime: '09:50', slotType: 'BREAK', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
          { key: 'P3', label: 'Period 3', startTime: '09:50', endTime: '10:30', slotType: 'LESSON', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
        ],
      },
    });
    expect(ttSave.status).toBe(200);

    // Register same teacher (K.S.) for BMA in BOTH Form III and Form IV (4 periods/wk each) to prove clash avoidance
    const alloc4 = await api('/api/timetable/allocations', {
      method: 'POST',
      token: itAdminToken,
      body: {
        academic_year_id: form4Class.academic_year_id,
        class_id: form4Class.id,
        subject_id: mathSub.id,
        teacher_name: 'Kija Samson',
        teacher_initials: 'K.S.',
        periods_per_week: 4,
      },
    });
    expect(alloc4.status).toBe(201);

    const alloc3 = await api('/api/timetable/allocations', {
      method: 'POST',
      token: itAdminToken,
      body: {
        academic_year_id: form3Class.academic_year_id,
        class_id: form3Class.id,
        subject_id: mathSub.id,
        teacher_name: 'Kija Samson',
        teacher_initials: 'K.S.',
        periods_per_week: 4,
      },
    });
    expect(alloc3.status).toBe(201);

    const genRes = await api('/api/timetable/generate', {
      method: 'POST',
      token: itAdminToken,
      body: { academic_year_id: form4Class.academic_year_id },
    });
    expect(genRes.status).toBe(200);
    expect((genRes.data.warnings as string[]).length).toBe(0);

    const ttView = await api(`/api/timetable?academicYearId=${form4Class.academic_year_id}`, {
      token: teacherToken,
    });
    expect(ttView.status).toBe(200);
    const entries = ttView.data.entries as Array<{
      class_id: number;
      day_of_week: string;
      slot_key: string;
      entry_type: string;
      teacher_initials: string | null;
    }>;

    // Verify PRAYER appears ONLY on Monday and Friday for Form IV
    const f4Prayers = entries.filter(
      (e) => e.class_id === form4Class.id && e.slot_key === 'PRAYER_AM' && e.entry_type === 'PRAYER'
    );
    expect(f4Prayers.map((p) => p.day_of_week).sort()).toEqual(['Friday', 'Monday']);

    // Verify BREAK appears on all 5 working days
    const f4Breaks = entries.filter(
      (e) => e.class_id === form4Class.id && e.slot_key === 'BREAK_1' && e.entry_type === 'BREAK'
    );
    expect(f4Breaks.length).toBe(5);

    // Verify zero teacher clashes for K.S. across all (day, slot_key)
    const ksLessons = entries.filter((e) => e.entry_type === 'LESSON' && e.teacher_initials === 'K.S.');
    expect(ksLessons.length).toBe(8);
    const slotSignatures = new Set(ksLessons.map((e) => `${e.day_of_week}|${e.slot_key}`));
    expect(slotSignatures.size).toBe(8);

    // 6. Multi-Stream Timetable (3+ streams) & Max-2 Combined Streams Once (e.g. Form I A & B by S.N.)
    const form1Class = classes.find((c) => c.form_level === 1)!;
    const ttSaveStreams = await api('/api/timetable/settings', {
      method: 'PUT',
      token: itAdminToken,
      body: {
        working_days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
        class_streams: { '1': ['A', 'B', 'C'], '3': ['A'], '4': ['A'] },
        slots: [
          { key: 'PRAYER_AM', label: 'Prayer', startTime: '07:30', endTime: '07:55', slotType: 'PRAYER', days: ['Monday', 'Friday'] },
          { key: 'P1', label: 'Period 1', startTime: '08:00', endTime: '08:40', slotType: 'LESSON', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
          { key: 'P2', label: 'Period 2', startTime: '08:40', endTime: '09:20', slotType: 'LESSON', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
          { key: 'BREAK_1', label: 'Break Time', startTime: '09:20', endTime: '09:50', slotType: 'BREAK', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
          { key: 'P3', label: 'Period 3', startTime: '09:50', endTime: '10:30', slotType: 'LESSON', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
          { key: 'LUNCH_1', label: 'Lunch Time', startTime: '12:30', endTime: '13:15', slotType: 'BREAK', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
        ],
      },
    });
    expect(ttSaveStreams.status).toBe(200);

    // Attempting to combine 3 streams at once must be rejected with HTTP 400
    const badCombine = await api('/api/timetable/allocations', {
      method: 'POST',
      token: itAdminToken,
      body: {
        academic_year_id: form1Class.academic_year_id,
        class_id: form1Class.id,
        subject_id: mathSub.id,
        teacher_name: 'Samwel N.',
        teacher_initials: 'S.N.',
        periods_per_week: 3,
        target_streams: ['A', 'B', 'C'],
        combine_streams: ['A', 'B', 'C'],
      },
    });
    expect(badCombine.status).toBe(400);

    // Valid: Teacher S.N. teaches BMA in Form I streams A, B, C with A & B combined together (max 2 once)
    const allocF1Combine = await api('/api/timetable/allocations', {
      method: 'POST',
      token: itAdminToken,
      body: {
        academic_year_id: form1Class.academic_year_id,
        class_id: form1Class.id,
        subject_id: mathSub.id,
        teacher_name: 'Samwel N.',
        teacher_initials: 'S.N.',
        periods_per_week: 3,
        target_streams: ['A', 'B', 'C'],
        combine_streams: ['A', 'B'],
      },
    });
    expect(allocF1Combine.status).toBe(201);

    const genStreamsRes = await api('/api/timetable/generate', {
      method: 'POST',
      token: itAdminToken,
      body: { academic_year_id: form1Class.academic_year_id },
    });
    expect(genStreamsRes.status).toBe(200);
    expect((genStreamsRes.data.warnings as string[]).length).toBe(0);

    const ttView2 = await api(`/api/timetable?academicYearId=${form1Class.academic_year_id}`, {
      token: itAdminToken,
    });
    expect(ttView2.status).toBe(200);
    const entries2 = ttView2.data.entries as Array<{
      class_id: number;
      stream_code: string;
      day_of_week: string;
      slot_key: string;
      entry_type: string;
      teacher_initials: string | null;
    }>;

    const snF1Lessons = entries2.filter(
      (e) => e.class_id === form1Class.id && e.entry_type === 'LESSON' && e.teacher_initials === 'S.N.'
    );
    const snA = snF1Lessons.filter((e) => e.stream_code === 'A').map((e) => `${e.day_of_week}|${e.slot_key}`).sort();
    const snB = snF1Lessons.filter((e) => e.stream_code === 'B').map((e) => `${e.day_of_week}|${e.slot_key}`).sort();
    const snC = snF1Lessons.filter((e) => e.stream_code === 'C').map((e) => `${e.day_of_week}|${e.slot_key}`).sort();

    // A & B must be in exact same 3 slots, while C must have zero overlap with A & B
    expect(snA.length).toBe(3);
    expect(snA).toEqual(snB);
    expect(snC.length).toBe(3);
    expect(snC.some((slot) => snA.includes(slot))).toBe(false);

    // Manual slot edit clash check: placing S.N. in Form IV during Form I A&B's first slot must fail with 409
    const [clashDay, clashSlot] = snA[0].split('|');
    const manualClash = await api('/api/timetable/entry', {
      method: 'PUT',
      token: itAdminToken,
      body: {
        academic_year_id: form1Class.academic_year_id,
        class_id: form4Class.id,
        stream_code: 'A',
        day_of_week: clashDay,
        slot_key: clashSlot,
        entry_type: 'LESSON',
        subject_id: mathSub.id,
        teacher_name: 'Samwel N.',
        teacher_initials: 'S.N.',
      },
    });
    expect(manualClash.status).toBe(409);

    // Manual 3rd stream combine check: placing S.N. in Form I Stream C at the exact same slot as A & B must fail with 409
    const manualThirdStream = await api('/api/timetable/entry', {
      method: 'PUT',
      token: itAdminToken,
      body: {
        academic_year_id: form1Class.academic_year_id,
        class_id: form1Class.id,
        stream_code: 'C',
        day_of_week: clashDay,
        slot_key: clashSlot,
        entry_type: 'LESSON',
        subject_id: mathSub.id,
        teacher_name: 'Samwel N.',
        teacher_initials: 'S.N.',
      },
    });
    expect(manualThirdStream.status).toBe(409);

    // 7. Max teaching frequency of one subject <= 2 periods per day in timetable arrangement
    const overWeeklyAlloc = await api('/api/timetable/allocations', {
      method: 'POST',
      token: itAdminToken,
      body: {
        academic_year_id: form4Class.academic_year_id,
        class_id: form4Class.id,
        subject_id: engSub.id,
        teacher_name: 'Neema M.',
        teacher_initials: 'N.M.',
        periods_per_week: 11, // > 2 * 5 working days
      },
    });
    expect(overWeeklyAlloc.status).toBe(400);

    // 8 periods/week across 5 days must place at most 2 periods on any single day
    const eightPeriodAlloc = await api('/api/timetable/allocations', {
      method: 'POST',
      token: itAdminToken,
      body: {
        academic_year_id: form4Class.academic_year_id,
        class_id: form4Class.id,
        subject_id: engSub.id,
        teacher_name: 'Neema M.',
        teacher_initials: 'N.M.',
        periods_per_week: 8,
      },
    });
    expect(eightPeriodAlloc.status).toBe(201);

    const genMaxTwoRes = await api('/api/timetable/generate', {
      method: 'POST',
      token: itAdminToken,
      body: { academic_year_id: form4Class.academic_year_id },
    });
    expect(genMaxTwoRes.status).toBe(200);

    const ttView3 = await api(`/api/timetable?academicYearId=${form4Class.academic_year_id}`, {
      token: itAdminToken,
    });
    const entries3 = ttView3.data.entries as Array<{
      class_id: number;
      stream_code: string;
      day_of_week: string;
      slot_key: string;
      entry_type: string;
      subject_id: number | null;
    }>;

    const engF4CountsByDay = new Map<string, number>();
    for (const e of entries3) {
      if (e.class_id === form4Class.id && e.stream_code === 'A' && e.entry_type === 'LESSON' && e.subject_id === engSub.id) {
        engF4CountsByDay.set(e.day_of_week, (engF4CountsByDay.get(e.day_of_week) ?? 0) + 1);
      }
    }
    const maxEngPerDay = Math.max(...Array.from(engF4CountsByDay.values()));
    expect(maxEngPerDay).toBeLessThanOrEqual(2);

    // Find a day that already has 2 ENG periods in Form IV Stream A, and assert placing a 3rd period manually returns 409
    const twoPeriodDay = Array.from(engF4CountsByDay.entries()).find(([, count]) => count === 2)?.[0];
    expect(twoPeriodDay).toBeTruthy();
    const nonEngSlotOnThatDay = ['P1', 'P2', 'P3'].find(
      (k) =>
        !entries3.some(
          (e) =>
            e.class_id === form4Class.id &&
            e.stream_code === 'A' &&
            e.day_of_week === twoPeriodDay &&
            e.slot_key === k &&
            e.subject_id === engSub.id
        )
    )!;
    const thirdSameDaySubject = await api('/api/timetable/entry', {
      method: 'PUT',
      token: itAdminToken,
      body: {
        academic_year_id: form4Class.academic_year_id,
        class_id: form4Class.id,
        stream_code: 'A',
        day_of_week: twoPeriodDay,
        slot_key: nonEngSlotOnThatDay,
        entry_type: 'LESSON',
        subject_id: engSub.id,
        teacher_name: 'Neema M.',
        teacher_initials: 'N.M.',
      },
    });
    expect(thirdSameDaySubject.status).toBe(409);
  });

  it('supports NECTA CSEE/ACSEE Theory & Practical formats, component marks, Excel/CSV import, missing practical Incomplete status, weighted overrides, Top 10 rankings, and 6 Practical Reports with strict RBAC', async () => {
    const db = getDbRef();
    const ExcelJS = (await import('exceljs')).default;

    // 1. Verify seeded official NECTA Assessment Formats
    const formatsRes = await api('/api/assessment-formats', { token: itAdminToken });
    expect(formatsRes.status).toBe(200);
    const formats = formatsRes.data.formats as Array<{
      id: number;
      subjectCode: string;
      level: string;
      examCategory: string;
      aggregationMode: string;
      components: Array<{ id: number; paperCode: string; componentName: string; componentType: string; maxMarks: number }>;
    }>;

    const cseePhyFormat = formats.find(
      (f) => f.subjectCode === 'PHY' && f.level === 'O_LEVEL' && f.examCategory === 'CSEE'
    );
    expect(cseePhyFormat).toBeTruthy();
    expect(cseePhyFormat!.components.map((c) => `${c.paperCode}:${c.componentType}:${c.maxMarks}`)).toEqual([
      '031/1:THEORY:100',
      '031/2:PRACTICAL:50',
    ]);

    const acseeCheFormat = formats.find(
      (f) => f.subjectCode === 'CHE' && f.level === 'A_LEVEL' && f.examCategory === 'ACSEE'
    );
    expect(acseeCheFormat).toBeTruthy();
    expect(acseeCheFormat!.components.map((c) => `${c.paperCode}:${c.maxMarks}`)).toEqual([
      '132/1:100',
      '132/2:100',
      '132/3:50',
    ]);

    const cseeMathFormat = formats.find(
      (f) => f.subjectCode === 'BMA' && f.level === 'O_LEVEL' && f.examCategory === 'CSEE'
    );
    expect(cseeMathFormat).toBeTruthy();
    expect(cseeMathFormat!.components.map((c) => `${c.paperCode}:${c.maxMarks}`)).toEqual(['041/1:100']);

    // 2. Prepare Form IV CSEE fixture with 7 core + science subjects and boys/girls
    const form4Class = db.prepare("SELECT id, academic_year_id FROM classes WHERE form_level = 4 LIMIT 1").get() as {
      id: number;
      academic_year_id: number;
    };
    const oProfile = db.prepare("SELECT id FROM grading_profiles WHERE level = 'O_LEVEL' LIMIT 1").get() as {
      id: number;
    };
    const subRows = db
      .prepare("SELECT id, code FROM subjects WHERE code IN ('PHY', 'CHE', 'BIO', 'BMA', 'CIV', 'KIS', 'ENG')")
      .all() as Array<{ id: number; code: string }>;
    const subByCode = new Map(subRows.map((s) => [s.code, s.id]));
    const phyId = subByCode.get('PHY')!;
    const cheId = subByCode.get('CHE')!;
    const allSevenIds = ['PHY', 'CHE', 'BIO', 'BMA', 'CIV', 'KIS', 'ENG'].map((c) => subByCode.get(c)!);

    const createStudent = async (adm: string, name: string, gender: 'M' | 'F') => {
      const r = await api('/api/students', {
        method: 'POST',
        token: itAdminToken,
        body: {
          admission_number: adm,
          full_name: name,
          gender,
          class_id: form4Class.id,
          academic_year_id: form4Class.academic_year_id,
          subject_ids: allSevenIds,
        },
      });
      expect(r.status).toBe(201);
      return r.data.id as number;
    };

    const boyAId = await createStudent('MSS/PRAC/001', 'Amani Jackson', 'M');
    const girlBId = await createStudent('MSS/PRAC/002', 'Bahati Emmanuel', 'F');
    const boyCId = await createStudent('MSS/PRAC/003', 'Charles Peter', 'M');

    const cseeExamRes = await api('/api/examinations', {
      method: 'POST',
      token: dualMasterToken,
      body: {
        name: 'CSEE Mock Practical Verification 2026',
        exam_type: 'NECTA_CSEE',
        level: 'O_LEVEL',
        academic_year_id: form4Class.academic_year_id,
        grading_profile_id: oProfile.id,
        subject_ids: allSevenIds,
      },
    });
    expect(cseeExamRes.status).toBe(201);
    const cseeExamId = cseeExamRes.data.id as number;

    // Assign teacherToken ONLY to Physics in Form IV
    const teacherRow = db.prepare("SELECT id FROM users WHERE email = 'teacher@mabirasecondary.ac.tz'").get() as { id: number };
    const assignRes = await api('/api/academic/teacher-assignments', {
      method: 'POST',
      token: dualMasterToken,
      body: {
        teacher_user_id: teacherRow.id,
        class_id: form4Class.id,
        subject_id: phyId,
        academic_year_id: form4Class.academic_year_id,
      },
    });
    expect([201, 409]).toContain(assignRes.status);

    const phyTheoryComp = cseePhyFormat!.components.find((c) => c.paperCode === '031/1')!;
    const phyPracComp = cseePhyFormat!.components.find((c) => c.paperCode === '031/2')!;

    // 3. Reject marks exceeding component maximum (55 > 50 on 031/2; 101 > 100 on 031/1)
    const overPracRes = await api(`/api/examinations/${cseeExamId}/marks`, {
      method: 'POST',
      token: teacherToken,
      body: {
        classId: form4Class.id,
        subjectId: phyId,
        componentId: phyPracComp.id,
        entries: [{ studentId: boyAId, rawScore: 55, status: 'PRESENT' }],
      },
    });
    expect(overPracRes.status).toBe(400);

    const overTheoryRes = await api(`/api/examinations/${cseeExamId}/marks`, {
      method: 'POST',
      token: teacherToken,
      body: {
        classId: form4Class.id,
        subjectId: phyId,
        componentId: phyTheoryComp.id,
        entries: [{ studentId: boyAId, rawScore: 101, status: 'PRESENT' }],
      },
    });
    expect(overTheoryRes.status).toBe(400);

    // 4. Enter Theory + Practical for boyA (80/100 + 40/50 => 120/150 => 80% Grade A)
    //    and enter ONLY Theory for girlB (80/100; leave Practical unentered => must stay INCOMPLETE!)
    const savePhyTheory = await api(`/api/examinations/${cseeExamId}/marks`, {
      method: 'POST',
      token: teacherToken,
      body: {
        classId: form4Class.id,
        subjectId: phyId,
        componentId: phyTheoryComp.id,
        reason: 'Paper 1 Physics marking',
        entries: [
          { studentId: boyAId, rawScore: 80, status: 'PRESENT' },
          { studentId: girlBId, rawScore: 80, status: 'PRESENT' },
          { studentId: boyCId, rawScore: 70, status: 'PRESENT' },
        ],
      },
    });
    expect(savePhyTheory.status).toBe(200);

    const savePhyPrac = await api(`/api/examinations/${cseeExamId}/marks`, {
      method: 'POST',
      token: teacherToken,
      body: {
        classId: form4Class.id,
        subjectId: phyId,
        componentId: phyPracComp.id,
        reason: 'Paper 2 Physics Practical marking',
        entries: [
          { studentId: boyAId, rawScore: 40, status: 'PRESENT' },
          { studentId: boyCId, rawScore: 25, status: 'PRESENT' },
        ],
      },
    });
    expect(savePhyPrac.status).toBe(200);

    // Enter remaining 6 subjects for all 3 students so girlB's INC comes strictly from missing PHY Practical
    for (const code of ['CHE', 'BIO', 'BMA', 'CIV', 'KIS', 'ENG']) {
      const sid = subByCode.get(code)!;
      const fmt = formats.find((f) => f.subjectCode === code && f.level === 'O_LEVEL' && f.examCategory === 'CSEE');
      expect(fmt).toBeTruthy();
      const matrixEntries = [
        { studentId: boyAId, score: 78 },
        { studentId: girlBId, score: 82 },
        { studentId: boyCId, score: 65 },
      ].map((st) => ({
        studentId: st.studentId,
        components: fmt!.components.map((c) => ({
          componentId: c.id,
          rawScore: Math.round((st.score / 100) * c.maxMarks * 10) / 10,
          status: 'PRESENT',
        })),
      }));
      const saveSub = await api(`/api/examinations/${cseeExamId}/marks`, {
        method: 'POST',
        token: itAdminToken,
        body: {
          classId: form4Class.id,
          subjectId: sid,
          entries: matrixEntries,
        },
      });
      expect(saveSub.status).toBe(200);
    }

    // Verify marks-sheet computed values
    const sheetRes = await api(
      `/api/examinations/${cseeExamId}/marks-sheet?classId=${form4Class.id}&subjectId=${phyId}`,
      { token: teacherToken }
    );
    expect(sheetRes.status).toBe(200);
    const sheetStudents = sheetRes.data.students as Array<{
      student_id: number;
      score: number | null;
      status: string;
    }>;
    const boyASheet = sheetStudents.find((s) => s.student_id === boyAId)!;
    const girlBSheet = sheetStudents.find((s) => s.student_id === girlBId)!;
    expect(boyASheet.score).toBe(80);
    expect(boyASheet.status).toBe('PRESENT');
    expect(girlBSheet.score).toBeNull();
    expect(girlBSheet.status).toBe('INCOMPLETE');

    // Verify Missing Marks reports girlB's missing 031/2 Practical component
    const missingRes = await api(`/api/examinations/${cseeExamId}/missing-marks`, { token: dualMasterToken });
    expect(missingRes.status).toBe(200);
    expect(Number(missingRes.data.missingPracticalCount)).toBeGreaterThanOrEqual(1);
    const missingRows = missingRes.data.missingRows as Array<{
      studentId: number;
      componentCode: string | null;
      componentType: string | null;
    }>;
    expect(
      missingRows.some((m) => m.studentId === girlBId && m.componentCode === '031/2' && m.componentType === 'PRACTICAL')
    ).toBe(true);

    // 5. Excel (.xlsx) Template Download & CSV / Excel Import (dryRun + commit + RBAC)
    const tplRes = await fetch(
      `${baseUrl}/api/examinations/${cseeExamId}/marks/template?classId=${form4Class.id}&subjectId=${phyId}&format=xlsx`,
      { headers: { Authorization: `Bearer ${teacherToken}`, 'X-Requested-With': 'MabiraSRMS' } }
    );
    expect(tplRes.status).toBe(200);
    const tplBuf = Buffer.from(await tplRes.arrayBuffer());
    expect(tplBuf.byteLength).toBeGreaterThan(500);

    // Teacher blocked from importing into unassigned Chemistry (403)
    const csvUnauth = 'Admission No,032/1 Theory,032/2 Practical\nMSS/PRAC/002,80,40\n';
    const fdUnauth = new FormData();
    fdUnauth.append('classId', String(form4Class.id));
    fdUnauth.append('subjectId', String(cheId));
    fdUnauth.append('file', new Blob([csvUnauth], { type: 'text/csv' }), 'che.csv');
    const unauthImport = await fetch(`${baseUrl}/api/examinations/${cseeExamId}/marks/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherToken}`, 'X-Requested-With': 'MabiraSRMS' },
      body: fdUnauth,
    });
    expect(unauthImport.status).toBe(403);

    // Build an .xlsx upload for Physics updating girlB's missing practical (45/50) -> 80/100 + 45/50 = 125/150 = 83.33%
    const importWb = new ExcelJS.Workbook();
    const importWs = importWb.addWorksheet('Marks');
    importWs.addRow(['Admission No', 'Student Name', '031/1 Physics 1 (Theory)', '031/2 Physics 2 (Practical)']);
    importWs.addRow(['MSS/PRAC/002', 'Bahati Emmanuel', 80, 45]);
    const xlsxBuf = Buffer.from(await importWb.xlsx.writeBuffer());

    // Dry-run preview first
    const fdDry = new FormData();
    fdDry.append('classId', String(form4Class.id));
    fdDry.append('subjectId', String(phyId));
    fdDry.append('dryRun', 'true');
    fdDry.append(
      'file',
      new Blob([xlsxBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      'phy.xlsx'
    );
    const dryRes = await fetch(`${baseUrl}/api/examinations/${cseeExamId}/marks/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherToken}`, 'X-Requested-With': 'MabiraSRMS' },
      body: fdDry,
    });
    expect(dryRes.status).toBe(200);
    const dryJson = (await dryRes.json()) as { ok: boolean; dryRun: boolean; matchedUpdates: number };
    expect(dryJson.ok).toBe(true);
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.matchedUpdates).toBe(2);

    // Commit .xlsx import
    const fdCommit = new FormData();
    fdCommit.append('classId', String(form4Class.id));
    fdCommit.append('subjectId', String(phyId));
    fdCommit.append(
      'file',
      new Blob([xlsxBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      'phy.xlsx'
    );
    const commitRes = await fetch(`${baseUrl}/api/examinations/${cseeExamId}/marks/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${teacherToken}`, 'X-Requested-With': 'MabiraSRMS' },
      body: fdCommit,
    });
    expect(commitRes.status).toBe(200);

    // Verify Results & Top 10 Rankings (Overall / Boys / Girls)
    const res1 = await api(`/api/examinations/${cseeExamId}/results`, { token: dualMasterToken });
    expect(res1.status).toBe(200);
    const evalResults = res1.data.results as Array<{
      studentId: number;
      division: string;
      subjects: Array<{
        subjectCode: string;
        score: number | null;
        theoryScore: number | null;
        practicalScore: number | null;
        grade: string;
      }>;
    }>;
    const girlBResult = evalResults.find((r) => r.studentId === girlBId)!;
    const girlBPhy = girlBResult.subjects.find((s) => s.subjectCode === 'PHY')!;
    expect(girlBPhy.theoryScore).toBe(80);
    expect(girlBPhy.practicalScore).toBe(90); // 45/50 = 90%
    expect(girlBPhy.score).toBe(83.33); // (80 + 45) / 150 = 83.33%
    expect(girlBPhy.grade).toBe('A');

    const rankings = res1.data.topRankings as {
      overallTop10: Array<{ studentId: number; gender: string }>;
      boysTop10: Array<{ studentId: number; gender: string }>;
      girlsTop10: Array<{ studentId: number; gender: string }>;
    };
    expect(rankings.overallTop10.length).toBeGreaterThanOrEqual(3);
    expect(rankings.boysTop10.every((r) => r.gender === 'M')).toBe(true);
    expect(rankings.girlsTop10.every((r) => r.gender === 'F')).toBe(true);
    expect(rankings.girlsTop10[0].studentId).toBe(girlBId);

    // 6. Test Weighted Format Override (60% Theory + 40% Practical) recalculates existing marks
    // For boyC: Theory 70/100 (70%) + Practical 25/50 (50%) -> 70*0.6 + 50*0.4 = 42 + 20 = 62%
    const overrideRes = await api(`/api/examinations/${cseeExamId}/subject-formats`, {
      method: 'PUT',
      token: dualMasterToken,
      body: {
        subjectId: phyId,
        assessmentFormatId: cseePhyFormat!.id,
        aggregationModeOverride: 'WEIGHTED_COMPONENTS',
        weightsOverride: {
          [phyTheoryComp.id]: 60,
          [phyPracComp.id]: 40,
        },
      },
    });
    expect(overrideRes.status).toBe(200);

    const resAfterOverride = await api(`/api/examinations/${cseeExamId}/results`, { token: dualMasterToken });
    const afterResults = resAfterOverride.data.results as typeof evalResults;
    const boyCPhyAfter = afterResults
      .find((r) => r.studentId === boyCId)!
      .subjects.find((s) => s.subjectCode === 'PHY')!;
    expect(boyCPhyAfter.score).toBe(62);

    // 7. Teacher blocked from Practical Reports (403); Academic Master / IT Admin allowed (200)
    const teacherPracRep = await api(`/api/examinations/${cseeExamId}/practical-reports`, { token: teacherToken });
    expect(teacherPracRep.status).toBe(403);

    const masterPracRep = await api(`/api/examinations/${cseeExamId}/practical-reports`, { token: dualMasterToken });
    expect(masterPracRep.status).toBe(200);
    expect(Array.isArray(masterPracRep.data.individualPracticalRows)).toBe(true);
    expect(Array.isArray(masterPracRep.data.theoryVsPracticalComparison)).toBe(true);
    expect(Array.isArray(masterPracRep.data.subjectPracticalAnalysis)).toBe(true);
    expect(Array.isArray(masterPracRep.data.classPracticalAnalysis)).toBe(true);
    expect(Array.isArray(masterPracRep.data.missingPracticalRows)).toBe(true);
    expect(Array.isArray(masterPracRep.data.finalCombinedResults)).toBe(true);
    expect(masterPracRep.data.topRankings).toBeTruthy();
  });

  it('enforces IT Admin single-owner lock, username login, user search/filters, custom permissions, deactivation session revocation, email verification & owner recovery', async () => {
    const db = getDbRef();

    // 1. Public flags & duplicate IT Admin prevention (via POST /api/users and PUT /api/users/:id/roles)
    const pub = await api('/api/school/public');
    expect(pub.status).toBe(200);
    expect(pub.data.hasItAdmin).toBe(true);

    const dupItAdmin = await api('/api/users', {
      method: 'POST',
      token: itAdminToken,
      body: {
        fullName: 'Second Admin Attempt',
        username: 'second.admin',
        email: 'second.admin@mabirasecondary.ac.tz',
        password: 'StaffPass#2026!',
        confirmPassword: 'StaffPass#2026!',
        roles: ['IT_ADMIN'],
      },
    });
    expect(dupItAdmin.status).toBe(409);

    // 2. Register user with explicit username, responsibilities & confirmPassword
    const tempUserRes = await api('/api/users', {
      method: 'POST',
      token: itAdminToken,
      body: {
        fullName: 'Grace Mutalemwa',
        username: 'g.mutalemwa',
        email: 'grace@mabirasecondary.ac.tz',
        responsibilities: 'Form II Physics Teacher',
        password: 'StaffPass#2026!',
        confirmPassword: 'StaffPass#2026!',
        roles: ['TEACHER'],
      },
    });
    expect(tempUserRes.status).toBe(201);
    expect(tempUserRes.data.username).toBe('g.mutalemwa');
    const graceId = tempUserRes.data.userId as number;

    // Promoting Grace to IT_ADMIN fails with 409 because primary IT_ADMIN already exists
    const promoRes = await api(`/api/users/${graceId}/roles`, {
      method: 'PUT',
      token: itAdminToken,
      body: { roles: ['TEACHER', 'IT_ADMIN'] },
    });
    expect(promoRes.status).toBe(409);

    // Non-IT Admin (Teacher & Headmaster) cannot create users, edit permissions, or view users list
    expect((await api('/api/users', { token: teacherToken })).status).toBe(403);
    expect(
      (
        await api(`/api/users/${graceId}/permissions`, {
          method: 'PUT',
          token: headmasterToken,
          body: { grant: ['users.manage'], revoke: [] },
        })
      ).status
    ).toBe(403);

    // 3. Username login works & updates last_login_at
    const usernameLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'g.mutalemwa', password: 'StaffPass#2026!' },
    });
    expect(usernameLogin.status).toBe(200);
    const graceToken = usernameLogin.data.token as string;
    expect(graceToken).toBeTruthy();

    // 4. Search & Filter users by query, role, and status
    const searchRes = await api('/api/users?search=g.mutalemwa&role=TEACHER&status=ACTIVE', {
      token: itAdminToken,
    });
    expect(searchRes.status).toBe(200);
    const foundUsers = searchRes.data.users as Array<{ id: number; username: string; last_login_at: string | null }>;
    expect(foundUsers.length).toBe(1);
    expect(foundUsers[0].id).toBe(graceId);
    expect(foundUsers[0].last_login_at).toBeTruthy();

    // 5. Fine-grained custom permissions override (grant timetable.manage, verify in /api/auth/me)
    const permRes = await api(`/api/users/${graceId}/permissions`, {
      method: 'PUT',
      token: itAdminToken,
      body: { grant: ['academic.timetable.manage'], revoke: [] },
    });
    expect(permRes.status).toBe(200);
    const graceMe = await api('/api/auth/me', { token: graceToken });
    expect((graceMe.data.user as { permissions: string[] }).permissions).toContain('academic.timetable.manage');

    // 6. Deactivate account -> invalidates existing active session (401) & blocks new logins (403)
    const deactRes = await api(`/api/users/${graceId}/status`, {
      method: 'PATCH',
      token: itAdminToken,
      body: { status: 'DEACTIVATED' },
    });
    expect(deactRes.status).toBe(200);

    expect((await api('/api/auth/me', { token: graceToken })).status).toBe(401);
    const blockedLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'g.mutalemwa', password: 'StaffPass#2026!' },
    });
    expect(blockedLogin.status).toBe(403);

    // Reactivate -> login succeeds again
    const reactRes = await api(`/api/users/${graceId}/status`, {
      method: 'PATCH',
      token: itAdminToken,
      body: { status: 'ACTIVE' },
    });
    expect(reactRes.status).toBe(200);
    const relogin = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'g.mutalemwa', password: 'StaffPass#2026!' },
    });
    expect(relogin.status).toBe(200);

    // 7. Email verification token flow (reject invalid token -> verify valid token activates PENDING_VERIFICATION user)
    const badVerify = await api('/api/auth/verify-email', {
      method: 'POST',
      body: { token: 'invalid-token-value' },
    });
    expect(badVerify.status).toBe(400);

    const rawVerifyToken = generateSecureToken(24);
    const futureExpiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    db.prepare(`
      UPDATE users
      SET status = 'PENDING_VERIFICATION',
          account_state = 'PENDING_VERIFICATION',
          is_email_verified = 0,
          verification_token_hash = ?,
          verification_expires_at = ?
      WHERE id = ?
    `).run(hashToken(rawVerifyToken), futureExpiry, graceId);

    const pendingLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'g.mutalemwa', password: 'StaffPass#2026!' },
    });
    expect(pendingLogin.status).toBe(403);

    const okVerify = await api('/api/auth/verify-email', {
      method: 'POST',
      body: { token: rawVerifyToken },
    });
    expect(okVerify.status).toBe(200);

    // 8. System Owner IT Admin Recovery Flow
    const itAdminRow = db
      .prepare(`
        SELECT u.id, u.email, u.username
        FROM users u
        JOIN user_roles ur ON ur.user_id = u.id
        JOIN roles r ON r.id = ur.role_id
        WHERE r.code = 'IT_ADMIN'
      `)
      .get() as { id: number; email: string; username: string };

    // Unconfigured key fails closed with 503
    delete process.env.SYSTEM_OWNER_RECOVERY_KEY;
    const unconfRecovery = await api('/api/auth/admin-recovery', {
      method: 'POST',
      body: {
        email: itAdminRow.email,
        username: itAdminRow.username,
        recoveryKey: 'AnyKeyValue123!',
        password: 'RecoveredAdmin#2026!',
        confirmPassword: 'RecoveredAdmin#2026!',
      },
    });
    expect(unconfRecovery.status).toBe(503);

    // Wrong recovery key fails with 403
    process.env.SYSTEM_OWNER_RECOVERY_KEY = 'MabiraOwnerKey#2026Secure!';
    const wrongRecovery = await api('/api/auth/admin-recovery', {
      method: 'POST',
      body: {
        email: itAdminRow.email,
        username: itAdminRow.username,
        recoveryKey: 'WrongOwnerKey1234',
        password: 'RecoveredAdmin#2026!',
        confirmPassword: 'RecoveredAdmin#2026!',
      },
    });
    expect(wrongRecovery.status).toBe(403);

    // Valid System Owner recovery updates password, revokes prior IT Admin session, and signs in cleanly
    const validRecovery = await api('/api/auth/admin-recovery', {
      method: 'POST',
      body: {
        email: itAdminRow.email,
        username: itAdminRow.username,
        recoveryKey: 'MabiraOwnerKey#2026Secure!',
        password: 'RecoveredAdmin#2026!',
        confirmPassword: 'RecoveredAdmin#2026!',
      },
    });
    expect(validRecovery.status).toBe(200);
    expect((await api('/api/auth/me', { token: itAdminToken })).status).toBe(401);

    const newAdminLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: itAdminRow.username, password: 'RecoveredAdmin#2026!' },
    });
    expect(newAdminLogin.status).toBe(200);
    itAdminToken = newAdminLogin.data.token as string;
    delete process.env.SYSTEM_OWNER_RECOVERY_KEY;

    // 9. Existing examination, marks & audit records persist intact
    const auditLogsRes = await api('/api/admin/audit-logs?search=IT_ADMIN', { token: itAdminToken });
    expect(auditLogsRes.status).toBe(200);
    const auditActions = (auditLogsRes.data.logs as Array<{ action: string }>).map((l) => l.action);
    expect(auditActions).toContain('IT_ADMIN_ACCOUNT_RECOVERED');
    expect(auditActions).toContain('IT_ADMIN_RECOVERY_FAILED');
  });

  it('supports uploading 5+ flying showcase photos, configuring rotation interval, and enforcing RBAC', async () => {
    // Valid minimal 1x1 transparent PNG bytes
    const pngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex'
    );

    // 1. Non-privileged teacher cannot upload flying photos
    const blockedFd = new FormData();
    blockedFd.append('files', new Blob([pngBytes], { type: 'image/png' }), 'blocked.png');
    const blockedRes = await fetch(`${baseUrl}/api/school/media/flying`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${teacherToken}`,
        Origin: baseUrl,
      },
      body: blockedFd,
    });
    expect(blockedRes.status).toBe(403);

    // 2. IT Admin uploads 5 flying showcase photos in a single multi-file upload
    const fd = new FormData();
    for (let i = 1; i <= 5; i++) {
      fd.append('files', new Blob([pngBytes], { type: 'image/png' }), `campus_photo_${i}.png`);
    }
    const uploadRes = await fetch(`${baseUrl}/api/school/media/flying`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${itAdminToken}`,
        Origin: baseUrl,
      },
      body: fd,
    });
    expect(uploadRes.status).toBe(200);
    const uploadJson = (await uploadRes.json()) as {
      addedCount: number;
      school: {
        flying_images: Array<{ id: string; url: string; title: string; caption: string }>;
        flying_image_interval_sec: number;
      };
    };
    expect(uploadJson.addedCount).toBe(5);
    expect(uploadJson.school.flying_images.length).toBe(5);

    // 3. Configure rotation time interval (8 seconds) and custom titles/captions
    const editedImages = uploadJson.school.flying_images.map((img, idx) => ({
      ...img,
      title: `Mabira View ${idx + 1}`,
      caption: `Campus highlight ${idx + 1}`,
    }));
    const pubBefore = await api('/api/school/public');
    const settingsRes = await api('/api/school/settings', {
      method: 'PUT',
      token: itAdminToken,
      body: {
        ...(pubBefore.data.school as Record<string, unknown>),
        flying_image_interval_sec: 8,
        flying_images: editedImages,
      },
    });
    expect(settingsRes.status).toBe(200);

    // 4. Public endpoint exposes the 5 photos and 8s interval for Login/Overview showcase
    const pubAfter = await api('/api/school/public');
    expect(pubAfter.status).toBe(200);
    const pubSchool = pubAfter.data.school as {
      flying_images: Array<{ id: string; title: string }>;
      flying_image_interval_sec: number;
    };
    expect(pubSchool.flying_images.length).toBe(5);
    expect(pubSchool.flying_images[0].title).toBe('Mabira View 1');
    expect(pubSchool.flying_image_interval_sec).toBe(8);

    // 5. Remove one flying photo cleanly
    const delRes = await api(`/api/school/media/flying/${encodeURIComponent(editedImages[4].id)}`, {
      method: 'DELETE',
      token: itAdminToken,
    });
    expect(delRes.status).toBe(200);
    expect((delRes.data.school as { flying_images: unknown[] }).flying_images.length).toBe(4);
  });
});
