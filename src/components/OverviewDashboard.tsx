import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, Award, BookOpen, CheckCircle2, Download, FileSpreadsheet, Users } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import {
  downloadCsv,
  downloadElementsAsPdf,
  downloadExcelWorkbook,
  sanitizeFilename,
} from '../lib/downloadHelpers.ts';
import type {
  ClassAnalyticsSummary,
  ComputedStudentResult,
  SchoolSettings,
  SubjectAnalytics,
  TopStudentRankings,
  UserProfile,
} from '../shared/types.ts';
import { SchoolImage } from './SchoolImage.tsx';

interface OverviewDashboardProps {
  user: UserProfile;
  school: SchoolSettings;
  onNavigate: (tab: string) => void;
}

interface AcademicOverview {
  years: Array<{ id: number; name: string; is_current: number }>;
  classes: Array<{
    id: number;
    form_level: number;
    level: string;
    name: string;
    stream: string;
    academic_year_id: number;
  }>;
  subjects: Array<{ id: number; code: string; name: string }>;
  teachers: Array<{ id: number; full_name: string }>;
}

interface ExamListItem {
  id: number;
  name: string;
  exam_type: string;
  level: 'O_LEVEL' | 'A_LEVEL';
  academic_year_id: number;
  academic_year_name: string;
  status: string;
  marks_entry_open: number;
}

export function OverviewDashboard({ user, school, onNavigate }: OverviewDashboardProps) {
  const [academic, setAcademic] = useState<AcademicOverview | null>(null);
  const [exams, setExams] = useState<ExamListItem[]>([]);
  const [selectedYearId, setSelectedYearId] = useState<number | ''>('');
  const [selectedExamId, setSelectedExamId] = useState<number | ''>('');
  const [selectedClassId, setSelectedClassId] = useState<number | ''>('');
  const [selectedGender, setSelectedGender] = useState<'ALL' | 'M' | 'F'>('ALL');
  const [selectedSubjectId, setSelectedSubjectId] = useState<number | ''>('');

  const [studentCount, setStudentCount] = useState(0);
  const [topTab, setTopTab] = useState<'OVERALL' | 'BOYS' | 'GIRLS'>('OVERALL');
  const [examData, setExamData] = useState<{
    exam: ExamListItem;
    results: ComputedStudentResult[];
    subjectAnalytics: SubjectAnalytics[];
    summary: ClassAnalyticsSummary;
    topRankings?: TopStudentRankings;
  } | null>(null);
  const [practicalComparison, setPracticalComparison] = useState<
    Array<{ subjectCode: string; subjectName: string; theoryMean: number | null; practicalMean: number | null }>
  >([]);
  const [historical, setHistorical] = useState<
    Array<{ label: string; meanAverage: number | null; passRate: number | null }>
  >([]);
  const [missingCount, setMissingCount] = useState<number>(0);
  const [missingPracticalCount, setMissingPracticalCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const dashboardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    Promise.all([
      apiRequest<AcademicOverview>('/api/academic/overview'),
      apiRequest<{ examinations: ExamListItem[] }>('/api/examinations'),
      apiRequest<{ students: Array<{ id: number }> }>('/api/students'),
    ])
      .then(([acad, exRes, stRes]) => {
        setAcademic(acad);
        setExams(exRes.examinations);
        setStudentCount(stRes.students.length);
        const currentYear = acad.years.find((y) => y.is_current) || acad.years[0];
        if (currentYear) setSelectedYearId(currentYear.id);
        if (exRes.examinations.length > 0) {
          setSelectedExamId(exRes.examinations[0].id);
        }
      })
      .catch((err: unknown) => {
        setLoadError(err instanceof Error ? err.message : 'Unable to load dashboard overview.');
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!selectedExamId) {
      setExamData(null);
      return;
    }
    const qs = new URLSearchParams();
    if (selectedClassId) qs.set('classId', String(selectedClassId));
    if (selectedGender !== 'ALL') qs.set('gender', selectedGender);

    apiRequest<{
      exam: ExamListItem;
      results: ComputedStudentResult[];
      subjectAnalytics: SubjectAnalytics[];
      summary: ClassAnalyticsSummary;
      topRankings?: TopStudentRankings;
    }>(`/api/examinations/${selectedExamId}/results?${qs.toString()}`)
      .then((res) => {
        setExamData(res);
        return Promise.all([
          apiRequest<{ totalMissing: number; missingPracticalCount?: number }>(
            `/api/examinations/${selectedExamId}/missing-marks`
          ),
          apiRequest<{ series: Array<{ label: string; meanAverage: number | null; passRate: number | null }> }>(
            `/api/analytics/historical?level=${res.exam.level}`
          ),
          apiRequest<{
            theoryVsPracticalComparison: Array<{
              subjectCode: string;
              subjectName: string;
              theoryMean: number | null;
              practicalMean: number | null;
            }>;
          }>(`/api/examinations/${selectedExamId}/practical-reports?${qs.toString()}`).catch(() => ({
            theoryVsPracticalComparison: [],
          })),
        ]);
      })
      .then(([miss, hist, prac]) => {
        setMissingCount(miss.totalMissing);
        setMissingPracticalCount(miss.missingPracticalCount ?? 0);
        setHistorical(hist.series);
        setPracticalComparison(
          prac.theoryVsPracticalComparison.filter(
            (p) => p.theoryMean !== null || p.practicalMean !== null
          )
        );
      })
      .catch(() => {});
  }, [selectedExamId, selectedClassId, selectedGender]);

  const filteredExams = exams.filter((e) => (!selectedYearId ? true : e.academic_year_id === selectedYearId));
  const filteredClasses =
    academic?.classes.filter(
      (c) =>
        (!selectedYearId || c.academic_year_id === selectedYearId) &&
        (!examData?.exam.level || c.level === examData.exam.level)
    ) ?? [];

  const divisionChartData = examData
    ? [
        { name: 'Div I', count: examData.summary.divisionCounts.I, fill: '#064e3b' },
        { name: 'Div II', count: examData.summary.divisionCounts.II, fill: '#047857' },
        { name: 'Div III', count: examData.summary.divisionCounts.III, fill: '#d97706' },
        { name: 'Div IV', count: examData.summary.divisionCounts.IV, fill: '#64748b' },
        { name: 'Div 0', count: examData.summary.divisionCounts['0'], fill: '#dc2626' },
        { name: 'INC', count: examData.summary.divisionCounts.INC, fill: '#94a3b8' },
      ]
    : [];

  const genderChartData = examData
    ? [
        {
          metric: 'Pass Rate (%)',
          Boys: examData.summary.genderBreakdown.M.passRate ?? 0,
          Girls: examData.summary.genderBreakdown.F.passRate ?? 0,
        },
        {
          metric: 'Mean Average (%)',
          Boys: examData.summary.genderBreakdown.M.meanAverage ?? 0,
          Girls: examData.summary.genderBreakdown.F.meanAverage ?? 0,
        },
      ]
    : [];

  const subjectChartData = (examData?.subjectAnalytics ?? [])
    .filter((s) => !selectedSubjectId || s.subjectId === selectedSubjectId)
    .slice(0, 10)
    .map((s) => ({
      code: s.subjectCode,
      meanScore: s.meanScore ?? 0,
      passRate: s.passRate ?? 0,
    }));

  const pendingApprovals = exams.filter((e) => e.status === 'SUBMITTED_FOR_APPROVAL');
  const gradedAll = (examData?.results ?? []).filter(
    (r) => r.division !== 'INC' && r.division !== 'ABS'
  );
  const topOverall10 = examData?.topRankings?.overallTop10 ?? gradedAll.slice(0, 10);
  const topBoys10 =
    examData?.topRankings?.boysTop10 ?? gradedAll.filter((r) => r.gender === 'M').slice(0, 10);
  const topGirls10 =
    examData?.topRankings?.girlsTop10 ?? gradedAll.filter((r) => r.gender === 'F').slice(0, 10);
  const activeTop10 =
    topTab === 'BOYS' ? topBoys10 : topTab === 'GIRLS' ? topGirls10 : topOverall10;
  const topSubjects = [...(examData?.subjectAnalytics ?? [])]
    .filter((s) => s.rank !== null)
    .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999))
    .slice(0, 5);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-28 animate-pulse rounded-xl bg-slate-200" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-slate-200" />
          ))}
        </div>
      </div>
    );
  }

  function handleDownloadAnalyticsCsv() {
    if (!examData || examData.results.length === 0) return;
    const headers = [
      'Form Rank',
      'Admission No',
      'Student Name',
      'Gender',
      'Class (Form)',
      'Total Marks',
      'Average (%)',
      'Division',
      'Points',
      'NECTA GPA',
    ];
    const rows = examData.results.map((r) => [
      r.positionInClass ?? '',
      r.admissionNumber,
      r.fullName,
      r.gender,
      r.className,
      r.totalMarks ?? '',
      r.averageMark !== null ? `${r.averageMark}%` : '',
      r.division,
      r.nectaPoints ?? '',
      r.nectaGpa ?? '',
    ]);
    downloadCsv(headers, rows, sanitizeFilename(`Mabira_Analytics_${examData.exam.name}`));
  }

  async function handleDownloadTop10Excel() {
    if (!examData) return;
    const toRows = (list: ComputedStudentResult[]) =>
      list.map((r, idx) => [
        idx + 1,
        r.admissionNumber,
        r.fullName,
        r.gender,
        r.className,
        r.averageMark !== null ? `${r.averageMark}%` : '',
        r.division,
        r.nectaPoints ?? '',
        r.nectaGpa ?? '',
      ]);
    const headers = ['Pos', 'Admission No', 'Student Name', 'Gender', 'Form', 'Average', 'Div', 'Points', 'GPA'];
    await downloadExcelWorkbook(
      [
        { name: 'Top 10 Overall', headers, rows: toRows(topOverall10) },
        { name: 'Top 10 Boys', headers, rows: toRows(topBoys10) },
        { name: 'Top 10 Girls', headers, rows: toRows(topGirls10) },
      ],
      sanitizeFilename(`Mabira_Top10_Rankings_${examData.exam.name}`)
    );
  }

  async function handleDownloadAnalyticsPdf() {
    if (!dashboardRef.current) return;
    setDownloadingPdf(true);
    try {
      await downloadElementsAsPdf(
        [dashboardRef.current],
        sanitizeFilename(`Mabira_Dashboard_${examData?.exam.name || 'Overview'}`),
        'landscape'
      );
    } finally {
      setDownloadingPdf(false);
    }
  }

  return (
    <div ref={dashboardRef} className="space-y-6">
      {/* Institutional Banner with optional subtle animated campus image */}
      <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <p className="text-xs font-medium text-slate-500">
              {school.district} · {school.region} · Roles: {user.roles.join(', ')}
            </p>
            <h1 className="font-serif-school mt-1 text-2xl font-bold text-slate-900">
              Academic Performance & Examination Overview
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Welcome back, {user.full_name}. Review examination progress, division distributions, and subject analytics.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {examData && (
              <div className="no-print flex flex-wrap items-center gap-2">
                <button
                  onClick={() => void handleDownloadAnalyticsPdf()}
                  disabled={downloadingPdf}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  {downloadingPdf ? 'Exporting PDF...' : 'Download Analytics PDF'}
                </button>
                <button
                  onClick={handleDownloadAnalyticsCsv}
                  disabled={examData.results.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-900 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Excel / CSV
                </button>
              </div>
            )}
            {Boolean(school.show_ambient_images && school.hero_image_url) && (
              <motion.div
                animate={{ y: [0, -3, 0] }}
                transition={{ duration: 7, repeat: Infinity, ease: 'easeInOut' }}
                className="animate-float-slow hidden h-20 w-44 shrink-0 overflow-hidden rounded-lg border border-slate-200 md:block"
              >
                <SchoolImage
                  src={school.hero_image_url}
                  alt={school.school_name}
                  className="h-full w-full object-cover"
                />
              </motion.div>
            )}
          </div>
        </div>

        {/* Global Filters */}
        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Academic Year</label>
            <select
              value={selectedYearId}
              onChange={(e) => {
                setSelectedYearId(e.target.value ? Number(e.target.value) : '');
                setSelectedClassId('');
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              <option value="">All Academic Years</option>
              {academic?.years.map((y) => (
                <option key={y.id} value={y.id}>
                  {y.name} {y.is_current ? '(Current)' : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Examination</label>
            <select
              value={selectedExamId}
              onChange={(e) => setSelectedExamId(e.target.value ? Number(e.target.value) : '')}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              <option value="">Select Examination</option>
              {filteredExams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.name} ({ex.level === 'O_LEVEL' ? 'O-Level' : 'A-Level'})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Class (Form)</label>
            <select
              value={selectedClassId}
              onChange={(e) => setSelectedClassId(e.target.value ? Number(e.target.value) : '')}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              <option value="">All Forms</option>
              {filteredClasses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Subject Focus</label>
            <select
              value={selectedSubjectId}
              onChange={(e) => setSelectedSubjectId(e.target.value ? Number(e.target.value) : '')}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              <option value="">All Exam Subjects</option>
              {academic?.subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} · {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Gender</label>
            <select
              value={selectedGender}
              onChange={(e) => setSelectedGender(e.target.value as 'ALL' | 'M' | 'F')}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              <option value="ALL">All Students</option>
              <option value="M">Boys Only</option>
              <option value="F">Girls Only</option>
            </select>
          </div>
        </div>
      </div>

      {loadError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          {loadError}
        </div>
      )}

      {/* Pending Headmaster Approval Alert */}
      {pendingApprovals.length > 0 &&
        (user.roles.includes('HEADMASTER') || user.roles.includes('IT_ADMIN')) && (
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
              <div>
                <p className="text-sm font-semibold text-amber-950">
                  {pendingApprovals.length} Examination(s) Awaiting Headmaster Approval
                </p>
                <p className="text-xs text-amber-800">
                  {pendingApprovals.map((p) => p.name).join(', ')}
                </p>
              </div>
            </div>
            <button
              onClick={() => onNavigate('examinations')}
              className="shrink-0 rounded-lg bg-amber-700 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-800"
            >
              Review & Approve
            </button>
          </div>
        )}

      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Registered Students</span>
            <Users className="h-4 w-4 text-emerald-800" />
          </div>
          <p className="font-mono-tabular mt-2 text-3xl font-bold text-slate-900">{studentCount}</p>
          <p className="mt-1 text-xs text-slate-500">
            {academic?.classes.length ?? 0} Classes · {academic?.teachers.length ?? 0} Staff ·{' '}
            {academic?.subjects.length ?? 0} Subjects
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Cohort Pass Rate</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-700" />
          </div>
          <p className="font-mono-tabular mt-2 text-3xl font-bold text-slate-900">
            {examData?.summary.passRate !== null && examData?.summary.passRate !== undefined
              ? `${examData.summary.passRate}%`
              : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Div I–IV out of {examData?.summary.totalSat ?? 0} graded candidates
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Mean Average / School GPA</span>
            <Award className="h-4 w-4 text-amber-700" />
          </div>
          <p className="font-mono-tabular mt-2 text-3xl font-bold text-slate-900">
            {examData?.summary.meanAverage !== null && examData?.summary.meanAverage !== undefined
              ? `${examData.summary.meanAverage}%`
              : '—'}
          </p>
          <p className="font-mono-tabular mt-1 text-xs text-slate-500">
            NECTA GPA: {examData?.summary.schoolGpa ?? '—'} (lower is better)
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Missing / Incomplete Marks</span>
            <BookOpen className="h-4 w-4 text-slate-600" />
          </div>
          <p className="font-mono-tabular mt-2 text-3xl font-bold text-slate-900">
            {selectedExamId ? missingCount : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {selectedExamId && missingPracticalCount > 0
              ? `${missingPracticalCount} Practical · ${examData ? examData.exam.status.replace(/_/g, ' ') : ''}`
              : examData
                ? `Exam Status: ${examData.exam.status.replace(/_/g, ' ')}`
                : 'Create an examination to track'}
          </p>
        </div>
      </div>

      {!selectedExamId || !examData ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <h3 className="text-base font-semibold text-slate-900">No Examination Selected Yet</h3>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-600">
            Register students and create an examination to unlock NECTA division analytics, rankings, and printable report cards.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              onClick={() => onNavigate('students')}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Manage Students
            </button>
            <button
              onClick={() => onNavigate('examinations')}
              className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
            >
              Create Examination
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Charts Grid */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900">
                Division Distribution · {examData.exam.name}
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Candidate breakdown across Divisions I–IV, Division 0, and Incomplete
              </p>
              <div className="mt-4 h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={divisionChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Bar dataKey="count" name="Candidates" radius={[6, 6, 0, 0]}>
                      {divisionChartData.map((entry) => (
                        <Cell key={entry.name} fill={entry.fill} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900">
                Boys vs Girls Performance Comparison
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Boys ({examData.summary.genderBreakdown.M.count}) vs Girls (
                {examData.summary.genderBreakdown.F.count})
              </p>
              <div className="mt-4 h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={genderChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="metric" tick={{ fontSize: 12 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="Boys" fill="#064e3b" radius={[6, 6, 0, 0]} />
                    <Bar dataKey="Girls" fill="#b45309" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900">Subject Mean Score & Pass Rate</h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Comparison across registered examination subjects
              </p>
              <div className="mt-4 h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={subjectChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="code" tick={{ fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="meanScore" name="Mean Score" fill="#0f766e" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="passRate" name="Pass Rate %" fill="#d97706" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900">
                Historical Examination Trend ({examData.exam.level === 'O_LEVEL' ? 'O-Level' : 'A-Level'})
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Multi-examination progression preserved across academic years
              </p>
              <div className="mt-4 h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={historical}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Legend />
                    <Line
                      type="monotone"
                      dataKey="meanAverage"
                      name="Mean Average %"
                      stroke="#064e3b"
                      strokeWidth={2}
                    />
                    <Line
                      type="monotone"
                      dataKey="passRate"
                      name="Pass Rate %"
                      stroke="#b45309"
                      strokeWidth={2}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Top 10 Performers (Overall / Boys / Girls) & Top Subjects + Theory vs Practical */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                <h3 className="text-sm font-semibold text-slate-900">
                  Top 10 Performers ({topTab === 'OVERALL' ? 'Overall' : topTab === 'BOYS' ? 'Boys' : 'Girls'})
                </h3>
                <div className="no-print flex flex-wrap items-center gap-1.5">
                  <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 text-xs">
                    {(
                      [
                        ['OVERALL', 'Overall'],
                        ['BOYS', 'Boys'],
                        ['GIRLS', 'Girls'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        onClick={() => setTopTab(k)}
                        className={`rounded-md px-2 py-1 font-semibold ${
                          topTab === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDownloadTop10Excel()}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <FileSpreadsheet className="h-3 w-3 text-emerald-800" />
                    Top 10 Excel
                  </button>
                </div>
              </div>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500">
                      <th className="py-2">Pos</th>
                      <th className="py-2">Student</th>
                      <th className="py-2">Class</th>
                      <th className="py-2 text-right">Avg</th>
                      <th className="py-2 text-right">Div / Pts</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeTop10.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-4 text-center text-xs text-slate-500">
                          No graded candidates yet.
                        </td>
                      </tr>
                    ) : (
                      activeTop10.map((st, idx) => (
                        <tr key={st.studentId}>
                          <td className="font-mono-tabular py-2 font-semibold text-slate-700">
                            {idx + 1}
                          </td>
                          <td className="py-2">
                            <p className="font-medium text-slate-900">{st.fullName}</p>
                            <p className="font-mono-tabular text-xs text-slate-500">
                              {st.admissionNumber} · {st.gender}
                            </p>
                          </td>
                          <td className="py-2 text-xs text-slate-600">{st.className}</td>
                          <td className="font-mono-tabular py-2 text-right">
                            {st.averageMark !== null ? `${st.averageMark}%` : '—'}
                          </td>
                          <td className="font-mono-tabular py-2 text-right font-semibold text-emerald-900">
                            Div {st.division} ({st.nectaPoints})
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-6">
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-semibold text-slate-900">Top-Performing Subjects</h3>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs text-slate-500">
                        <th className="py-2">Rank</th>
                        <th className="py-2">Subject</th>
                        <th className="py-2 text-right">Sat</th>
                        <th className="py-2 text-right">Mean</th>
                        <th className="py-2 text-right">GPA</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {topSubjects.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-4 text-center text-xs text-slate-500">
                            No subject statistics yet.
                          </td>
                        </tr>
                      ) : (
                        topSubjects.map((sub) => (
                          <tr key={sub.subjectId}>
                            <td className="font-mono-tabular py-2 font-semibold text-slate-700">
                              #{sub.rank}
                            </td>
                            <td className="py-2">
                              <span className="font-medium text-slate-900">{sub.subjectName}</span>
                              <span className="ml-1.5 font-mono-tabular text-xs text-slate-500">
                                ({sub.subjectCode})
                              </span>
                            </td>
                            <td className="font-mono-tabular py-2 text-right">{sub.sat}</td>
                            <td className="font-mono-tabular py-2 text-right">
                              {sub.meanScore !== null ? `${sub.meanScore}%` : '—'}
                            </td>
                            <td className="font-mono-tabular py-2 text-right font-semibold text-emerald-900">
                              {sub.subjectGpa ?? '—'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {practicalComparison.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Theory vs Practical Subject Mean (%)
                  </h3>
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-1.5">Subject</th>
                          <th className="py-1.5 text-right">Theory %</th>
                          <th className="py-1.5 text-right">Practical %</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {practicalComparison.map((p) => (
                          <tr key={p.subjectCode}>
                            <td className="py-1.5 font-medium text-slate-900">
                              <span className="font-mono-tabular">{p.subjectCode}</span> · {p.subjectName}
                            </td>
                            <td className="font-mono-tabular py-1.5 text-right">
                              {p.theoryMean !== null ? `${p.theoryMean}%` : '—'}
                            </td>
                            <td className="font-mono-tabular py-1.5 text-right font-semibold text-emerald-900">
                              {p.practicalMean !== null ? `${p.practicalMean}%` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
