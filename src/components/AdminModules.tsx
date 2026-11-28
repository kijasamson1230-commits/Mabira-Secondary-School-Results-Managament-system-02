import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Ban,
  CheckCircle2,
  Clock,
  Database,
  Download,
  Edit3,
  Images,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { RoleCode, SchoolSettings } from '../shared/types.ts';
import { SchoolImage } from './SchoolImage.tsx';

// ===========================================================================
// 1. IT ADMIN DASHBOARD, REGISTER USER & USER MANAGEMENT (IT ADMIN ONLY)
// ===========================================================================
interface UserRow {
  id: number;
  full_name: string;
  username: string;
  email: string;
  phone: string | null;
  status: 'PENDING_VERIFICATION' | 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
  is_email_verified?: number;
  responsibilities: string;
  roles: RoleCode[];
  custom_permissions: { grant: string[]; revoke: string[] } | null;
  effective_permissions: string[];
  last_login_at: string | null;
  deactivated_at: string | null;
  created_at: string;
}

interface RoleDef {
  id: number;
  code: RoleCode;
  name: string;
  description: string;
}

interface RoleHistoryRow {
  id: number;
  target_name: string;
  role_code: string;
  action: string;
  actor_name: string | null;
  performed_at: string;
  notes: string | null;
}

interface SecuritySummary {
  totalUsers: number;
  activeUsers: number;
  suspendedUsers: number;
  deactivatedUsers: number;
  pendingUsers: number;
  activeSessions: number;
  failedLogins24h: number;
  emailConfigured: boolean;
  ownerRecoveryConfigured: boolean;
}

function getPasswordChecks(pw: string) {
  return [
    { label: '10+ chars', ok: pw.length >= 10 },
    { label: 'Upper', ok: /[A-Z]/.test(pw) },
    { label: 'Lower', ok: /[a-z]/.test(pw) },
    { label: 'Number', ok: /[0-9]/.test(pw) },
    { label: 'Symbol', ok: /[^A-Za-z0-9]/.test(pw) },
  ];
}

function deriveUsername(emailVal: string): string {
  const local = emailVal.split('@')[0] || 'staff';
  const cleaned = local
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '');
  return (cleaned.length >= 3 ? cleaned : `${cleaned}user`).slice(0, 40);
}

const PERMISSION_LABELS: Record<string, string> = {
  'users.manage': 'Manage Staff Accounts',
  'roles.assign': 'Assign & Modify Staff Roles',
  'system.settings.manage': 'Manage School Settings',
  'system.media.manage': 'Manage School Media & Logos',
  'system.backups.manage': 'Manage Database Backups & Restore',
  'system.audit.view': 'View System Audit Logs',
  'academic.years.manage': 'Manage Academic Years & Terms',
  'academic.classes.manage': 'Manage Classes & Forms',
  'academic.subjects.manage': 'Manage Subjects & Formats',
  'academic.combinations.manage': 'Manage Subject Combinations',
  'academic.students.manage': 'Register & Manage Students',
  'academic.teachers.assign': 'Assign Teachers to Classes & Subjects',
  'academic.timetable.manage': 'Manage General Teaching Timetable',
  'timetable.view': 'View Teaching Timetable',
  'exams.create': 'Create & Configure Examinations',
  'exams.submit': 'Submit Marks for Approval',
  'exams.approve_reject': 'Approve / Reject Examinations',
  'exams.publish': 'Publish Official Results',
  'exams.marks.entry_assigned': 'Enter Marks for Assigned Subjects',
  'exams.marks.entry_all': 'Enter / Edit Marks for Any Subject',
  'exams.marks.verify': 'Verify Marks & Missing Marks Audit',
  'exams.marks.override_after_approval': 'Override Marks After Approval',
  'reports.generate': 'Generate Official Report Cards & Broadsheets',
  'reports.view_all': 'View School-Wide Results & Reports',
  'certificates.view': 'Generate & Download Merit Certificates',
  'analytics.view_school': 'View School Analytics Dashboard',
  'parents.manage': 'Manage Parent/Guardian Contacts',
  'parents.notify': 'Send Parent Notifications & Portal Links',
};

const STATUS_BADGE: Record<UserRow['status'], string> = {
  ACTIVE: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  PENDING_VERIFICATION: 'border-amber-200 bg-amber-50 text-amber-900',
  SUSPENDED: 'border-orange-200 bg-orange-50 text-orange-900',
  DEACTIVATED: 'border-red-200 bg-red-50 text-red-900',
};

export function UsersManagementModule({
  initialTab = 'USERS',
  onNavigateApp,
}: {
  initialTab?: 'DASHBOARD' | 'REGISTER' | 'USERS';
  onNavigateApp?: (tab: string) => void;
}) {
  const [subTab, setSubTab] = useState<'DASHBOARD' | 'REGISTER' | 'USERS'>(initialTab);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleDef[]>([]);
  const [allPermissions, setAllPermissions] = useState<string[]>([]);
  const [history, setHistory] = useState<RoleHistoryRow[]>([]);
  const [summary, setSummary] = useState<SecuritySummary | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');

  // Register User form
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [responsibilities, setResponsibilities] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [selectedRoles, setSelectedRoles] = useState<RoleCode[]>(['TEACHER']);
  const [sendVerificationEmail, setSendVerificationEmail] = useState(false);

  // Modals / Inline confirmations
  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');

  const [editTarget, setEditTarget] = useState<UserRow | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editResponsibilities, setEditResponsibilities] = useState('');

  const [permTarget, setPermTarget] = useState<UserRow | null>(null);
  const [permGrant, setPermGrant] = useState<string[]>([]);
  const [permRevoke, setPermRevoke] = useState<string[]>([]);

  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(initialTab);
  }, [initialTab]);

  async function load(q = searchQuery, rFilter = roleFilter, sFilter = statusFilter) {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set('search', q.trim());
      if (rFilter !== 'ALL') qs.set('role', rFilter);
      if (sFilter !== 'ALL') qs.set('status', sFilter);
      const res = await apiRequest<{
        users: UserRow[];
        roles: RoleDef[];
        allPermissions: string[];
        roleHistory: RoleHistoryRow[];
        securitySummary: SecuritySummary;
      }>(`/api/users?${qs.toString()}`);
      setUsers(res.users);
      setRoles(res.roles);
      setAllPermissions(res.allPermissions || []);
      setHistory(res.roleHistory);
      setSummary(res.securitySummary || null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load users.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load('', 'ALL', 'ALL');
  }, []);

  const hasExistingItAdmin = useMemo(
    () => users.some((u) => u.roles.includes('IT_ADMIN')),
    [users]
  );

  async function handleRegisterUser(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const cleanUsername = (username.trim() || deriveUsername(email)).toLowerCase();
    if (cleanUsername.length < 3 || !/^[a-z0-9._-]{3,40}$/.test(cleanUsername)) {
      setError('Username must be 3–40 characters using letters, numbers, dots, underscores, or hyphens.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Password and confirm password do not match.');
      return;
    }
    if (selectedRoles.length === 0) {
      setError('Select at least one role for the user.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/users', {
        method: 'POST',
        body: {
          fullName,
          username: cleanUsername,
          email,
          phone,
          responsibilities,
          password,
          confirmPassword,
          roles: selectedRoles,
          sendVerificationEmail,
        },
      });
      setNotice(res.message);
      setFullName('');
      setUsername('');
      setUsernameTouched(false);
      setEmail('');
      setPhone('');
      setResponsibilities('');
      setPassword('');
      setConfirmPassword('');
      setSelectedRoles(['TEACHER']);
      setSendVerificationEmail(false);
      await load();
      setSubTab('USERS');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to register user.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEditProfile(e: FormEvent) {
    e.preventDefault();
    if (!editTarget) return;
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>(`/api/users/${editTarget.id}`, {
        method: 'PUT',
        body: {
          fullName: editFullName,
          username: editUsername,
          email: editEmail,
          phone: editPhone,
          responsibilities: editResponsibilities,
        },
      });
      setNotice(res.message);
      setEditTarget(null);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update user details.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResetUserPassword(e: FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    setError(null);
    setNotice(null);
    if (resetPassword !== resetConfirmPassword) {
      setError('New password and confirm password do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>(`/api/users/${resetTarget.id}/password`, {
        method: 'PATCH',
        body: { password: resetPassword },
      });
      setNotice(res.message);
      setResetTarget(null);
      setResetPassword('');
      setResetConfirmPassword('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to reset password.');
    } finally {
      setSubmitting(false);
    }
  }

  async function toggleUserRole(u: UserRow, roleCode: RoleCode) {
    setError(null);
    setNotice(null);
    const has = u.roles.includes(roleCode);
    const next = has ? u.roles.filter((r) => r !== roleCode) : [...u.roles, roleCode];
    if (next.length === 0) {
      setError('A user must have at least one assigned role.');
      return;
    }
    try {
      await apiRequest(`/api/users/${u.id}/roles`, {
        method: 'PUT',
        body: { roles: next },
      });
      setNotice(`Updated roles for ${u.full_name}.`);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update roles.');
    }
  }

  async function handleSavePermissions(e: FormEvent) {
    e.preventDefault();
    if (!permTarget) return;
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await apiRequest(`/api/users/${permTarget.id}/permissions`, {
        method: 'PUT',
        body: { grant: permGrant, revoke: permRevoke },
      });
      setNotice(`Saved custom permission overrides for ${permTarget.full_name}.`);
      setPermTarget(null);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update permissions.');
    } finally {
      setSubmitting(false);
    }
  }

  async function updateUserStatus(u: UserRow, status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED') {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/users/${u.id}/status`, {
        method: 'PATCH',
        body: { status },
      });
      setNotice(`${u.full_name} account marked as ${status}.`);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Status update failed.');
    }
  }

  async function handleResendVerification(u: UserRow) {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ message: string }>(`/api/users/${u.id}/resend-verification`, {
        method: 'POST',
      });
      setNotice(res.message);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to send verification email.');
    }
  }

  async function handleDeleteUser(u: UserRow) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/users/${u.id}`, { method: 'DELETE' });
      setDeleteConfirmId(null);
      setNotice(`Deleted account ${u.full_name} (@${u.username}).`);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  }

  const pwChecks = getPasswordChecks(password);

  return (
    <div className="space-y-6">
      {/* Header & Navigation */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-900" />
              <h1 className="text-xl font-bold text-slate-900">
                IT Administration, Accounts & Permissions
              </h1>
            </div>
            <p className="mt-1 text-sm text-slate-600">
              Manage staff registration, roles, custom permissions, account activation/deactivation, and security posture for Mabira Secondary School.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(
              [
                ['DASHBOARD', 'IT Admin Dashboard'],
                ['REGISTER', 'Register User'],
                ['USERS', 'User Management'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setSubTab(id)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  subTab === id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">{error}</div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {/* VIEW 1: IT ADMIN DASHBOARD */}
      {subTab === 'DASHBOARD' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">Total Staff Users</p>
              <p className="font-mono-tabular mt-1 text-2xl font-bold text-slate-900">
                {summary?.totalUsers ?? users.length}
              </p>
              <p className="mt-1 text-[11px] text-emerald-800">
                {summary?.activeUsers ?? 0} Active
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">Suspended / Deactivated</p>
              <p className="font-mono-tabular mt-1 text-2xl font-bold text-slate-900">
                {(summary?.suspendedUsers ?? 0) + (summary?.deactivatedUsers ?? 0)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {summary?.suspendedUsers ?? 0} suspended · {summary?.deactivatedUsers ?? 0} deactivated
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">Pending Email Verify</p>
              <p className="font-mono-tabular mt-1 text-2xl font-bold text-slate-900">
                {summary?.pendingUsers ?? 0}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">Awaiting link activation</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">Active Sessions</p>
              <p className="font-mono-tabular mt-1 text-2xl font-bold text-emerald-900">
                {summary?.activeSessions ?? 0}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">8-hour HttpOnly / Bearer</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">Failed Logins (24h)</p>
              <p
                className={`font-mono-tabular mt-1 text-2xl font-bold ${
                  (summary?.failedLogins24h ?? 0) > 5 ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {summary?.failedLogins24h ?? 0}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">Rate-limited & locked at 5</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Security Posture */}
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-emerald-900" />
                <h2 className="text-sm font-bold text-slate-900">IT Administrator Security Controls</h2>
              </div>
              <div className="space-y-2.5 text-xs">
                <div className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div>
                    <p className="font-semibold text-slate-900">Single Primary IT Admin Lock</p>
                    <p className="text-slate-600">
                      Public first-run initialization permanently disabled; duplicate IT_ADMIN accounts blocked.
                    </p>
                  </div>
                  <span className="shrink-0 rounded bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-900">
                    ENFORCED
                  </span>
                </div>
                <div className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div>
                    <p className="font-semibold text-slate-900">System Owner Recovery Key</p>
                    <p className="text-slate-600">
                      Configured via server env variable `SYSTEM_OWNER_RECOVERY_KEY` for emergency IT Admin recovery.
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded px-2 py-0.5 font-semibold ${
                      summary?.ownerRecoveryConfigured
                        ? 'bg-emerald-100 text-emerald-900'
                        : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    {summary?.ownerRecoveryConfigured ? 'CONFIGURED' : 'NOT SET'}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div>
                    <p className="font-semibold text-slate-900">SMTP Email Delivery</p>
                    <p className="text-slate-600">
                      Required for password reset links and optional account verification emails.
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded px-2 py-0.5 font-semibold ${
                      summary?.emailConfigured
                        ? 'bg-emerald-100 text-emerald-900'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {summary?.emailConfigured ? 'READY' : 'UNCONFIGURED'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2">
                <button
                  onClick={() => setSubTab('REGISTER')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-900 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  <UserPlus className="h-3.5 w-3.5" /> Register Staff User
                </button>
                <button
                  onClick={() => setSubTab('USERS')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Users className="h-3.5 w-3.5" /> Manage All Users
                </button>
                {onNavigateApp && (
                  <>
                    <button
                      onClick={() => onNavigateApp('security')}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Activity className="h-3.5 w-3.5" /> Audit Logs & Backups
                    </button>
                    <button
                      onClick={() => onNavigateApp('identity')}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Shield className="h-3.5 w-3.5" /> School Identity
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Role Assignment History */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">Recent Role & Privilege Events</h2>
                <button
                  onClick={() => void load()}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-900 hover:underline"
                >
                  <RefreshCw className="h-3 w-3" /> Refresh
                </button>
              </div>
              <div className="mt-3 max-h-80 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2">Time</th>
                      <th className="py-2">User</th>
                      <th className="py-2">Action</th>
                      <th className="py-2">Performed By</th>
                      <th className="py-2">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {history.map((h) => (
                      <tr key={h.id}>
                        <td className="font-mono-tabular py-2 text-slate-500">{h.performed_at}</td>
                        <td className="py-2 font-medium text-slate-900">{h.target_name}</td>
                        <td className="py-2">
                          <span className="font-semibold text-emerald-900">{h.action}</span> · {h.role_code}
                        </td>
                        <td className="py-2 text-slate-600">{h.actor_name || 'System'}</td>
                        <td className="py-2 text-slate-500">{h.notes || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* VIEW 2: REGISTER USER */}
      {subTab === 'REGISTER' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form
            onSubmit={handleRegisterUser}
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7"
          >
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <UserPlus className="h-4 w-4 text-emerald-900" />
              <h2 className="text-sm font-bold text-slate-900">Register New Staff Member</h2>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Full Name *</label>
                <input
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Samson Mwesiga"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Staff Email *</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => {
                    const next = e.target.value;
                    setEmail(next);
                    if (!usernameTouched) setUsername(deriveUsername(next));
                  }}
                  placeholder="name@mabirasecondary.ac.tz"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Username *</label>
                <input
                  required
                  value={username}
                  onChange={(e) => {
                    setUsernameTouched(true);
                    setUsername(e.target.value.toLowerCase());
                  }}
                  placeholder="e.g. s.mwesiga"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Phone Number</label>
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="e.g. 0769..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Responsibilities / Designation
                </label>
                <input
                  value={responsibilities}
                  onChange={(e) => setResponsibilities(e.target.value)}
                  placeholder="e.g. Form IV Class Master & Physics Practical Coordinator"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Password *</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Strong initial password"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Confirm Password *
                </label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repeat password"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {pwChecks.map((c) => (
                <span
                  key={c.label}
                  className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                    c.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 bg-slate-50 text-slate-500'
                  }`}
                >
                  <CheckCircle2 className="h-3 w-3" /> {c.label}
                </span>
              ))}
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Assign System Role(s) *
              </label>
              <div className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-2">
                {roles.map((r) => {
                  const lockedItAdmin = r.code === 'IT_ADMIN' && hasExistingItAdmin;
                  return (
                    <label
                      key={r.code}
                      className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs ${
                        lockedItAdmin
                          ? 'cursor-not-allowed border-slate-100 bg-slate-50 text-slate-400'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={lockedItAdmin}
                        checked={selectedRoles.includes(r.code)}
                        onChange={(e) => {
                          if (e.target.checked) setSelectedRoles([...selectedRoles, r.code]);
                          else setSelectedRoles(selectedRoles.filter((x) => x !== r.code));
                        }}
                        className="mt-0.5"
                      />
                      <span>
                        <strong className="block text-slate-900">{r.name}</strong>
                        <span className="text-[11px]">{r.description}</span>
                        {lockedItAdmin && (
                          <span className="mt-0.5 block text-[10px] font-semibold text-amber-700">
                            Single primary IT Admin already active
                          </span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {summary?.emailConfigured && (
              <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={sendVerificationEmail}
                  onChange={(e) => setSendVerificationEmail(e.target.checked)}
                />
                Require staff email verification link before first sign-in (sends SMTP activation email)
              </label>
            )}

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setSubTab('USERS')}
                className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                {submitting ? 'Creating Account...' : 'Register Staff Account'}
              </button>
            </div>
          </form>

          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
            <h2 className="text-sm font-bold text-slate-900">Role Privilege Matrix</h2>
            <p className="text-xs text-slate-600">
              Accounts created here can be assigned a single role or combined roles (for example, Academic Master + Examination Officer). Fine-grained permission overrides can be customized per user at any time in User Management.
            </p>
            <div className="space-y-2.5 text-xs">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-emerald-950">
                <p className="font-bold">IT Administrator (Primary Owner)</p>
                <p className="mt-0.5">
                  Full system control across users, roles, audit logs, database backups, school identity, examinations, marks, reports, and timetables. Limited to a single primary account.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <p className="font-bold text-slate-900">Headmaster</p>
                <p className="mt-0.5 text-slate-600">
                  Approves & publishes examinations, views analytics dashboards, report cards, certificates, and parent communications.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <p className="font-bold text-slate-900">Academic Master</p>
                <p className="mt-0.5 text-slate-600">
                  Manages students, combinations, classes, subject formats, teaching timetables, reports, certificates, and academic analytics.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <p className="font-bold text-slate-900">Examination Master</p>
                <p className="mt-0.5 text-slate-600">
                  Creates exams, manages marks sheets, verifies missing practical/theory components, and submits exams for approval.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <p className="font-bold text-slate-900">Subject / Class Teacher</p>
                <p className="mt-0.5 text-slate-600">
                  Restricted strictly to assigned class-subject marks entry, marks templates/imports, and viewing the teaching timetable.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* VIEW 3: USER MANAGEMENT TABLE, SEARCH, PERMISSIONS & STATUS */}
      {subTab === 'USERS' && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
          {/* Search & Filters */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-1 flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void load(searchQuery, roleFilter, statusFilter)}
                  placeholder="Search name, @username, email..."
                  className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-9 text-sm"
                />
              </div>
              <select
                value={roleFilter}
                onChange={(e) => {
                  const next = e.target.value;
                  setRoleFilter(next);
                  void load(searchQuery, next, statusFilter);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="ALL">All Roles</option>
                {roles.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.name}
                  </option>
                ))}
              </select>
              <select
                value={statusFilter}
                onChange={(e) => {
                  const next = e.target.value;
                  setStatusFilter(next);
                  void load(searchQuery, roleFilter, next);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="ALL">All Statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="PENDING_VERIFICATION">Pending Verification</option>
                <option value="SUSPENDED">Suspended</option>
                <option value="DEACTIVATED">Deactivated</option>
              </select>
              <button
                onClick={() => void load(searchQuery, roleFilter, statusFilter)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {loading ? 'Loading...' : 'Apply'}
              </button>
            </div>
            <button
              onClick={() => setSubTab('REGISTER')}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-emerald-900 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              <UserPlus className="h-3.5 w-3.5" /> Register New User
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-2.5">User & Contact</th>
                  <th className="py-2.5">Roles</th>
                  <th className="py-2.5">Status & Activity</th>
                  <th className="py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-xs text-slate-500">
                      No staff users match the current search or filter criteria.
                    </td>
                  </tr>
                )}
                {users.map((u) => {
                  const isItAdminUser = u.roles.includes('IT_ADMIN');
                  const customCount =
                    (u.custom_permissions?.grant?.length || 0) +
                    (u.custom_permissions?.revoke?.length || 0);
                  return (
                    <tr key={u.id} className="align-top">
                      <td className="py-3 pr-3">
                        <p className="font-semibold text-slate-900">
                          {u.full_name}{' '}
                          {u.username && (
                            <span className="font-mono text-xs font-normal text-slate-500">
                              @{u.username}
                            </span>
                          )}
                        </p>
                        <p className="text-xs text-slate-600">{u.email}</p>
                        {u.phone && (
                          <p className="font-mono-tabular text-[11px] text-slate-400">{u.phone}</p>
                        )}
                        {u.responsibilities && (
                          <p className="mt-1 text-[11px] text-slate-600">{u.responsibilities}</p>
                        )}
                      </td>
                      <td className="py-3 pr-3">
                        <div className="flex flex-wrap gap-1.5">
                          {roles.map((r) => {
                            const active = u.roles.includes(r.code);
                            const blockItAdd = r.code === 'IT_ADMIN' && !active && hasExistingItAdmin;
                            return (
                              <button
                                key={r.code}
                                disabled={blockItAdd}
                                onClick={() => void toggleUserRole(u, r.code)}
                                title={
                                  blockItAdd
                                    ? 'Primary IT Administrator already exists'
                                    : `Toggle ${r.name}`
                                }
                                className={`rounded border px-2 py-0.5 text-[11px] font-semibold transition ${
                                  active
                                    ? 'border-emerald-800 bg-emerald-900 text-white'
                                    : blockItAdd
                                      ? 'cursor-not-allowed border-slate-100 bg-slate-50 text-slate-300'
                                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400'
                                }`}
                              >
                                {r.code.replace('_', ' ')}
                              </button>
                            );
                          })}
                        </div>
                        {customCount > 0 && (
                          <p className="mt-1.5 text-[11px] font-medium text-emerald-900">
                            {u.custom_permissions?.grant?.length || 0} granted ·{' '}
                            {u.custom_permissions?.revoke?.length || 0} revoked custom permissions
                          </p>
                        )}
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <span
                          className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-semibold ${
                            STATUS_BADGE[u.status] || STATUS_BADGE.ACTIVE
                          }`}
                        >
                          {u.status.replace('_', ' ')}
                        </span>
                        <p className="mt-1 text-[11px] text-slate-500">
                          Last login:{' '}
                          <span className="font-mono-tabular">
                            {u.last_login_at ? u.last_login_at : 'Never'}
                          </span>
                        </p>
                      </td>
                      <td className="py-3 text-right">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <button
                            onClick={() => {
                              setEditTarget(u);
                              setEditFullName(u.full_name);
                              setEditUsername(u.username || deriveUsername(u.email));
                              setEditEmail(u.email);
                              setEditPhone(u.phone || '');
                              setEditResponsibilities(u.responsibilities || '');
                              setError(null);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
                            title="Edit profile"
                          >
                            <Edit3 className="h-3 w-3" /> Edit
                          </button>

                          {!isItAdminUser && (
                            <button
                              onClick={() => {
                                setPermTarget(u);
                                setPermGrant(u.custom_permissions?.grant || []);
                                setPermRevoke(u.custom_permissions?.revoke || []);
                                setError(null);
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
                              title="Customize permissions"
                            >
                              <SlidersHorizontal className="h-3 w-3" /> Permissions
                            </button>
                          )}

                          <button
                            onClick={() => {
                              setResetTarget(u);
                              setResetPassword('');
                              setResetConfirmPassword('');
                              setError(null);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
                            title="Reset password"
                          >
                            <KeyRound className="h-3 w-3" /> Password
                          </button>

                          {u.status === 'PENDING_VERIFICATION' && summary?.emailConfigured && (
                            <button
                              onClick={() => void handleResendVerification(u)}
                              className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
                              title="Resend email verification link"
                            >
                              <Send className="h-3 w-3" /> Resend Link
                            </button>
                          )}

                          {u.status !== 'ACTIVE' ? (
                            <button
                              onClick={() => void updateUserStatus(u, 'ACTIVE')}
                              className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                            >
                              <UserCheck className="h-3 w-3" /> Activate
                            </button>
                          ) : (
                            <>
                              {!isItAdminUser && (
                                <>
                                  <button
                                    onClick={() => void updateUserStatus(u, 'SUSPENDED')}
                                    className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
                                  >
                                    Suspend
                                  </button>
                                  <button
                                    onClick={() => void updateUserStatus(u, 'DEACTIVATED')}
                                    className="inline-flex items-center gap-1 rounded border border-red-200 px-2 py-1 text-xs text-red-700 hover:bg-red-50"
                                    title="Deactivate account and revoke sessions"
                                  >
                                    <Ban className="h-3 w-3" /> Deactivate
                                  </button>
                                </>
                              )}
                            </>
                          )}

                          {!isItAdminUser &&
                            (deleteConfirmId === u.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  onClick={() => void handleDeleteUser(u)}
                                  className="rounded bg-red-700 px-2 py-1 text-xs font-semibold text-white hover:bg-red-800"
                                >
                                  Confirm Delete
                                </button>
                                <button
                                  onClick={() => setDeleteConfirmId(null)}
                                  className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-600"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                onClick={() => setDeleteConfirmId(u.id)}
                                className="rounded border border-slate-200 p-1 text-slate-400 hover:border-red-200 hover:text-red-600"
                                title="Delete user"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Edit Profile Modal */}
      {editTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleEditProfile}
            className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900">Edit Staff Profile</h3>
              <p className="mt-1 text-xs text-slate-600">
                Update account identity and school responsibilities for {editTarget.full_name}.
              </p>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Full Name</label>
              <input
                required
                value={editFullName}
                onChange={(e) => setEditFullName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Username</label>
              <input
                required
                value={editUsername}
                onChange={(e) => setEditUsername(e.target.value.toLowerCase())}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Email Address</label>
              <input
                type="email"
                required
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Phone</label>
              <input
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Responsibilities</label>
              <input
                value={editResponsibilities}
                onChange={(e) => setEditResponsibilities(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                {submitting ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Custom Permissions Modal */}
      {permTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSavePermissions}
            className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Fine-Grained Permissions — {permTarget.full_name}
              </h3>
              <p className="mt-1 text-xs text-slate-600">
                Assigned Roles: <strong>{permTarget.roles.join(', ')}</strong>. Optionally grant extra privileges or revoke specific inherited privileges for this account.
              </p>
            </div>

            <div className="mt-4 flex-1 space-y-2 overflow-y-auto pr-1">
              {allPermissions.map((perm) => {
                const granted = permGrant.includes(perm);
                const revoked = permRevoke.includes(perm);
                const currentlyEffective = permTarget.effective_permissions.includes(perm);
                return (
                  <div
                    key={perm}
                    className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs sm:flex-row sm:items-center"
                  >
                    <div>
                      <p className="font-semibold text-slate-900">
                        {PERMISSION_LABELS[perm] || perm}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {perm} · Role default:{' '}
                        {currentlyEffective && !granted ? 'Allowed' : !currentlyEffective && !revoked ? 'Denied' : 'Custom'}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setPermGrant(granted ? permGrant.filter((p) => p !== perm) : [...permGrant, perm]);
                          setPermRevoke(permRevoke.filter((p) => p !== perm));
                        }}
                        className={`rounded border px-2.5 py-1 font-semibold ${
                          granted
                            ? 'border-emerald-800 bg-emerald-900 text-white'
                            : 'border-slate-300 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        Grant
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPermRevoke(revoked ? permRevoke.filter((p) => p !== perm) : [...permRevoke, perm]);
                          setPermGrant(permGrant.filter((p) => p !== perm));
                        }}
                        className={`rounded border px-2.5 py-1 font-semibold ${
                          revoked
                            ? 'border-red-700 bg-red-700 text-white'
                            : 'border-slate-300 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        Revoke
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-4 flex justify-between border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => {
                  setPermGrant([]);
                  setPermRevoke([]);
                }}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Reset to Role Defaults
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPermTarget(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  {submitting ? 'Saving...' : 'Save Permissions'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Password Reset Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleResetUserPassword}
            className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900">Reset Password</h3>
              <p className="mt-1 text-xs text-slate-600">
                Set a new strong password for <strong>{resetTarget.full_name}</strong> ({resetTarget.email}). Existing active sessions will be signed out immediately.
              </p>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                New Strong Password
              </label>
              <input
                type="password"
                required
                value={resetPassword}
                onChange={(e) => setResetPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Confirm New Password
              </label>
              <input
                type="password"
                required
                value={resetConfirmPassword}
                onChange={(e) => setResetConfirmPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                {submitting ? 'Updating...' : 'Update Password'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// 2. SCHOOL IDENTITY, LOGO & MEDIA MANAGEMENT (IT ADMIN ONLY)
// ===========================================================================
export function SchoolIdentityModule({
  school,
  onUpdated,
}: {
  school: SchoolSettings;
  onUpdated: (s: SchoolSettings) => void;
}) {
  const [form, setForm] = useState<SchoolSettings>(school);
  const [saving, setSaving] = useState(false);
  const [uploadingFlying, setUploadingFlying] = useState(false);
  const [savingFlying, setSavingFlying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setForm(school);
  }, [school]);

  const flyingImages = form.flying_images ?? [];
  const flyingIntervalSec = form.flying_image_interval_sec ?? 5;

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ school: SchoolSettings }>('/api/school/settings', {
        method: 'PUT',
        body: form,
      });
      onUpdated(res.school);
      setNotice('School identity, flying showcase settings, and report header/footer saved.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  }

  async function handleUploadImage(slot: 'logo' | 'national_logo' | 'hero' | 'study', file: File) {
    setError(null);
    setNotice(null);
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await apiRequest<{ school: SchoolSettings }>(`/api/school/media/${slot}`, {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      onUpdated(res.school);
      setNotice(`Updated ${slot.replace('_', ' ')} image.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    }
  }

  async function handleRemoveImage(slot: 'logo' | 'national_logo' | 'hero' | 'study') {
    setError(null);
    try {
      const res = await apiRequest<{ school: SchoolSettings }>(`/api/school/media/${slot}`, {
        method: 'DELETE',
      });
      onUpdated(res.school);
      setNotice(`Removed ${slot.replace('_', ' ')} image.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Remove failed.');
    }
  }

  async function handleUploadFlyingPhotos(fileList: FileList | null, replaceId?: string) {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    setNotice(null);
    setUploadingFlying(true);
    const fd = new FormData();
    for (const f of Array.from(fileList)) {
      fd.append('files', f);
    }
    if (replaceId) {
      fd.append('replaceId', replaceId);
    }
    try {
      const res = await apiRequest<{ school: SchoolSettings; addedCount: number }>(
        '/api/school/media/flying',
        {
          method: 'POST',
          body: fd,
          isFormData: true,
        }
      );
      onUpdated(res.school);
      setNotice(
        replaceId
          ? 'Flying showcase photo replaced successfully.'
          : `Uploaded ${res.addedCount} flying showcase photo(s). Total active: ${res.school.flying_images?.length ?? 0}.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to upload flying showcase photo(s).');
    } finally {
      setUploadingFlying(false);
    }
  }

  async function handleDeleteFlyingPhoto(imageId: string) {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ school: SchoolSettings }>(
        `/api/school/media/flying/${encodeURIComponent(imageId)}`,
        { method: 'DELETE' }
      );
      onUpdated(res.school);
      setNotice('Removed photo from flying showcase.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove flying photo.');
    }
  }

  function handleMoveFlyingPhoto(idx: number, delta: -1 | 1) {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= flyingImages.length) return;
    const copy = [...flyingImages];
    const [moved] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, moved);
    setForm((prev) => ({ ...prev, flying_images: copy }));
  }

  function handleEditFlyingField(idx: number, field: 'title' | 'caption', value: string) {
    const copy = flyingImages.map((item, i) => (i === idx ? { ...item, [field]: value } : item));
    setForm((prev) => ({ ...prev, flying_images: copy }));
  }

  async function handleSaveFlyingConfig() {
    setSavingFlying(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ school: SchoolSettings }>('/api/school/settings', {
        method: 'PUT',
        body: {
          ...form,
          flying_images: flyingImages,
          flying_image_interval_sec: Math.min(120, Math.max(2, Number(flyingIntervalSec) || 5)),
        },
      });
      onUpdated(res.school);
      setNotice(
        `Saved flying showcase settings (${res.school.flying_images?.length ?? 0} photos, rotating every ${res.school.flying_image_interval_sec ?? 5}s).`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save flying showcase settings.');
    } finally {
      setSavingFlying(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <h1 className="text-xl font-bold text-slate-900">School Identity, Logo & Media</h1>
        <p className="mt-1 text-sm text-slate-600">
          Upload or replace the school logo, national/district emblem for merit certificates, and educational images, and edit official contact details, headmaster signatory info, report headers/footers, and school colours.
        </p>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">{error}</div>}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {/* Image Management Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        {(
          [
            { slot: 'logo', title: 'Official School Logo', url: school.logo_url },
            { slot: 'national_logo', title: 'National / District Logo (Certificates)', url: school.national_logo_url || '' },
            { slot: 'hero', title: 'Campus Backdrop Image', url: school.hero_image_url },
            { slot: 'study', title: 'Academic Study Image', url: school.study_image_url },
          ] as const
        ).map((item) => (
          <div key={item.slot} className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-bold text-slate-800">{item.title}</p>
            <div className="mt-3 h-36 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
              <SchoolImage
                src={item.url}
                alt={item.title}
                variant={item.slot === 'logo' || item.slot === 'national_logo' ? 'crest' : 'photo'}
                className="h-full w-full object-contain"
              />
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800">
                <Upload className="h-3.5 w-3.5" />
                Upload / Replace
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadImage(item.slot, f);
                  }}
                />
              </label>
              {item.url && (
                <button
                  onClick={() => void handleRemoveImage(item.slot)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Flying Showcase Images (Minimum 5 Photos + Time Interval Setting) */}
      <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-emerald-900/10 p-2.5 text-emerald-900">
              <Images className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Flying Showcase Photos &amp; Rotation Time Interval
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Upload at least 5 school/campus photos (up to 12 max) that smoothly float and rotate on the Login and Overview screens using your configured interval.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                flyingImages.length >= 5
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              {flyingImages.length >= 5 ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
              ) : (
                <Upload className="h-3.5 w-3.5 text-amber-700" />
              )}
              {flyingImages.length >= 5
                ? `${flyingImages.length} Photos Active (5+ Met)`
                : `${flyingImages.length} / 5 Minimum Photos Uploaded`}
            </span>

            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap">
              <Upload className="h-3.5 w-3.5" />
              {uploadingFlying ? 'Uploading...' : 'Upload 5+ Photos at Once'}
              <input
                type="file"
                multiple
                disabled={uploadingFlying || flyingImages.length >= 12}
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  void handleUploadFlyingPhotos(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>

        {/* Time Interval Setting & Display Toggle */}
        <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-5">
            <label className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-slate-800">
              <Clock className="h-3.5 w-3.5 text-emerald-900" />
              Rotation Time Interval (Seconds per Photo)
            </label>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={2}
                max={60}
                value={Math.min(60, Math.max(2, flyingIntervalSec))}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    flying_image_interval_sec: Number(e.target.value),
                  }))
                }
                className="h-2 w-full cursor-pointer accent-emerald-900"
              />
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={2}
                  max={120}
                  value={flyingIntervalSec}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      flying_image_interval_sec: Math.min(120, Math.max(2, Number(e.target.value) || 2)),
                    }))
                  }
                  className="font-mono-tabular w-16 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center text-sm font-semibold text-slate-900"
                />
                <span className="text-xs font-medium text-slate-600">sec</span>
              </div>
            </div>
          </div>

          <div className="lg:col-span-4">
            <p className="mb-1.5 text-xs font-semibold text-slate-700">Quick Interval Presets</p>
            <div className="flex flex-wrap gap-1.5">
              {[3, 5, 8, 10, 15, 30].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() =>
                    setForm((prev) => ({ ...prev, flying_image_interval_sec: sec }))
                  }
                  className={`font-mono-tabular rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                    flyingIntervalSec === sec
                      ? 'border-emerald-900 bg-emerald-900 text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2 lg:col-span-3 lg:items-end">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={Boolean(form.show_ambient_images)}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, show_ambient_images: e.target.checked ? 1 : 0 }))
                }
              />
              Enable on Login &amp; Overview
            </label>
            <button
              type="button"
              onClick={() => void handleSaveFlyingConfig()}
              disabled={savingFlying}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap"
            >
              {savingFlying ? 'Saving...' : 'Save Interval & Captions'}
            </button>
          </div>
        </div>

        {/* 5+ Photo Cards Grid (Uploaded photos + empty slots up to 5 minimum) */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {flyingImages.map((img, idx) => (
            <div
              key={img.id}
              className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/40 p-3"
            >
              <div>
                <div className="mb-2 flex items-center justify-between text-[11px] font-bold text-slate-700">
                  <span>Photo #{idx + 1}</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMoveFlyingPhoto(idx, -1)}
                      title="Move earlier"
                      className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-35"
                    >
                      <ArrowLeft className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === flyingImages.length - 1}
                      onClick={() => handleMoveFlyingPhoto(idx, 1)}
                      title="Move later"
                      className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-35"
                    >
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                <div className="h-28 overflow-hidden rounded-lg border border-slate-200 bg-white">
                  <SchoolImage
                    src={img.url}
                    alt={img.title || `Flying photo ${idx + 1}`}
                    className="h-full w-full object-cover"
                  />
                </div>

                <div className="mt-2.5 space-y-1.5">
                  <input
                    type="text"
                    value={img.title}
                    onChange={(e) => handleEditFlyingField(idx, 'title', e.target.value)}
                    placeholder={`Photo ${idx + 1} title`}
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-900"
                  />
                  <input
                    type="text"
                    value={img.caption}
                    onChange={(e) => handleEditFlyingField(idx, 'caption', e.target.value)}
                    placeholder="Short caption..."
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-600"
                  />
                </div>
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-200 pt-2">
                <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-emerald-900 hover:underline">
                  <Upload className="h-3 w-3" />
                  Replace
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      void handleUploadFlyingPhotos(e.target.files, img.id);
                      e.target.value = '';
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void handleDeleteFlyingPhoto(img.id)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 hover:underline"
                >
                  <Trash2 className="h-3 w-3" />
                  Remove
                </button>
              </div>
            </div>
          ))}

          {Array.from({ length: Math.max(0, 5 - flyingImages.length) }).map((_, emptyIdx) => {
            const slotNumber = flyingImages.length + emptyIdx + 1;
            return (
              <label
                key={`empty-slot-${slotNumber}`}
                className="flex min-h-[210px] cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 p-4 text-center transition hover:border-emerald-800 hover:bg-emerald-50/40"
              >
                <div className="rounded-full bg-white p-2.5 text-emerald-900 shadow-sm">
                  <Upload className="h-4 w-4" />
                </div>
                <p className="mt-2.5 text-xs font-bold text-slate-800">
                  Photo Slot #{slotNumber}
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Click to upload PNG, JPG, or WEBP (select 1 or multiple)
                </p>
                <input
                  type="file"
                  multiple
                  disabled={uploadingFlying}
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadFlyingPhotos(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
            );
          })}
        </div>
      </div>

      {/* Editable School Metadata Form */}
      <form onSubmit={handleSave} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">School Name</label>
            <input
              value={form.school_name}
              onChange={(e) => setForm({ ...form, school_name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">District Council</label>
            <input
              value={form.district}
              onChange={(e) => setForm({ ...form, district: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Region & Country</label>
            <input
              value={form.region}
              onChange={(e) => setForm({ ...form, region: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Postal Address</label>
            <input
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Primary Phone</label>
            <input
              value={form.phone_primary}
              onChange={(e) => setForm({ ...form, phone_primary: e.target.value })}
              className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Secondary Phone</label>
            <input
              value={form.phone_secondary}
              onChange={(e) => setForm({ ...form, phone_secondary: e.target.value })}
              className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Official School Email</label>
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">School Motto</label>
            <input
              value={form.motto}
              onChange={(e) => setForm({ ...form, motto: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Registration Number</label>
            <input
              value={form.registration_number}
              onChange={(e) => setForm({ ...form, registration_number: e.target.value })}
              className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Headmaster Name</label>
            <input
              value={form.headmaster_name}
              onChange={(e) => setForm({ ...form, headmaster_name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Headmaster Title</label>
            <input
              value={form.headmaster_title}
              onChange={(e) => setForm({ ...form, headmaster_title: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex items-end gap-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Primary Colour</label>
              <input
                type="color"
                value={form.primary_color}
                onChange={(e) => setForm({ ...form, primary_color: e.target.value })}
                className="h-9 w-16 cursor-pointer rounded border border-slate-300"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Accent Colour</label>
              <input
                type="color"
                value={form.accent_color}
                onChange={(e) => setForm({ ...form, accent_color: e.target.value })}
                className="h-9 w-16 cursor-pointer rounded border border-slate-300"
              />
            </div>
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="mb-1 block text-xs font-semibold text-slate-700">Report Card Header</label>
            <input
              value={form.report_header}
              onChange={(e) => setForm({ ...form, report_header: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="mb-1 block text-xs font-semibold text-slate-700">Report Card Footer</label>
            <input
              value={form.report_footer}
              onChange={(e) => setForm({ ...form, report_footer: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            checked={Boolean(form.show_ambient_images)}
            onChange={(e) => setForm({ ...form, show_ambient_images: e.target.checked ? 1 : 0 })}
          />
          Display subtle educational images on Login and Overview pages
        </label>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
          >
            {saving ? 'Saving...' : 'Save School Settings'}
          </button>
        </div>
      </form>
    </div>
  );
}

// ===========================================================================
// 3. SECURITY, AUDIT LOGS, PROVIDERS & BACKUPS (IT ADMIN ONLY)
// ===========================================================================
export function SecurityBackupModule({
  initialTab = 'BACKUPS',
}: {
  initialTab?: 'AUDIT' | 'BACKUPS' | 'PROVIDERS';
}) {
  const [tab, setTab] = useState<'AUDIT' | 'BACKUPS' | 'PROVIDERS'>(initialTab);
  const [auditLogs, setAuditLogs] = useState<
    Array<{
      id: number;
      created_at: string;
      user_email: string | null;
      action: string;
      entity_type: string;
      entity_id: string | null;
      details_json: string | null;
      ip_address: string | null;
    }>
  >([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditActionFilter, setAuditActionFilter] = useState('ALL');
  const [backups, setBackups] = useState<
    Array<{
      id: number;
      filename: string;
      size_bytes: number;
      backup_type: string;
      created_by_name: string | null;
      notes: string | null;
      created_at: string;
    }>
  >([]);
  const [providers, setProviders] = useState<{
    email: { configured: boolean; host: string; port: number; from: string };
    sms: { configured: boolean; provider: string; senderId: string };
    whatsapp: { configured: boolean };
  } | null>(null);
  const [testEmailTo, setTestEmailTo] = useState('');
  const [backupNote, setBackupNote] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  async function loadAll() {
    setError(null);
    try {
      const [au, bk, pr] = await Promise.all([
        apiRequest<{ logs: typeof auditLogs }>(
          `/api/admin/audit-logs?search=${encodeURIComponent(auditSearch)}`
        ),
        apiRequest<{ backups: typeof backups }>('/api/admin/backups'),
        apiRequest<typeof providers>('/api/admin/providers-status'),
      ]);
      setAuditLogs(au.logs);
      setBackups(bk.backups);
      setProviders(pr);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load security logs or backups.');
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  const filteredAuditLogs = useMemo(() => {
    if (auditActionFilter === 'ALL') return auditLogs;
    return auditLogs.filter((l) => l.action.includes(auditActionFilter));
  }, [auditLogs, auditActionFilter]);

  function exportAuditCsv() {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [
      ['ID', 'Timestamp', 'User Email', 'Action', 'Entity Type', 'Entity ID', 'IP Address', 'Details'],
      ...filteredAuditLogs.map((l) => [
        l.id,
        l.created_at,
        l.user_email || 'Anonymous',
        l.action,
        l.entity_type,
        l.entity_id || '',
        l.ip_address || '',
        l.details_json || '',
      ]),
    ];
    const csv = rows.map((r) => r.map(esc).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mabira-audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCreateBackup() {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ filename: string }>('/api/admin/backups', {
        method: 'POST',
        body: { notes: backupNote || 'Manual IT Administrator backup' },
      });
      setBackupNote('');
      setNotice(`Backup created: ${res.filename}`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Backup failed.');
    }
  }

  async function handleRestore(filename: string) {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ message: string }>(
        `/api/admin/backups/${encodeURIComponent(filename)}/restore`,
        { method: 'POST' }
      );
      setNotice(res.message);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Restore failed.');
    }
  }

  async function handleUploadRestore(file: File) {
    setError(null);
    setNotice(null);
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await apiRequest<{ message: string }>('/api/admin/backups/upload-restore', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setNotice(res.message);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Uploaded restore failed.');
    }
  }

  async function handleTestEmail(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/admin/test-email', {
        method: 'POST',
        body: { to: testEmailTo },
      });
      setNotice(`Real SMTP test email delivered to ${testEmailTo}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'SMTP test failed.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Security, Audit Logs & Database Backups
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Monitor immutable system activity, test outbound email delivery, and manage hot SQLite backups and restoration.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(
              [
                ['BACKUPS', 'Backup & Restore'],
                ['AUDIT', 'Audit Logs'],
                ['PROVIDERS', 'Email & SMS Providers'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  tab === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">{error}</div>}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {tab === 'BACKUPS' && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex flex-1 gap-2">
              <input
                value={backupNote}
                onChange={(e) => setBackupNote(e.target.value)}
                placeholder="Backup notes (e.g. Before Form IV publication)"
                className="w-full max-w-sm rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <button
                onClick={() => void handleCreateBackup()}
                className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
              >
                <Database className="h-4 w-4" /> Create Manual Backup
              </button>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
              <Upload className="h-4 w-4" />
              Restore From .db File
              <input
                type="file"
                accept=".db"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadRestore(f);
                }}
              />
            </label>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-2">Backup File</th>
                  <th className="py-2">Type</th>
                  <th className="py-2 text-right">Size</th>
                  <th className="py-2">Notes</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {backups.map((b) => (
                  <tr key={b.id}>
                    <td className="font-mono-tabular py-2.5 text-xs font-semibold text-slate-900">
                      {b.filename}
                      <p className="font-sans font-normal text-slate-500">{b.created_at}</p>
                    </td>
                    <td className="py-2.5 text-xs font-medium text-slate-700">{b.backup_type}</td>
                    <td className="font-mono-tabular py-2.5 text-right text-xs text-slate-600">
                      {(b.size_bytes / 1024).toFixed(1)} KB
                    </td>
                    <td className="py-2.5 text-xs text-slate-600">{b.notes || '—'}</td>
                    <td className="py-2.5 text-right">
                      <div className="flex justify-end gap-2">
                        <a
                          href={`/api/admin/backups/${encodeURIComponent(b.filename)}/download`}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Download className="h-3 w-3" /> Download
                        </a>
                        <button
                          onClick={() => void handleRestore(b.filename)}
                          className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                        >
                          <RotateCcw className="h-3 w-3" /> Restore
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'AUDIT' && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-1 flex-wrap items-center gap-2">
              <Shield className="h-4 w-4 text-emerald-900" />
              <input
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void loadAll()}
                placeholder="Filter audit logs by email, action, or entity..."
                className="w-full max-w-sm rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <select
                value={auditActionFilter}
                onChange={(e) => setAuditActionFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="ALL">All Event Categories</option>
                <option value="LOGIN">Login / Auth</option>
                <option value="IT_ADMIN">IT Admin Setup / Recovery</option>
                <option value="USER_">User & Role Changes</option>
                <option value="MARKS">Marks & Moderation</option>
                <option value="EXAM">Examinations</option>
                <option value="BACKUP">Backups & Restore</option>
              </select>
              <button
                onClick={() => void loadAll()}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Search
              </button>
            </div>
            <button
              onClick={exportAuditCsv}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> Export CSV ({filteredAuditLogs.length})
            </button>
          </div>
          <div className="max-h-[520px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2">Timestamp</th>
                  <th className="py-2">User</th>
                  <th className="py-2">Action</th>
                  <th className="py-2">Entity</th>
                  <th className="py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAuditLogs.map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono-tabular py-2 text-slate-500">{l.created_at}</td>
                    <td className="py-2 font-medium text-slate-800">{l.user_email || 'Anonymous'}</td>
                    <td className="font-mono-tabular py-2 font-semibold text-emerald-900">{l.action}</td>
                    <td className="py-2 text-slate-600">
                      {l.entity_type} {l.entity_id ? `#${l.entity_id}` : ''}
                    </td>
                    <td className="font-mono-tabular py-2 text-slate-500">{l.details_json || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'PROVIDERS' && providers && (
        <div className="space-y-6 rounded-xl border border-slate-200 bg-white p-6">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Server Environment Provider Configuration</h2>
            <p className="mt-1 text-xs text-slate-600">
              Credentials stay strictly in server environment variables (`SMTP_*`, `SMS_*`, `WHATSAPP_*`) and are never exposed to browser code.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-lg border border-slate-200 p-4 text-xs">
              <p className="font-bold text-slate-900">Email (Nodemailer SMTP)</p>
              <p className="mt-1 text-slate-600">
                Status: <strong>{providers.email.configured ? 'Ready' : 'Unconfigured'}</strong>
              </p>
              <p className="mt-0.5 text-slate-500">Host: {providers.email.host || 'Not set'}</p>
              <p className="mt-0.5 text-slate-500">From: {providers.email.from}</p>
            </div>
            <div className="rounded-lg border border-slate-200 p-4 text-xs">
              <p className="font-bold text-slate-900">SMS Gateway</p>
              <p className="mt-1 text-slate-600">
                Status: <strong>{providers.sms.configured ? 'Ready' : 'Unconfigured'}</strong>
              </p>
              <p className="mt-0.5 text-slate-500">Provider: {providers.sms.provider}</p>
              <p className="mt-0.5 text-slate-500">Sender ID: {providers.sms.senderId}</p>
            </div>
            <div className="rounded-lg border border-slate-200 p-4 text-xs">
              <p className="font-bold text-slate-900">WhatsApp Cloud API</p>
              <p className="mt-1 text-slate-600">
                Status: <strong>{providers.whatsapp.configured ? 'Ready' : 'Unconfigured'}</strong>
              </p>
            </div>
          </div>

          <form onSubmit={handleTestEmail} className="flex flex-wrap items-end gap-3 border-t border-slate-200 pt-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Test Real SMTP Delivery
              </label>
              <input
                type="email"
                required
                value={testEmailTo}
                onChange={(e) => setTestEmailTo(e.target.value)}
                placeholder="recipient@example.com"
                className="w-72 rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
            >
              <Mail className="h-4 w-4" /> Send Real Test Email
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
