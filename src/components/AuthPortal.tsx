import { useEffect, useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Lock,
  Mail,
  Phone,
  Printer,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import type { ComputedStudentResult, SchoolSettings, UserProfile } from '../shared/types.ts';
import { SchoolImage } from './SchoolImage.tsx';

interface AuthPortalProps {
  school: SchoolSettings;
  hasItAdmin: boolean;
  setupCodeRequired?: boolean;
  ownerRecoveryConfigured?: boolean;
  emailConfigured?: boolean;
  onAuthenticated: (user: UserProfile) => void;
  onRefreshPublic: () => Promise<void>;
}

type AuthMode =
  | 'LOGIN'
  | 'BOOTSTRAP'
  | 'FORGOT_PASSWORD'
  | 'RESET_PASSWORD'
  | 'ADMIN_RECOVERY'
  | 'VERIFY_EMAIL'
  | 'PARENT_REPORT';

function getPasswordChecks(pw: string) {
  return [
    { label: '10+ characters', ok: pw.length >= 10 },
    { label: 'Uppercase letter', ok: /[A-Z]/.test(pw) },
    { label: 'Lowercase letter', ok: /[a-z]/.test(pw) },
    { label: 'Number (0-9)', ok: /[0-9]/.test(pw) },
    { label: 'Special symbol', ok: /[^A-Za-z0-9]/.test(pw) },
  ];
}

export function AuthPortal({
  school,
  hasItAdmin,
  setupCodeRequired = false,
  ownerRecoveryConfigured = false,
  emailConfigured = false,
  onAuthenticated,
  onRefreshPublic,
}: AuthPortalProps) {
  const [mode, setMode] = useState<AuthMode>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('parentReport')) return 'PARENT_REPORT';
    if (params.get('resetToken')) return 'RESET_PASSWORD';
    if (params.get('verifyEmailToken')) return 'VERIFY_EMAIL';
    return hasItAdmin ? 'LOGIN' : 'BOOTSTRAP';
  });

  const [urlToken] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return (
      params.get('resetToken') ||
      params.get('verifyEmailToken') ||
      params.get('parentReport') ||
      ''
    );
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.get('parentReport') && !params.get('resetToken') && !params.get('verifyEmailToken')) {
      setMode(hasItAdmin ? 'LOGIN' : 'BOOTSTRAP');
    }
  }, [hasItAdmin]);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [phone, setPhone] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Parent report portal state
  const [parentData, setParentData] = useState<{
    school: SchoolSettings;
    exam: { name: string; academic_year_name: string; start_date: string; level: string };
    studentResult: ComputedStudentResult;
    comments: {
      class_teacher_comment?: string | null;
      academic_master_comment?: string | null;
      headmaster_comment?: string | null;
      attendance_days?: number | null;
      total_school_days?: number | null;
    } | null;
  } | null>(null);

  useEffect(() => {
    if (mode === 'PARENT_REPORT' && urlToken) {
      setLoading(true);
      apiRequest<typeof parentData>(`/api/parent-portal/report/${encodeURIComponent(urlToken)}`)
        .then((res) => setParentData(res))
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : 'Unable to load report card.');
        })
        .finally(() => setLoading(false));
    }
    if (mode === 'VERIFY_EMAIL' && urlToken) {
      setLoading(true);
      apiRequest<{ message: string }>('/api/auth/verify-email', {
        method: 'POST',
        body: { token: urlToken },
      })
        .then((res) => {
          setNotice(res.message);
          window.history.replaceState({}, '', '/');
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : 'Email verification failed.');
        })
        .finally(() => setLoading(false));
    }
  }, [mode, urlToken]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ user: UserProfile; token: string }>('/api/auth/login', {
        method: 'POST',
        body: { identifier, password },
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  }

  async function handleBootstrap(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{
        created: boolean;
        user: UserProfile;
        token: string;
        message: string;
      }>('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: { fullName, email, username, phone, password, confirmPassword, setupCode },
      });
      setAuthToken(res.token);
      await onRefreshPublic();
      onAuthenticated(res.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to initialize IT Administrator.');
    } finally {
      setLoading(false);
    }
  }

  async function handleForgotPassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: { email },
      });
      setNotice(res.message);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to process reset request.');
    } finally {
      setLoading(false);
    }
  }

  async function handleAdminRecovery(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (password !== confirmPassword) {
      setError('New password and confirm password do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/admin-recovery', {
        method: 'POST',
        body: { email, username, recoveryKey, password, confirmPassword },
      });
      setNotice(res.message);
      setRecoveryKey('');
      setPassword('');
      setConfirmPassword('');
      setMode('LOGIN');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'IT Administrator account recovery failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: { token: urlToken, password },
      });
      setNotice(res.message);
      setMode('LOGIN');
      window.history.replaceState({}, '', '/');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Password reset failed.');
    } finally {
      setLoading(false);
    }
  }

  // PUBLIC PARENT REPORT VIEWER
  if (mode === 'PARENT_REPORT') {
    return (
      <div className="min-h-screen bg-slate-100 p-4 md:p-8">
        <div className="mx-auto max-w-4xl">
          <div className="no-print mb-4 flex items-center justify-between">
            <button
              onClick={() => {
                window.history.replaceState({}, '', '/');
                setMode('LOGIN');
              }}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Staff Sign In
            </button>
            {parentData && (
              <button
                onClick={() => window.print()}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800"
              >
                <Printer className="h-4 w-4" />
                Print / Save PDF
              </button>
            )}
          </div>

          {loading && (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
              Loading official student report card...
            </div>
          )}
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
              {error}
            </div>
          )}
          {parentData && (
            <div className="report-card-page rounded-xl border border-slate-300 bg-white p-8 shadow-sm">
              <div className="border-b-2 border-slate-800 pb-4 text-center">
                <p className="text-xs font-medium tracking-wide text-slate-600">
                  {parentData.school.report_header}
                </p>
                <div className="mt-3 flex items-center justify-center gap-4">
                  <SchoolImage
                    src={parentData.school.logo_url}
                    alt={parentData.school.school_name}
                    variant="crest"
                    className="h-16 w-16 rounded-lg object-contain"
                  />
                  <div>
                    <h1 className="font-serif-school text-2xl font-bold text-slate-900">
                      {parentData.school.school_name}
                    </h1>
                    <p className="text-xs text-slate-600">
                      {parentData.school.district} · {parentData.school.region} · {parentData.school.country}
                    </p>
                    <p className="mt-0.5 text-xs italic text-slate-500">"{parentData.school.motto}"</p>
                  </div>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-4 border-b border-slate-200 pb-4 text-sm md:grid-cols-4">
                <div>
                  <span className="text-xs text-slate-500">Student Name</span>
                  <p className="font-semibold text-slate-900">{parentData.studentResult.fullName}</p>
                </div>
                <div>
                  <span className="text-xs text-slate-500">Admission No.</span>
                  <p className="font-mono-tabular font-semibold text-slate-900">
                    {parentData.studentResult.admissionNumber}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-500">Class (Form)</span>
                  <p className="font-semibold text-slate-900">
                    {parentData.studentResult.className}
                    {parentData.studentResult.combinationCode
                      ? ` (${parentData.studentResult.combinationCode})`
                      : ''}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-500">Examination</span>
                  <p className="font-semibold text-slate-900">
                    {parentData.exam.name} ({parentData.exam.academic_year_name})
                  </p>
                </div>
              </div>

              <table className="mt-5 w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-300 bg-slate-50 text-left text-xs font-semibold text-slate-700">
                    <th className="px-3 py-2">Code</th>
                    <th className="px-3 py-2">Subject</th>
                    <th className="px-3 py-2 text-right">Marks</th>
                    <th className="px-3 py-2 text-center">Grade</th>
                    <th className="px-3 py-2 text-right">Position</th>
                    <th className="px-3 py-2">Remark</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {parentData.studentResult.subjects.map((sub) => (
                    <tr key={sub.subjectId}>
                      <td className="font-mono-tabular px-3 py-2 text-xs text-slate-600">{sub.subjectCode}</td>
                      <td className="px-3 py-2 font-medium text-slate-900">{sub.subjectName}</td>
                      <td className="font-mono-tabular px-3 py-2 text-right">
                        {sub.score !== null ? sub.score.toFixed(1) : '—'}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-center font-semibold">{sub.grade}</td>
                      <td className="font-mono-tabular px-3 py-2 text-right text-xs text-slate-600">
                        {sub.subjectPosition ? `${sub.subjectPosition}/${sub.subjectTotalSat}` : '—'}
                      </td>
                      <td className="px-3 py-2 text-xs text-slate-600">{sub.remark}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="mt-5 grid grid-cols-2 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm md:grid-cols-4">
                <div>
                  <span className="text-xs text-slate-500">Total / Average</span>
                  <p className="font-mono-tabular font-semibold text-slate-900">
                    {parentData.studentResult.totalMarks ?? '—'} /{' '}
                    {parentData.studentResult.averageMark !== null
                      ? `${parentData.studentResult.averageMark}%`
                      : '—'}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-500">Division & Points</span>
                  <p className="font-mono-tabular font-bold text-emerald-900">
                    Div {parentData.studentResult.division} ({parentData.studentResult.nectaPoints ?? '—'} pts)
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-500">NECTA GPA</span>
                  <p className="font-mono-tabular font-semibold text-slate-900">
                    {parentData.studentResult.nectaGpa ?? '—'}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-500">Class Position</span>
                  <p className="font-mono-tabular font-semibold text-slate-900">
                    {parentData.studentResult.positionInClass
                      ? `${parentData.studentResult.positionInClass} of ${parentData.studentResult.totalInClass}`
                      : '—'}
                  </p>
                </div>
              </div>

              <div className="mt-6 space-y-2 border-t border-slate-200 pt-4 text-xs text-slate-700">
                <p>
                  <strong>Class Teacher Comment:</strong>{' '}
                  {parentData.comments?.class_teacher_comment || 'Consistent academic effort encouraged.'}
                </p>
                <p>
                  <strong>Academic Master Comment:</strong>{' '}
                  {parentData.comments?.academic_master_comment || 'Verified official performance record.'}
                </p>
                <p>
                  <strong>Headmaster Comment:</strong>{' '}
                  {parentData.comments?.headmaster_comment || 'Approved for official academic release.'}
                </p>
              </div>
              <p className="mt-6 border-t border-slate-200 pt-3 text-center text-xs text-slate-500">
                {parentData.school.report_footer}
              </p>
            </div>
          )}
        </div>
      </div>
    );
  }

  const pwChecks = getPasswordChecks(password);

  return (
    <div className="grid min-h-screen grid-cols-1 bg-slate-50 lg:grid-cols-12">
      {/* Left Column: Mabira Secondary School Identity & Auth Form */}
      <div className="flex flex-col justify-between p-6 sm:p-10 lg:col-span-5 lg:p-12">
        <div>
          <div className="flex items-center gap-3.5">
            <SchoolImage
              src={school.logo_url}
              alt={school.school_name}
              variant="crest"
              className="h-14 w-14 rounded-lg border border-slate-200 bg-white object-contain p-1"
            />
            <div>
              <h1 className="font-serif-school text-xl font-bold tracking-tight text-slate-900">
                {school.school_name}
              </h1>
              <p className="text-xs text-slate-600">
                {school.district} · {school.region} · {school.country}
              </p>
            </div>
          </div>
          <p className="mt-3 text-xs italic text-slate-500">"{school.motto}"</p>
        </div>

        <div className="my-8 w-full max-w-md self-center">
          <div className="mb-6">
            <h2 className="text-2xl font-bold tracking-tight text-slate-900">
              {mode === 'BOOTSTRAP' && 'IT Administrator Account Setup'}
              {mode === 'LOGIN' && 'Results Management Portal'}
              {mode === 'FORGOT_PASSWORD' && 'Password Recovery'}
              {mode === 'ADMIN_RECOVERY' && 'IT Administrator Recovery'}
              {mode === 'RESET_PASSWORD' && 'Set New Password'}
              {mode === 'VERIFY_EMAIL' && 'Email Verification'}
            </h2>
            <p className="mt-1.5 text-sm text-slate-600">
              {mode === 'BOOTSTRAP' &&
                'Initialize the primary IT Administrator account for Mabira Secondary School. Once created, public setup locks permanently.'}
              {mode === 'LOGIN' &&
                'Sign in with your school email address or username and password.'}
              {mode === 'FORGOT_PASSWORD' &&
                'Request a password reset link by email, or ask the IT Administrator to reset your credentials.'}
              {mode === 'ADMIN_RECOVERY' &&
                'Verify your IT Administrator identity using the server-configured System Owner Recovery Key.'}
              {mode === 'RESET_PASSWORD' &&
                'Choose a strong password of at least 10 characters.'}
              {mode === 'VERIFY_EMAIL' &&
                'Verifying your school account email address...'}
            </p>
          </div>

          {error && (
            <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{error}</p>
            </div>
          )}

          {notice && (
            <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{notice}</p>
            </div>
          )}

          {mode === 'BOOTSTRAP' && (
            <form onSubmit={handleBootstrap} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Full Name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Kija Samson"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Email Address</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => {
                    const nextEmail = e.target.value;
                    setEmail(nextEmail);
                    if (!usernameTouched) {
                      const local = nextEmail.split('@')[0] || '';
                      setUsername(local.replace(/[^a-zA-Z0-9._-]/g, '').toLowerCase().slice(0, 32));
                    }
                  }}
                  placeholder="kijasamson1230@gmail.com"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Username</label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={40}
                    pattern="[a-zA-Z0-9._-]{3,40}"
                    value={username}
                    onChange={(e) => {
                      setUsernameTouched(true);
                      setUsername(e.target.value.toLowerCase());
                    }}
                    placeholder="kijasamson"
                    className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Phone (Optional)</label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="0769387817"
                    className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                  />
                </div>
              </div>
              {setupCodeRequired && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    System Owner Setup Code
                  </label>
                  <input
                    type="password"
                    required
                    value={setupCode}
                    onChange={(e) => setSetupCode(e.target.value)}
                    placeholder="Enter ADMIN_SETUP_CODE configured by system owner"
                    className="w-full rounded-lg border border-amber-300 bg-amber-50/40 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                  />
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                />
                {password.length > 0 && (
                  <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                    {pwChecks.map((c) => (
                      <span key={c.label} className={c.ok ? 'text-emerald-800 font-medium' : 'text-slate-400'}>
                        {c.ok ? '✓' : '○'} {c.label}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Confirm Password</label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap"
              >
                <ShieldCheck className="h-4 w-4" />
                {loading ? 'Initializing...' : 'Initialize IT Administrator'}
              </button>
            </form>
          )}

          {mode === 'LOGIN' && (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Email Address or Username
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="email or username"
                    className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-3.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                  />
                </div>
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700">Password</label>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setNotice(null);
                      setMode('FORGOT_PASSWORD');
                    }}
                    className="text-xs font-medium text-emerald-900 hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-10 pr-3.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={loading}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap"
              >
                <UserCheck className="h-4 w-4" />
                {loading ? 'Signing in...' : 'Sign In to Portal'}
              </button>
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Staff accounts are managed by the IT Administrator.</span>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setNotice(null);
                    setMode('ADMIN_RECOVERY');
                  }}
                  className="font-medium text-emerald-900 hover:underline whitespace-nowrap"
                >
                  Account Recovery
                </button>
              </div>
            </form>
          )}

          {(mode === 'FORGOT_PASSWORD' || mode === 'ADMIN_RECOVERY') && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setMode('FORGOT_PASSWORD');
                    setError(null);
                    setNotice(null);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition whitespace-nowrap ${
                    mode === 'FORGOT_PASSWORD'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Staff Email Reset
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('ADMIN_RECOVERY');
                    setError(null);
                    setNotice(null);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition whitespace-nowrap ${
                    mode === 'ADMIN_RECOVERY'
                      ? 'bg-emerald-900 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  IT Admin Recovery
                </button>
              </div>

              {mode === 'FORGOT_PASSWORD' ? (
                <form onSubmit={handleForgotPassword} className="space-y-4">
                  {!emailConfigured && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                      SMTP email delivery is not currently configured. Ask your IT Administrator to reset your password directly from User Management.
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Account Email</label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                  >
                    <KeyRound className="h-4 w-4" />
                    {loading ? 'Sending...' : 'Send Password Reset Link'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleAdminRecovery} className="space-y-3.5">
                  {!ownerRecoveryConfigured && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                      <strong>Server Recovery Key Inactive:</strong> To enable offline System Owner IT Admin recovery, configure <code className="font-mono-tabular">SYSTEM_OWNER_RECOVERY_KEY</code> (12+ chars) in server environment secrets, or use Staff Email Reset if SMTP is active.
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      IT Administrator Email Address
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="kijasamson1230@gmail.com"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      IT Administrator Username
                    </label>
                    <input
                      type="text"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value.toLowerCase())}
                      placeholder="kijasamson1230"
                      className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      System Owner Recovery Key
                    </label>
                    <input
                      type="password"
                      required
                      value={recoveryKey}
                      onChange={(e) => setRecoveryKey(e.target.value)}
                      placeholder="Enter server SYSTEM_OWNER_RECOVERY_KEY"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">New Password</label>
                      <input
                        type="password"
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Confirm Password</label>
                      <input
                        type="password"
                        required
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    {loading ? 'Verifying & Recovering...' : 'Verify Key & Recover IT Admin'}
                  </button>
                </form>
              )}

              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setMode('LOGIN');
                }}
                className="w-full text-center text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Back to Sign In
              </button>
            </div>
          )}

          {mode === 'RESET_PASSWORD' && (
            <form onSubmit={handleResetPassword} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  New Strong Password
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Confirm Password</label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-800/20"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                {loading ? 'Saving...' : 'Update Password'}
              </button>
            </form>
          )}

          {mode === 'VERIFY_EMAIL' && (
            <div className="space-y-4">
              {loading && (
                <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-600">
                  Validating verification token...
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  window.history.replaceState({}, '', '/');
                  setMode('LOGIN');
                }}
                className="w-full rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
              >
                Continue to Sign In
              </button>
            </div>
          )}
        </div>

        <div className="border-t border-slate-200 pt-4 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1">
              <Mail className="h-3.5 w-3.5" />
              {school.email}
            </span>
            <span className="inline-flex items-center gap-1 font-mono-tabular">
              <Phone className="h-3.5 w-3.5" />
              {school.phone_primary} / {school.phone_secondary}
            </span>
          </div>
          <p className="mt-1">
            © {new Date().getFullYear()} {school.school_name} · {school.district}
          </p>
        </div>
      </div>

      {/* Right Column: Kagera Campus Photography + Subtle Floating Educational Inset */}
      <div className="relative hidden overflow-hidden bg-emerald-950 lg:col-span-7 lg:block">
        {school.show_ambient_images ? (
          <SchoolImage
            src={school.hero_image_url}
            alt="Mabira Secondary School Campus in Kagera Region"
            className="h-full w-full object-cover opacity-85"
          />
        ) : (
          <div className="h-full w-full bg-gradient-to-br from-emerald-950 via-emerald-900 to-slate-900" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/35 to-emerald-950/40" />

        {Boolean(school.show_ambient_images && school.study_image_url) && (
          <motion.div
            animate={{ y: [0, -8, 0] }}
            transition={{ duration: 6, repeat: Infinity, ease: 'easeInOut' }}
            className="animate-float-gentle absolute right-10 top-10 w-64 overflow-hidden rounded-xl border border-white/20 bg-slate-900/70 shadow-2xl backdrop-blur-sm"
          >
            <SchoolImage
              src={school.study_image_url}
              alt="Academic study and laboratory preparation"
              className="h-36 w-full object-cover"
            />
            <div className="p-3 text-xs text-slate-100">
              <p className="font-semibold">O-Level & A-Level Records</p>
              <p className="mt-0.5 text-slate-300">
                Forms I–VI · TIE Curriculum & NECTA-style grading
              </p>
            </div>
          </motion.div>
        )}

        <div className="absolute bottom-10 left-10 right-10 max-w-2xl text-white">
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-300">
            {school.district} · {school.region}
          </p>
          <h2 className="font-serif-school mt-2 text-3xl font-bold leading-tight text-balance">
            Accurate Examination Grading, Division Analysis & Official Student Reports
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-slate-200">
            Unified academic administration supporting Ordinary Level (Forms I–IV) and Advanced Level (Forms V–VI) subject combinations, role-verified marks entry, Headmaster approval workflows, and parent result notifications.
          </p>
        </div>
      </div>
    </div>
  );
}
