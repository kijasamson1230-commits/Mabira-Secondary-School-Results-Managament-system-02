import { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BarChart3,
  Bell,
  BookOpen,
  CalendarDays,
  ClipboardEdit,
  FileSpreadsheet,
  GraduationCap,
  LogOut,
  Menu,
  Palette,
  ShieldAlert,
  ShieldCheck,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { apiRequest, setAuthToken } from './lib/api.ts';
import type { SchoolSettings, UserProfile } from './shared/types.ts';
import { AuthPortal } from './components/AuthPortal.tsx';
import { OverviewDashboard } from './components/OverviewDashboard.tsx';
import { StudentsModule } from './components/StudentsModule.tsx';
import { AcademicModule } from './components/AcademicModule.tsx';
import { TimetableModule } from './components/TimetableModule.tsx';
import { ExaminationsModule } from './components/ExaminationsModule.tsx';
import { MarksEntryModule } from './components/MarksEntryModule.tsx';
import { ReportCardsModule } from './components/ReportCardsModule.tsx';
import { CertificatesModule } from './components/CertificatesModule.tsx';
import { ParentNotificationsModule } from './components/ParentNotificationsModule.tsx';
import {
  SchoolIdentityModule,
  SecurityBackupModule,
  UsersManagementModule,
} from './components/AdminModules.tsx';
import { SchoolImage } from './components/SchoolImage.tsx';

export default function App() {
  const [school, setSchool] = useState<SchoolSettings | null>(null);
  const [hasItAdmin, setHasItAdmin] = useState(true);
  const [setupCodeRequired, setSetupCodeRequired] = useState(false);
  const [ownerRecoveryConfigured, setOwnerRecoveryConfigured] = useState(false);
  const [emailConfigured, setEmailConfigured] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [activeTab, setActiveTab] = useState('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  async function refreshPublic() {
    const pub = await apiRequest<{
      school: SchoolSettings;
      hasItAdmin: boolean;
      setupCodeRequired?: boolean;
      ownerRecoveryConfigured?: boolean;
      emailConfigured?: boolean;
    }>('/api/school/public');
    setSchool(pub.school);
    setHasItAdmin(pub.hasItAdmin);
    setSetupCodeRequired(Boolean(pub.setupCodeRequired));
    setOwnerRecoveryConfigured(Boolean(pub.ownerRecoveryConfigured));
    setEmailConfigured(Boolean(pub.emailConfigured));
    document.documentElement.style.setProperty('--school-primary', pub.school.primary_color);
    document.documentElement.style.setProperty('--school-accent', pub.school.accent_color);
  }

  useEffect(() => {
    Promise.all([
      refreshPublic(),
      apiRequest<{ user: UserProfile }>('/api/auth/me').catch(() => null),
    ])
      .then(([, me]) => {
        if (me?.user) setUser(me.user);
      })
      .catch(() => {})
      .finally(() => setBooting(false));
  }, []);

  const navItems = useMemo(() => {
    if (!user) return [];
    const isItAdmin = user.roles.includes('IT_ADMIN');
    const hasPerm = (p: string) => isItAdmin || user.permissions.includes(p);

    return [
      {
        id: 'overview',
        label: 'Dashboard & Analytics',
        icon: BarChart3,
        visible: hasPerm('analytics.view_school'),
      },
      {
        id: 'it-admin',
        label: 'IT Admin Dashboard',
        icon: ShieldCheck,
        visible: isItAdmin || hasPerm('users.manage'),
      },
      {
        id: 'students',
        label: 'Students & Guardians',
        icon: GraduationCap,
        visible:
          hasPerm('academic.students.manage') ||
          hasPerm('analytics.view_school') ||
          hasPerm('parents.manage'),
      },
      {
        id: 'academic',
        label: 'Classes & Combinations',
        icon: BookOpen,
        visible:
          hasPerm('academic.classes.manage') ||
          hasPerm('academic.subjects.manage') ||
          hasPerm('academic.combinations.manage') ||
          hasPerm('academic.teachers.assign'),
      },
      {
        id: 'timetable',
        label: 'Teaching Timetable',
        icon: CalendarDays,
        visible: hasPerm('academic.timetable.manage') || hasPerm('timetable.view'),
      },
      {
        id: 'examinations',
        label: 'Exams & NECTA Rules',
        icon: Award,
        visible:
          hasPerm('exams.create') ||
          hasPerm('exams.approve_reject') ||
          hasPerm('exams.marks.verify') ||
          hasPerm('analytics.view_school'),
      },
      {
        id: 'marks',
        label: 'Marks Entry & Audit',
        icon: ClipboardEdit,
        visible:
          hasPerm('exams.marks.entry_assigned') ||
          hasPerm('exams.marks.entry_all') ||
          hasPerm('exams.marks.verify'),
      },
      {
        id: 'reports',
        label: 'Report Cards & Broadsheet',
        icon: FileSpreadsheet,
        visible: hasPerm('reports.view_all') || hasPerm('reports.generate'),
      },
      {
        id: 'certificates',
        label: 'Merit Certificates',
        icon: Trophy,
        visible:
          hasPerm('certificates.view') ||
          hasPerm('reports.view_all') ||
          hasPerm('reports.generate'),
      },
      {
        id: 'notifications',
        label: 'Parent Notifications',
        icon: Bell,
        visible: hasPerm('parents.notify') || hasPerm('parents.manage'),
      },
      {
        id: 'users',
        label: 'Users & Multi-Role Access',
        icon: Users,
        visible: hasPerm('users.manage'),
      },
      {
        id: 'identity',
        label: 'School Logo & Identity',
        icon: Palette,
        visible: hasPerm('system.settings.manage') || hasPerm('system.media.manage'),
      },
      {
        id: 'security',
        label: 'Audit Logs & Backups',
        icon: ShieldAlert,
        visible: hasPerm('system.audit.view') || hasPerm('system.backups.manage'),
      },
    ].filter((item) => item.visible);
  }, [user]);

  useEffect(() => {
    if (navItems.length > 0 && !navItems.some((item) => item.id === activeTab)) {
      setActiveTab(navItems[0].id);
    }
  }, [navItems, activeTab]);

  async function handleLogout() {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setAuthToken(null);
    setUser(null);
    setActiveTab('overview');
  }

  if (booting || !school) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600">
        Loading Mabira Secondary School Results Management System...
      </div>
    );
  }

  const params = new URLSearchParams(window.location.search);
  const hasPortalLink =
    params.has('parentReport') ||
    params.has('resetToken') ||
    params.has('verifyEmailToken');

  if (!user || hasPortalLink) {
    return (
      <AuthPortal
        school={school}
        hasItAdmin={hasItAdmin}
        setupCodeRequired={setupCodeRequired}
        ownerRecoveryConfigured={ownerRecoveryConfigured}
        emailConfigured={emailConfigured}
        onAuthenticated={(u) => setUser(u)}
        onRefreshPublic={refreshPublic}
      />
    );
  }

  const visibleIds = new Set(navItems.map((n) => n.id));
  const effectiveTab = visibleIds.has(activeTab) ? activeTab : navItems[0]?.id || 'marks';

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden w-68 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="border-b border-slate-200 p-5">
          <div className="flex items-center gap-3">
            <SchoolImage
              src={school.logo_url}
              alt={school.school_name}
              variant="crest"
              className="h-11 w-11 shrink-0 rounded-lg border border-slate-200 object-contain p-0.5"
            />
            <div className="min-w-0">
              <p className="truncate font-serif-school text-sm font-bold text-slate-900">
                {school.school_name}
              </p>
              <p className="truncate text-xs text-slate-500">{school.district}</p>
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = effectiveTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-emerald-950 text-white'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4">
          <p className="truncate text-xs font-semibold text-slate-900">{user.full_name}</p>
          <p className="truncate text-[11px] text-slate-500">{user.roles.join(' · ')}</p>
          <button
            onClick={() => void handleLogout()}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar (Clean 3-Zone Contract) */}
        <header className="no-print sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 py-3 lg:px-8">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="rounded-lg border border-slate-200 p-2 text-slate-700 lg:hidden"
              aria-label="Toggle navigation"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
            <span className="font-serif-school text-base font-bold text-slate-900 whitespace-nowrap">
              {navItems.find((n) => n.id === effectiveTab)?.label || school.school_name}
            </span>
          </div>

          <div className="hidden text-xs font-medium text-slate-500 md:block whitespace-nowrap">
            {school.school_name} · {school.region}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={() => void handleLogout()}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 lg:hidden whitespace-nowrap"
            >
              Sign Out
            </button>
          </div>
        </header>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="no-print border-b border-slate-200 bg-white p-3 lg:hidden">
            <div className="space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium ${
                      effectiveTab === item.id ? 'bg-emerald-950 text-white' : 'text-slate-700'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 md:p-6 lg:p-8">
          {effectiveTab === 'overview' && visibleIds.has('overview') && (
            <OverviewDashboard user={user} school={school} onNavigate={setActiveTab} />
          )}
          {effectiveTab === 'it-admin' && visibleIds.has('it-admin') && (
            <UsersManagementModule initialTab="DASHBOARD" onNavigateApp={setActiveTab} />
          )}
          {effectiveTab === 'students' && visibleIds.has('students') && <StudentsModule user={user} />}
          {effectiveTab === 'academic' && visibleIds.has('academic') && <AcademicModule user={user} />}
          {effectiveTab === 'timetable' && visibleIds.has('timetable') && (
            <TimetableModule user={user} school={school} />
          )}
          {effectiveTab === 'examinations' && visibleIds.has('examinations') && (
            <ExaminationsModule user={user} />
          )}
          {effectiveTab === 'marks' && visibleIds.has('marks') && <MarksEntryModule user={user} />}
          {effectiveTab === 'reports' && visibleIds.has('reports') && (
            <ReportCardsModule user={user} school={school} />
          )}
          {effectiveTab === 'certificates' && visibleIds.has('certificates') && (
            <CertificatesModule
              user={user}
              school={school}
              onSchoolUpdated={(s) => setSchool(s)}
            />
          )}
          {effectiveTab === 'notifications' && visibleIds.has('notifications') && (
            <ParentNotificationsModule />
          )}
          {effectiveTab === 'users' && visibleIds.has('users') && (
            <UsersManagementModule initialTab="USERS" onNavigateApp={setActiveTab} />
          )}
          {effectiveTab === 'identity' && visibleIds.has('identity') && (
            <SchoolIdentityModule school={school} onUpdated={(s) => setSchool(s)} />
          )}
          {effectiveTab === 'security' && visibleIds.has('security') && <SecurityBackupModule />}
        </main>
      </div>
    </div>
  );
}
