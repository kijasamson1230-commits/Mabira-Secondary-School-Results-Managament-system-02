import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FileImage,
  FileSpreadsheet,
  FlaskConical,
  Printer,
  Save,
  TableProperties,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import {
  downloadCsv,
  downloadElementAsPng,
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

interface ReportCardItem extends ComputedStudentResult {
  comments: {
    class_teacher_comment: string | null;
    academic_master_comment: string | null;
    headmaster_comment: string | null;
    attendance_days: number | null;
    total_school_days: number | null;
  } | null;
}

interface ExamMeta {
  id: number;
  name: string;
  academic_year_id: number;
  academic_year_name: string;
  status: string;
  is_official_necta: number;
  level: 'O_LEVEL' | 'A_LEVEL';
}

interface PracticalReportsPayload {
  individualPracticalRows: Array<{
    studentId: number;
    admissionNumber: string;
    studentName: string;
    gender: 'M' | 'F';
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
    status: string;
    components: Array<{
      paperCode: string;
      componentName: string;
      componentType: string;
      rawScore: number | null;
      maxMarks: number;
      percentScore: number | null;
      status: string;
    }>;
  }>;
  theoryVsPracticalComparison: Array<{
    subjectCode: string;
    subjectName: string;
    theoryMean: number | null;
    practicalMean: number | null;
    finalMean: number | null;
    difference: number | null;
  }>;
  subjectPracticalAnalysis: Array<{
    subjectId: number;
    subjectCode: string;
    subjectName: string;
    registered: number;
    theorySat: number;
    practicalSat: number;
    missingTheory: number;
    missingPractical: number;
    theoryMean: number | null;
    practicalMean: number | null;
    finalMean: number | null;
    highestPractical: number | null;
    lowestPractical: number | null;
    passRate: number | null;
  }>;
  classPracticalAnalysis: Array<{
    className: string;
    studentsEvaluated: number;
    completedPracticalEntries: number;
    missingPracticalCount: number;
    avgTheory: number | null;
    avgPractical: number | null;
    avgFinal: number | null;
    passRate: number | null;
  }>;
  missingPracticalRows: Array<{
    studentId: number;
    admissionNumber: string;
    studentName: string;
    className: string;
    subjectCode: string;
    subjectName: string;
    paperCode: string;
    componentName: string;
    status: string;
  }>;
  finalCombinedResults: ComputedStudentResult[];
  topRankings: TopStudentRankings;
}

export function ReportCardsModule({
  user,
  school,
}: {
  user: UserProfile;
  school: SchoolSettings;
}) {
  const [viewMode, setViewMode] = useState<'CARDS' | 'BROADSHEET' | 'PRACTICALS'>('CARDS');
  const [practicalTab, setPracticalTab] = useState<
    'INDIVIDUAL' | 'COMPARISON' | 'SUBJECT' | 'CLASS' | 'MISSING' | 'COMBINED'
  >('INDIVIDUAL');
  const [exams, setExams] = useState<ExamMeta[]>([]);
  const [examId, setExamId] = useState<number | ''>('');
  const [formLevel, setFormLevel] = useState<number | ''>('');
  const [selectedStudentId, setSelectedStudentId] = useState<number | ''>('');
  const [cards, setCards] = useState<ReportCardItem[]>([]);
  const [examInfo, setExamInfo] = useState<{
    name: string;
    academic_year_name: string;
    status: string;
    is_official_necta: number;
    level: 'O_LEVEL' | 'A_LEVEL';
  } | null>(null);
  const [broadsheet, setBroadsheet] = useState<{
    results: ComputedStudentResult[];
    subjectAnalytics: SubjectAnalytics[];
    summary: ClassAnalyticsSummary;
  } | null>(null);
  const [practicalData, setPracticalData] = useState<PracticalReportsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const cardRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const broadsheetRef = useRef<HTMLDivElement | null>(null);
  const practicalReportRef = useRef<HTMLDivElement | null>(null);

  // Editable comments draft keyed by studentId
  const [drafts, setDrafts] = useState<
    Record<
      number,
      {
        class_teacher_comment: string;
        academic_master_comment: string;
        headmaster_comment: string;
        attendance_days: string;
        total_school_days: string;
      }
    >
  >({});

  useEffect(() => {
    apiRequest<{ examinations: ExamMeta[] }>('/api/examinations')
      .then((exRes) => {
        setExams(exRes.examinations);
        if (exRes.examinations.length > 0) setExamId(exRes.examinations[0].id);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Unable to load examinations.');
      });
  }, []);

  const activeExamMeta = useMemo(
    () => exams.find((e) => e.id === examId) || null,
    [exams, examId]
  );

  const formOptions = useMemo(() => {
    const lv = activeExamMeta?.level || examInfo?.level;
    if (lv === 'A_LEVEL') {
      return [
        { level: 5, label: 'Form V (All Students)' },
        { level: 6, label: 'Form VI (All Students)' },
      ];
    }
    if (lv === 'O_LEVEL') {
      return [
        { level: 1, label: 'Form I (All Students)' },
        { level: 2, label: 'Form II (All Students)' },
        { level: 3, label: 'Form III (All Students)' },
        { level: 4, label: 'Form IV (All Students)' },
      ];
    }
    return [
      { level: 1, label: 'Form I' },
      { level: 2, label: 'Form II' },
      { level: 3, label: 'Form III' },
      { level: 4, label: 'Form IV' },
      { level: 5, label: 'Form V' },
      { level: 6, label: 'Form VI' },
    ];
  }, [activeExamMeta, examInfo]);

  async function loadReportsAndBroadsheet() {
    if (!examId) return;
    setLoading(true);
    setError(null);
    try {
      const qsCards = new URLSearchParams();
      if (formLevel) qsCards.set('formLevel', String(formLevel));
      if (selectedStudentId) qsCards.set('studentId', String(selectedStudentId));

      const qsBroad = new URLSearchParams();
      if (formLevel) qsBroad.set('formLevel', String(formLevel));

      const [cardsRes, resultsRes, pracRes] = await Promise.all([
        apiRequest<{
          exam: typeof examInfo;
          cards: ReportCardItem[];
        }>(`/api/examinations/${examId}/report-cards?${qsCards.toString()}`),
        apiRequest<{
          exam: typeof examInfo;
          results: ComputedStudentResult[];
          subjectAnalytics: SubjectAnalytics[];
          summary: ClassAnalyticsSummary;
        }>(`/api/examinations/${examId}/results?${qsBroad.toString()}`),
        apiRequest<PracticalReportsPayload>(
          `/api/examinations/${examId}/practical-reports?${qsBroad.toString()}`
        ).catch(() => null),
      ]);

      setExamInfo(cardsRes.exam);
      setCards(cardsRes.cards);
      setBroadsheet({
        results: resultsRes.results,
        subjectAnalytics: resultsRes.subjectAnalytics,
        summary: resultsRes.summary,
      });
      setPracticalData(pracRes);

      const nextDrafts: typeof drafts = {};
      for (const c of cardsRes.cards) {
        nextDrafts[c.studentId] = {
          class_teacher_comment: c.comments?.class_teacher_comment || '',
          academic_master_comment: c.comments?.academic_master_comment || '',
          headmaster_comment: c.comments?.headmaster_comment || '',
          attendance_days: c.comments?.attendance_days != null ? String(c.comments.attendance_days) : '',
          total_school_days:
            c.comments?.total_school_days != null ? String(c.comments.total_school_days) : '',
        };
      }
      setDrafts(nextDrafts);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load reports and general results.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadReportsAndBroadsheet();
  }, [examId, formLevel, selectedStudentId]);

  const isAdmin = user.roles.includes('IT_ADMIN');
  const canEditTeacher = isAdmin || user.permissions.includes('reports.comments.teacher');
  const canEditAcademic = isAdmin || user.permissions.includes('reports.comments.academic');
  const canEditHeadmaster = isAdmin || user.permissions.includes('reports.comments.headmaster');

  async function saveComment(studentId: number) {
    if (!examId) return;
    const d = drafts[studentId];
    if (!d) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/examinations/${examId}/comments/${studentId}`, {
        method: 'PUT',
        body: d,
      });
      setNotice('Report comments & attendance saved.');
      await loadReportsAndBroadsheet();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save comments.');
    }
  }

  const issueDate = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const broadsheetSubjects = useMemo(() => {
    const subs = broadsheet?.subjectAnalytics ?? [];
    if (subs.length > 0) return subs;
    const map = new Map<number, { subjectId: number; subjectCode: string; subjectName: string }>();
    for (const r of broadsheet?.results ?? []) {
      for (const s of r.subjects) {
        if (!map.has(s.subjectId)) {
          map.set(s.subjectId, {
            subjectId: s.subjectId,
            subjectCode: s.subjectCode,
            subjectName: s.subjectName,
          });
        }
      }
    }
    return Array.from(map.values()).map((s) => ({
      ...s,
      registered: 0,
      sat: 0,
      absent: 0,
      incomplete: 0,
      meanScore: null,
      passCount: 0,
      failCount: 0,
      passRate: null,
      subjectGpa: null,
      gradeCounts: {},
      rank: null,
    }));
  }, [broadsheet]);

  const selectedFormLabel = formLevel
    ? `Form ${['I', 'II', 'III', 'IV', 'V', 'VI'][Number(formLevel) - 1]}`
    : 'All Forms (Unified)';

  async function handleDownloadAllCardsPdf() {
    const nodes = cards
      .map((c) => cardRefs.current[c.studentId])
      .filter((el): el is HTMLDivElement => Boolean(el));
    if (nodes.length === 0) return;
    setError(null);
    setDownloadingKey('ALL_CARDS_PDF');
    try {
      const fname = sanitizeFilename(
        `Mabira_Report_Cards_${examInfo?.name || 'Exam'}_${selectedFormLabel}`
      );
      await downloadElementsAsPdf(nodes, fname, 'portrait');
      setNotice(`Downloaded ${nodes.length} student report card(s) as PDF.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to export report cards PDF.');
    } finally {
      setDownloadingKey(null);
    }
  }

  async function handleDownloadSingleCard(card: ReportCardItem, format: 'pdf' | 'png') {
    const node = cardRefs.current[card.studentId];
    if (!node) return;
    setError(null);
    setDownloadingKey(`CARD-${card.studentId}-${format}`);
    try {
      const base = sanitizeFilename(
        `Report_Card_${card.admissionNumber}_${card.fullName}_${examInfo?.name || 'Exam'}`
      );
      if (format === 'pdf') {
        await downloadElementsAsPdf([node], base, 'portrait');
      } else {
        await downloadElementAsPng(node, base);
      }
      setNotice(`Downloaded report card for ${card.fullName} (${format.toUpperCase()}).`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to download report card.');
    } finally {
      setDownloadingKey(null);
    }
  }

  async function handleDownloadBroadsheetVisual(format: 'pdf' | 'png') {
    if (!broadsheetRef.current) return;
    setError(null);
    setDownloadingKey(`BROADSHEET-${format}`);
    try {
      const base = sanitizeFilename(
        `Mabira_General_Results_${examInfo?.name || 'Exam'}_${selectedFormLabel}`
      );
      if (format === 'pdf') {
        await downloadElementsAsPdf([broadsheetRef.current], base, 'landscape');
      } else {
        await downloadElementAsPng(broadsheetRef.current, base);
      }
      setNotice(`Downloaded General Results Broadsheet (${format.toUpperCase()}).`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to export broadsheet.');
    } finally {
      setDownloadingKey(null);
    }
  }

  function handleDownloadBroadsheetCsv() {
    if (!broadsheet || broadsheet.results.length === 0) return;
    const headers = [
      'Form Rank',
      'Admission No',
      'Candidate Name',
      'Sex',
      'Class (Form)',
      ...(examInfo?.level === 'A_LEVEL' ? ['Combination'] : []),
      ...broadsheetSubjects.map((s) => `${s.subjectCode} (${s.subjectName})`),
      'Total Marks',
      'Average (%)',
      'Division',
      'Points',
      'NECTA GPA',
    ];
    const rows = broadsheet.results.map((r) => {
      const subMap = new Map(r.subjects.map((s) => [s.subjectId, s]));
      return [
        r.positionInClass ?? '',
        r.admissionNumber,
        r.fullName,
        r.gender,
        r.className,
        ...(examInfo?.level === 'A_LEVEL' ? [r.combinationCode || ''] : []),
        ...broadsheetSubjects.map((sub) => {
          const cell = subMap.get(sub.subjectId);
          if (!cell) return '';
          return cell.score !== null ? `${Math.round(cell.score)} (${cell.grade})` : cell.grade;
        }),
        r.totalMarks ?? '',
        r.averageMark !== null ? `${r.averageMark}%` : '',
        r.division,
        r.nectaPoints ?? '',
        r.nectaGpa ?? '',
      ];
    });
    const fname = sanitizeFilename(
      `Mabira_General_Results_${examInfo?.name || 'Exam'}_${selectedFormLabel}`
    );
    downloadCsv(headers, rows, fname);
    setNotice('Downloaded General Results Broadsheet CSV.');
  }

  async function handleDownloadBroadsheetExcel() {
    if (!broadsheet || broadsheet.results.length === 0) return;
    const headers = [
      'Form Rank',
      'Admission No',
      'Candidate Name',
      'Sex',
      'Class (Form)',
      ...(examInfo?.level === 'A_LEVEL' ? ['Combination'] : []),
      ...broadsheetSubjects.map((s) => `${s.subjectCode} (${s.subjectName})`),
      'Total Marks',
      'Average (%)',
      'Division',
      'Points',
      'NECTA GPA',
    ];
    const rows = broadsheet.results.map((r) => {
      const subMap = new Map(r.subjects.map((s) => [s.subjectId, s]));
      return [
        r.positionInClass ?? '',
        r.admissionNumber,
        r.fullName,
        r.gender,
        r.className,
        ...(examInfo?.level === 'A_LEVEL' ? [r.combinationCode || ''] : []),
        ...broadsheetSubjects.map((sub) => {
          const cell = subMap.get(sub.subjectId);
          if (!cell) return '';
          return cell.score !== null ? `${Math.round(cell.score)} (${cell.grade})` : cell.grade;
        }),
        r.totalMarks ?? '',
        r.averageMark !== null ? `${r.averageMark}%` : '',
        r.division,
        r.nectaPoints ?? '',
        r.nectaGpa ?? '',
      ];
    });
    const fname = sanitizeFilename(
      `Mabira_General_Results_${examInfo?.name || 'Exam'}_${selectedFormLabel}`
    );
    await downloadExcelWorkbook([{ name: 'General Results', headers, rows }], fname);
    setNotice('Downloaded General Results Broadsheet Excel (.xlsx).');
  }

  async function handleDownloadPracticalReportsExcel() {
    if (!practicalData) return;
    const fname = sanitizeFilename(
      `Mabira_Practical_Reports_${examInfo?.name || 'Exam'}_${selectedFormLabel}`
    );
    await downloadExcelWorkbook(
      [
        {
          name: 'Individual Practical',
          headers: [
            'Admission No',
            'Student Name',
            'Sex',
            'Form',
            'Subject',
            'Theory %',
            'Practical %',
            'Other %',
            'Final %',
            'Grade',
            'Prac - Theory',
          ],
          rows: practicalData.individualPracticalRows.map((r) => [
            r.admissionNumber,
            r.studentName,
            r.gender,
            r.className,
            `${r.subjectCode} ${r.subjectName}`,
            r.theoryPercent ?? '',
            r.practicalPercent ?? '',
            r.otherPercent ?? '',
            r.finalPercent ?? '',
            r.grade,
            r.gapTheoryToPractical ?? '',
          ]),
        },
        {
          name: 'Theory vs Practical',
          headers: ['Code', 'Subject', 'Theory Mean %', 'Practical Mean %', 'Final Mean %', 'Difference'],
          rows: practicalData.theoryVsPracticalComparison.map((r) => [
            r.subjectCode,
            r.subjectName,
            r.theoryMean ?? '',
            r.practicalMean ?? '',
            r.finalMean ?? '',
            r.difference ?? '',
          ]),
        },
        {
          name: 'Subject Practical',
          headers: [
            'Code',
            'Subject',
            'Registered',
            'Theory Sat',
            'Practical Sat',
            'Missing Practical',
            'Theory Mean',
            'Practical Mean',
            'Final Mean',
            'Highest Prac',
            'Lowest Prac',
            'Pass Rate %',
          ],
          rows: practicalData.subjectPracticalAnalysis.map((r) => [
            r.subjectCode,
            r.subjectName,
            r.registered,
            r.theorySat,
            r.practicalSat,
            r.missingPractical,
            r.theoryMean ?? '',
            r.practicalMean ?? '',
            r.finalMean ?? '',
            r.highestPractical ?? '',
            r.lowestPractical ?? '',
            r.passRate ?? '',
          ]),
        },
        {
          name: 'Class Practical',
          headers: [
            'Class / Form',
            'Students Evaluated',
            'Completed Practicals',
            'Missing Practicals',
            'Avg Theory %',
            'Avg Practical %',
            'Avg Final %',
            'Pass Rate %',
          ],
          rows: practicalData.classPracticalAnalysis.map((c) => [
            c.className,
            c.studentsEvaluated,
            c.completedPracticalEntries,
            c.missingPracticalCount,
            c.avgTheory ?? '',
            c.avgPractical ?? '',
            c.avgFinal ?? '',
            c.passRate ?? '',
          ]),
        },
        {
          name: 'Missing Practicals',
          headers: ['Admission No', 'Student', 'Class', 'Subject', 'Paper Code', 'Paper Name', 'Status'],
          rows: practicalData.missingPracticalRows.map((m) => [
            m.admissionNumber,
            m.studentName,
            m.className,
            `${m.subjectCode} ${m.subjectName}`,
            m.paperCode,
            m.componentName,
            m.status,
          ]),
        },
        {
          name: 'Top 10 Overall',
          headers: ['Pos', 'Admission No', 'Student', 'Sex', 'Form', 'Average %', 'Div', 'Points'],
          rows: practicalData.topRankings.overallTop10.map((s, idx) => [
            idx + 1,
            s.admissionNumber,
            s.fullName,
            s.gender,
            s.className,
            s.averageMark ?? '',
            s.division,
            s.nectaPoints ?? '',
          ]),
        },
      ],
      fname
    );
    setNotice('Downloaded 6-sheet Practical Assessment Report Workbook (.xlsx).');
  }

  async function handleDownloadPracticalPdf() {
    if (!practicalReportRef.current) return;
    setError(null);
    setDownloadingKey('PRACTICAL-pdf');
    try {
      await downloadElementsAsPdf(
        [practicalReportRef.current],
        sanitizeFilename(`Mabira_Practical_Report_${examInfo?.name || 'Exam'}_${practicalTab}`),
        'landscape'
      );
      setNotice('Downloaded Practical Assessment Report PDF.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to export practical report PDF.');
    } finally {
      setDownloadingKey(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Controls Bar (hidden when printing) */}
      <div className="no-print rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Report Cards, General Results & Practical Reports
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Download PDF, Excel (.xlsx), CSV, or PNG reports including Theory/Practical breakdowns, unified Form broadsheets, and Top 10 rankings.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                onClick={() => setViewMode('CARDS')}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold ${
                  viewMode === 'CARDS'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                Report Cards
              </button>
              <button
                onClick={() => setViewMode('BROADSHEET')}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold ${
                  viewMode === 'BROADSHEET'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <TableProperties className="h-3.5 w-3.5" />
                General Results
              </button>
              <button
                onClick={() => setViewMode('PRACTICALS')}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold ${
                  viewMode === 'PRACTICALS'
                    ? 'bg-white text-emerald-950 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FlaskConical className="h-3.5 w-3.5" />
                Practical Reports
              </button>
            </div>

            {viewMode === 'CARDS' ? (
              <button
                onClick={() => void handleDownloadAllCardsPdf()}
                disabled={cards.length === 0 || downloadingKey !== null}
                className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-emerald-900 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                <Download className="h-4 w-4" />
                {downloadingKey === 'ALL_CARDS_PDF'
                  ? 'Exporting PDF...'
                  : `Download PDF (${cards.length})`}
              </button>
            ) : viewMode === 'BROADSHEET' ? (
              <>
                <button
                  onClick={() => void handleDownloadBroadsheetVisual('pdf')}
                  disabled={!broadsheet || broadsheet.results.length === 0 || downloadingKey !== null}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-emerald-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  {downloadingKey === 'BROADSHEET-pdf' ? 'Exporting PDF...' : 'PDF'}
                </button>
                <button
                  onClick={() => void handleDownloadBroadsheetExcel()}
                  disabled={!broadsheet || broadsheet.results.length === 0}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-900 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Excel (.xlsx)
                </button>
                <button
                  onClick={handleDownloadBroadsheetCsv}
                  disabled={!broadsheet || broadsheet.results.length === 0}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  CSV
                </button>
                <button
                  onClick={() => void handleDownloadBroadsheetVisual('png')}
                  disabled={!broadsheet || broadsheet.results.length === 0 || downloadingKey !== null}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <FileImage className="h-3.5 w-3.5" />
                  PNG
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => void handleDownloadPracticalPdf()}
                  disabled={!practicalData || downloadingKey !== null}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-emerald-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  {downloadingKey === 'PRACTICAL-pdf' ? 'Exporting PDF...' : 'Download PDF'}
                </button>
                <button
                  onClick={() => void handleDownloadPracticalReportsExcel()}
                  disabled={!practicalData}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-900 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Excel Workbook (.xlsx)
                </button>
              </>
            )}

            <button
              onClick={() => window.print()}
              disabled={
                viewMode === 'CARDS'
                  ? cards.length === 0
                  : viewMode === 'BROADSHEET'
                    ? !broadsheet || broadsheet.results.length === 0
                    : !practicalData
              }
              className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <Printer className="h-4 w-4" />
              Print
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Examination</label>
            <select
              value={examId}
              onChange={(e) => {
                setExamId(Number(e.target.value));
                setFormLevel('');
                setSelectedStudentId('');
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.name} ({ex.academic_year_name}) — {ex.status}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Class (Form — No Streams)
            </label>
            <select
              value={formLevel}
              onChange={(e) => {
                setFormLevel(e.target.value ? Number(e.target.value) : '');
                setSelectedStudentId('');
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Forms in Examination</option>
              {formOptions.map((f) => (
                <option key={f.level} value={f.level}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>
          {viewMode === 'CARDS' && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Individual Student</label>
              <select
                value={selectedStudentId}
                onChange={(e) => setSelectedStudentId(e.target.value ? Number(e.target.value) : '')}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">All Filtered Students (Bulk)</option>
                {cards.map((c) => (
                  <option key={c.studentId} value={c.studentId}>
                    {c.admissionNumber} — {c.fullName}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
            {error}
          </div>
        )}
        {notice && (
          <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs text-emerald-900">
            {notice}
          </div>
        )}
      </div>

      {/* MODE 1: INDIVIDUAL / BULK STUDENT REPORT CARDS */}
      {viewMode === 'CARDS' && (
        <div className="print-only-container space-y-6">
          {loading ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              Generating report cards...
            </div>
          ) : cards.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              No students found for the selected examination and Form.
            </div>
          ) : (
            cards.map((card) => {
              const draft = drafts[card.studentId];
              return (
                <div key={card.studentId} className="space-y-2">
                  <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs">
                    <span className="font-semibold text-slate-800">
                      {card.admissionNumber} · {card.fullName} ({card.className})
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => void handleDownloadSingleCard(card, 'pdf')}
                        disabled={downloadingKey !== null}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-900 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
                      >
                        <Download className="h-3 w-3" />
                        {downloadingKey === `CARD-${card.studentId}-pdf` ? 'Exporting...' : 'Download PDF'}
                      </button>
                      <button
                        onClick={() => void handleDownloadSingleCard(card, 'png')}
                        disabled={downloadingKey !== null}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <FileImage className="h-3 w-3" />
                        PNG
                      </button>
                    </div>
                  </div>
                  <div
                    ref={(el) => {
                      cardRefs.current[card.studentId] = el;
                    }}
                    className="report-card-page rounded-xl border border-slate-300 bg-white p-6 md:p-8"
                  >
                  {/* Header */}
                  <div className="border-b-2 border-slate-800 pb-4 text-center">
                    <p className="text-[11px] font-semibold tracking-wider text-slate-600">
                      {school.report_header}
                    </p>
                    <div className="mt-3 flex flex-col items-center justify-center gap-3 sm:flex-row">
                      <SchoolImage
                        src={school.logo_url}
                        alt={school.school_name}
                        variant="crest"
                        className="h-16 w-16 rounded-lg object-contain"
                      />
                      <div>
                        <h2 className="font-serif-school text-2xl font-bold text-slate-900">
                          {school.school_name}
                        </h2>
                        <p className="text-xs text-slate-600">
                          {school.address} · {school.district}, {school.region}, {school.country}
                        </p>
                        <p className="text-xs text-slate-500">
                          Reg No: {school.registration_number} · Tel: {school.phone_primary} · Email:{' '}
                          {school.email}
                        </p>
                        <p className="mt-0.5 text-xs italic text-slate-600">"{school.motto}"</p>
                      </div>
                    </div>
                    <p className="mt-3 text-sm font-bold uppercase tracking-wide text-emerald-950">
                      {examInfo?.name} · Academic Year {examInfo?.academic_year_name}
                      {!examInfo?.is_official_necta ? ' (School Internal Report)' : ' (NECTA Format)'}
                    </p>
                  </div>

                  {/* Student Meta */}
                  <div className="mt-4 grid grid-cols-2 gap-3 border-b border-slate-200 pb-4 text-xs sm:grid-cols-4">
                    <div>
                      <span className="text-slate-500">Student Name</span>
                      <p className="text-sm font-bold text-slate-900">{card.fullName}</p>
                    </div>
                    <div>
                      <span className="text-slate-500">Admission No.</span>
                      <p className="font-mono-tabular text-sm font-bold text-slate-900">
                        {card.admissionNumber}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Class (Form)</span>
                      <p className="text-sm font-semibold text-slate-900">
                        {card.className}
                        {card.combinationCode ? ` · ${card.combinationCode}` : ''}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Gender & Date of Issue</span>
                      <p className="text-sm font-semibold text-slate-900">
                        {card.gender === 'M' ? 'Male' : 'Female'} · {issueDate}
                      </p>
                    </div>
                  </div>

                  {/* Subject Marks Table */}
                  <table className="mt-4 w-full border-collapse text-sm">
                    <thead>
                      <tr className="border-y border-slate-300 bg-slate-50 text-left text-xs font-semibold text-slate-700">
                        <th className="px-2.5 py-2">Code</th>
                        <th className="px-2.5 py-2">Subject & Component Breakdown</th>
                        {card.level === 'A_LEVEL' && <th className="px-2.5 py-2">Role</th>}
                        <th className="px-2.5 py-2 text-right">Theory %</th>
                        <th className="px-2.5 py-2 text-right">Practical %</th>
                        <th className="px-2.5 py-2 text-right">Final %</th>
                        <th className="px-2.5 py-2 text-center">Grade</th>
                        <th className="px-2.5 py-2 text-center">Points</th>
                        <th className="px-2.5 py-2 text-right">Form Pos</th>
                        <th className="px-2.5 py-2">Remark</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {card.subjects.map((s) => (
                        <tr key={s.subjectId}>
                          <td className="font-mono-tabular px-2.5 py-1.5 text-xs text-slate-600">
                            {s.subjectCode}
                          </td>
                          <td className="px-2.5 py-1.5">
                            <p className="font-medium text-slate-900">{s.subjectName}</p>
                            {s.components && s.components.length > 1 && (
                              <p className="font-mono-tabular text-[10px] text-slate-500">
                                {s.components
                                  .map(
                                    (c) =>
                                      `${c.paperCode}: ${
                                        c.status === 'PRESENT' && c.rawScore !== null
                                          ? `${c.rawScore}/${c.maxMarks}`
                                          : c.status === 'INCOMPLETE'
                                            ? 'I'
                                            : c.status
                                      }`
                                  )
                                  .join(' · ')}
                              </p>
                            )}
                          </td>
                          {card.level === 'A_LEVEL' && (
                            <td className="px-2.5 py-1.5 text-xs text-slate-600">
                              {s.isPrincipal ? 'Principal' : 'Subsidiary'}
                            </td>
                          )}
                          <td className="font-mono-tabular px-2.5 py-1.5 text-right text-xs text-slate-600">
                            {s.theoryScore !== null && s.theoryScore !== undefined
                              ? s.theoryScore.toFixed(1)
                              : '—'}
                          </td>
                          <td className="font-mono-tabular px-2.5 py-1.5 text-right text-xs text-slate-600">
                            {s.hasPractical
                              ? s.practicalScore !== null && s.practicalScore !== undefined
                                ? s.practicalScore.toFixed(1)
                                : 'I'
                              : 'N/A'}
                          </td>
                          <td className="font-mono-tabular px-2.5 py-1.5 text-right font-semibold text-slate-900">
                            {s.score !== null ? s.score.toFixed(1) : '—'}
                          </td>
                          <td className="font-mono-tabular px-2.5 py-1.5 text-center font-bold">
                            {s.grade}
                          </td>
                          <td className="font-mono-tabular px-2.5 py-1.5 text-center">
                            {s.nectaPoints ?? '—'}
                          </td>
                          <td className="font-mono-tabular px-2.5 py-1.5 text-right text-xs text-slate-600">
                            {s.subjectPosition ? `${s.subjectPosition}/${s.subjectTotalSat}` : '—'}
                          </td>
                          <td className="px-2.5 py-1.5 text-xs text-slate-600">{s.remark}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {/* Summary Box */}
                  <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs sm:grid-cols-5">
                    <div>
                      <span className="text-slate-500">Total Marks</span>
                      <p className="font-mono-tabular text-sm font-bold text-slate-900">
                        {card.totalMarks ?? '—'}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Average Mark</span>
                      <p className="font-mono-tabular text-sm font-bold text-slate-900">
                        {card.averageMark !== null ? `${card.averageMark}%` : '—'}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Division & Points</span>
                      <p className="font-mono-tabular text-sm font-bold text-emerald-900">
                        Div {card.division} ({card.nectaPoints ?? '—'} pts)
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">NECTA GPA</span>
                      <p className="font-mono-tabular text-sm font-bold text-slate-900">
                        {card.nectaGpa ?? '—'}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Form Position</span>
                      <p className="font-mono-tabular text-sm font-bold text-slate-900">
                        {card.positionInClass
                          ? `${card.positionInClass} / ${card.totalInClass}`
                          : '—'}
                      </p>
                    </div>
                  </div>
                  <p className="mt-1.5 text-xs text-slate-600">{card.divisionNote}</p>

                  {/* Attendance & Comments */}
                  <div className="mt-4 space-y-2 border-t border-slate-200 pt-3 text-xs text-slate-700">
                    <p>
                      <strong>Attendance:</strong>{' '}
                      {card.comments?.attendance_days != null &&
                      card.comments?.total_school_days != null
                        ? `${card.comments.attendance_days} of ${card.comments.total_school_days} school days`
                        : 'Record pending'}
                    </p>
                    <p>
                      <strong>Class Teacher Comment:</strong>{' '}
                      {card.comments?.class_teacher_comment ||
                        'Good progress; maintain regular revision.'}
                    </p>
                    <p>
                      <strong>Academic Master Comment:</strong>{' '}
                      {card.comments?.academic_master_comment || 'Academic record verified.'}
                    </p>
                    <p>
                      <strong>Headmaster Comment:</strong>{' '}
                      {card.comments?.headmaster_comment || 'Keep striving for academic excellence.'}
                    </p>
                  </div>

                  {/* Inline Comment Editor (hidden in print) */}
                  {(canEditTeacher || canEditAcademic || canEditHeadmaster) && draft && (
                    <div className="no-print mt-4 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <p className="text-xs font-semibold text-slate-700">
                        Update Report Comments & Attendance
                      </p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {canEditTeacher && (
                          <>
                            <input
                              value={draft.class_teacher_comment}
                              onChange={(e) =>
                                setDrafts({
                                  ...drafts,
                                  [card.studentId]: {
                                    ...draft,
                                    class_teacher_comment: e.target.value,
                                  },
                                })
                              }
                              placeholder="Class teacher comment"
                              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                            <div className="flex gap-2">
                              <input
                                type="number"
                                value={draft.attendance_days}
                                onChange={(e) =>
                                  setDrafts({
                                    ...drafts,
                                    [card.studentId]: {
                                      ...draft,
                                      attendance_days: e.target.value,
                                    },
                                  })
                                }
                                placeholder="Days present"
                                className="font-mono-tabular w-1/2 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              />
                              <input
                                type="number"
                                value={draft.total_school_days}
                                onChange={(e) =>
                                  setDrafts({
                                    ...drafts,
                                    [card.studentId]: {
                                      ...draft,
                                      total_school_days: e.target.value,
                                    },
                                  })
                                }
                                placeholder="Total days"
                                className="font-mono-tabular w-1/2 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              />
                            </div>
                          </>
                        )}
                        {canEditAcademic && (
                          <input
                            value={draft.academic_master_comment}
                            onChange={(e) =>
                              setDrafts({
                                ...drafts,
                                [card.studentId]: {
                                  ...draft,
                                  academic_master_comment: e.target.value,
                                },
                              })
                            }
                            placeholder="Academic Master comment"
                            className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          />
                        )}
                        {canEditHeadmaster && (
                          <input
                            value={draft.headmaster_comment}
                            onChange={(e) =>
                              setDrafts({
                                ...drafts,
                                [card.studentId]: {
                                  ...draft,
                                  headmaster_comment: e.target.value,
                                },
                              })
                            }
                            placeholder="Headmaster comment"
                            className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          />
                        )}
                      </div>
                      <button
                        onClick={() => void saveComment(card.studentId)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-900 px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        <Save className="h-3.5 w-3.5" /> Save Comments
                      </button>
                    </div>
                  )}

                  {/* Signature & Stamp Areas */}
                  <div className="mt-8 grid grid-cols-3 gap-6 border-t border-slate-200 pt-6 text-center text-xs text-slate-600">
                    <div>
                      <div className="mx-auto mb-1 h-8 w-36 border-b border-slate-400" />
                      <p className="font-semibold text-slate-800">Class Teacher</p>
                    </div>
                    <div>
                      <div className="mx-auto mb-1 h-8 w-36 border-b border-slate-400" />
                      <p className="font-semibold text-slate-800">Academic Master</p>
                    </div>
                    <div>
                      <div className="mx-auto mb-1 h-8 w-36 border-b border-slate-400" />
                      <p className="font-semibold text-slate-800">
                        {school.headmaster_name} ({school.headmaster_title})
                      </p>
                    </div>
                  </div>
                  <p className="mt-4 text-center text-[11px] text-slate-500">{school.report_footer}</p>
                </div>
              </div>
              );
            })
          )}
        </div>
      )}

      {/* MODE 2: GENERAL RESULTS BROADSHEET (UNIFIED BY FORM, LANDSCAPE PRINTABLE) */}
      {viewMode === 'BROADSHEET' && (
        <div
          ref={broadsheetRef}
          className="broadsheet-landscape-page rounded-xl border border-slate-300 bg-white p-6"
        >
          {loading || !broadsheet ? (
            <div className="py-10 text-center text-sm text-slate-500">
              Compiling unified Form broadsheet...
            </div>
          ) : broadsheet.results.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              No student results found for {selectedFormLabel} in this examination.
            </div>
          ) : (
            <div className="space-y-5">
              {/* Broadsheet Header */}
              <div className="flex flex-col items-center justify-between gap-3 border-b-2 border-emerald-950 pb-4 sm:flex-row">
                <div className="flex items-center gap-3">
                  <SchoolImage
                    src={school.logo_url}
                    alt={school.school_name}
                    variant="crest"
                    className="h-14 w-14 shrink-0 rounded-lg object-contain"
                  />
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      {school.report_header}
                    </p>
                    <h2 className="font-serif-school text-xl font-bold text-slate-900">
                      {school.school_name}
                    </h2>
                    <p className="text-xs text-slate-600">
                      {school.district} · {school.region}, {school.country} · Reg: {school.registration_number}
                    </p>
                  </div>
                </div>
                <div className="text-center sm:text-right">
                  <p className="text-sm font-extrabold uppercase tracking-wide text-emerald-950">
                    General Examination Results Sheet
                  </p>
                  <p className="text-xs font-semibold text-slate-800">
                    {examInfo?.name} ({examInfo?.academic_year_name})
                  </p>
                  <p className="font-mono-tabular text-xs text-slate-600">
                    Cohort: {selectedFormLabel} · Issued {issueDate}
                  </p>
                </div>
              </div>

              {/* Division Summary Strip */}
              <div className="grid grid-cols-4 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-center text-xs sm:grid-cols-10">
                <div>
                  <span className="text-[10px] text-slate-500">Total</span>
                  <p className="font-mono-tabular font-bold text-slate-900">
                    {broadsheet.summary.totalRegistered}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500">Graded</span>
                  <p className="font-mono-tabular font-bold text-slate-900">
                    {broadsheet.summary.totalSat}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500">Div I</span>
                  <p className="font-mono-tabular font-bold text-emerald-900">
                    {broadsheet.summary.divisionCounts.I}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500">Div II</span>
                  <p className="font-mono-tabular font-bold text-emerald-800">
                    {broadsheet.summary.divisionCounts.II}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500">Div III</span>
                  <p className="font-mono-tabular font-bold text-amber-700">
                    {broadsheet.summary.divisionCounts.III}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500">Div IV</span>
                  <p className="font-mono-tabular font-bold text-slate-700">
                    {broadsheet.summary.divisionCounts.IV}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500">Div 0</span>
                  <p className="font-mono-tabular font-bold text-red-700">
                    {broadsheet.summary.divisionCounts['0']}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500">INC/ABS</span>
                  <p className="font-mono-tabular font-bold text-slate-600">
                    {broadsheet.summary.divisionCounts.INC + broadsheet.summary.divisionCounts.ABS}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500">Pass Rate</span>
                  <p className="font-mono-tabular font-bold text-emerald-900">
                    {broadsheet.summary.passRate !== null ? `${broadsheet.summary.passRate}%` : '—'}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500">Mean / GPA</span>
                  <p className="font-mono-tabular font-bold text-slate-900">
                    {broadsheet.summary.meanAverage ?? '—'}% / {broadsheet.summary.schoolGpa ?? '—'}
                  </p>
                </div>
              </div>

              {/* Unified General Results Matrix */}
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="bg-emerald-950 text-white">
                      <th className="border border-emerald-900 px-2 py-2 text-center">Pos</th>
                      <th className="border border-emerald-900 px-2 py-2">Adm No.</th>
                      <th className="border border-emerald-900 px-2 py-2">Candidate Name</th>
                      <th className="border border-emerald-900 px-1.5 py-2 text-center">Sex</th>
                      <th className="border border-emerald-900 px-2 py-2">Class</th>
                      {examInfo?.level === 'A_LEVEL' && (
                        <th className="border border-emerald-900 px-1.5 py-2 text-center">Combo</th>
                      )}
                      {broadsheetSubjects.map((sub) => (
                        <th
                          key={sub.subjectId}
                          className="font-mono-tabular border border-emerald-900 px-1.5 py-2 text-center"
                          title={sub.subjectName}
                        >
                          {sub.subjectCode}
                        </th>
                      ))}
                      <th className="border border-emerald-900 px-2 py-2 text-right">Total</th>
                      <th className="border border-emerald-900 px-2 py-2 text-right">Avg %</th>
                      <th className="border border-emerald-900 px-2 py-2 text-center">Div</th>
                      <th className="border border-emerald-900 px-1.5 py-2 text-center">Pts</th>
                      <th className="border border-emerald-900 px-1.5 py-2 text-center">GPA</th>
                    </tr>
                  </thead>
                  <tbody>
                    {broadsheet.results.map((r, idx) => {
                      const subById = new Map(r.subjects.map((s) => [s.subjectId, s]));
                      return (
                        <tr key={r.studentId} className={idx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white'}>
                          <td className="font-mono-tabular border border-slate-300 px-2 py-1.5 text-center font-bold text-slate-900">
                            {r.positionInClass ?? '—'}
                          </td>
                          <td className="font-mono-tabular border border-slate-300 px-2 py-1.5 text-slate-700 whitespace-nowrap">
                            {r.admissionNumber}
                          </td>
                          <td className="border border-slate-300 px-2 py-1.5 font-semibold text-slate-900 whitespace-nowrap">
                            {r.fullName}
                          </td>
                          <td className="border border-slate-300 px-1.5 py-1.5 text-center text-slate-700">
                            {r.gender}
                          </td>
                          <td className="border border-slate-300 px-2 py-1.5 text-slate-700 whitespace-nowrap">
                            {r.className}
                          </td>
                          {examInfo?.level === 'A_LEVEL' && (
                            <td className="font-mono-tabular border border-slate-300 px-1.5 py-1.5 text-center font-semibold text-emerald-900">
                              {r.combinationCode || '—'}
                            </td>
                          )}
                          {broadsheetSubjects.map((sub) => {
                            const cell = subById.get(sub.subjectId);
                            if (!cell) {
                              return (
                                <td
                                  key={sub.subjectId}
                                  className="border border-slate-300 px-1.5 py-1.5 text-center text-slate-300"
                                >
                                  —
                                </td>
                              );
                            }
                            return (
                              <td
                                key={sub.subjectId}
                                className="font-mono-tabular border border-slate-300 px-1.5 py-1.5 text-center whitespace-nowrap"
                              >
                                {cell.score !== null ? (
                                  <span>
                                    {Math.round(cell.score)}{' '}
                                    <strong className="text-emerald-950">{cell.grade}</strong>
                                  </span>
                                ) : (
                                  <span className="font-semibold text-amber-800">{cell.grade}</span>
                                )}
                              </td>
                            );
                          })}
                          <td className="font-mono-tabular border border-slate-300 px-2 py-1.5 text-right font-semibold">
                            {r.totalMarks ?? '—'}
                          </td>
                          <td className="font-mono-tabular border border-slate-300 px-2 py-1.5 text-right font-semibold">
                            {r.averageMark !== null ? `${r.averageMark}%` : '—'}
                          </td>
                          <td className="font-mono-tabular border border-slate-300 px-2 py-1.5 text-center font-bold text-emerald-950">
                            {r.division}
                          </td>
                          <td className="font-mono-tabular border border-slate-300 px-1.5 py-1.5 text-center">
                            {r.nectaPoints ?? '—'}
                          </td>
                          <td className="font-mono-tabular border border-slate-300 px-1.5 py-1.5 text-center">
                            {r.nectaGpa ?? '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Subject Performance Summary */}
              {broadsheet.subjectAnalytics.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-800">
                    Subject Performance Summary
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-y border-slate-300 bg-slate-100 text-slate-700">
                          <th className="border border-slate-300 px-2 py-1.5 text-center">Rank</th>
                          <th className="border border-slate-300 px-2 py-1.5">Code</th>
                          <th className="border border-slate-300 px-2 py-1.5">Subject Name</th>
                          <th className="border border-slate-300 px-2 py-1.5 text-right">Reg</th>
                          <th className="border border-slate-300 px-2 py-1.5 text-right">Sat</th>
                          <th className="border border-slate-300 px-2 py-1.5 text-right">Mean %</th>
                          <th className="border border-slate-300 px-2 py-1.5 text-right">Pass Rate</th>
                          <th className="border border-slate-300 px-2 py-1.5 text-right">GPA</th>
                        </tr>
                      </thead>
                      <tbody>
                        {broadsheet.subjectAnalytics.map((s) => (
                          <tr key={s.subjectId}>
                            <td className="font-mono-tabular border border-slate-300 px-2 py-1 text-center font-bold">
                              {s.rank ?? '—'}
                            </td>
                            <td className="font-mono-tabular border border-slate-300 px-2 py-1 font-semibold">
                              {s.subjectCode}
                            </td>
                            <td className="border border-slate-300 px-2 py-1">{s.subjectName}</td>
                            <td className="font-mono-tabular border border-slate-300 px-2 py-1 text-right">
                              {s.registered}
                            </td>
                            <td className="font-mono-tabular border border-slate-300 px-2 py-1 text-right">
                              {s.sat}
                            </td>
                            <td className="font-mono-tabular border border-slate-300 px-2 py-1 text-right">
                              {s.meanScore !== null ? `${s.meanScore}%` : '—'}
                            </td>
                            <td className="font-mono-tabular border border-slate-300 px-2 py-1 text-right">
                              {s.passRate !== null ? `${s.passRate}%` : '—'}
                            </td>
                            <td className="font-mono-tabular border border-slate-300 px-2 py-1 text-right font-bold text-emerald-900">
                              {s.subjectGpa ?? '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Signatures */}
              <div className="grid grid-cols-2 gap-8 border-t border-slate-200 pt-5 text-center text-xs text-slate-600">
                <div>
                  <div className="mx-auto mb-1 h-7 w-48 border-b border-slate-400" />
                  <p className="font-semibold text-slate-800">Academic Master Signature & Date</p>
                </div>
                <div>
                  <div className="mx-auto mb-1 h-7 w-48 border-b border-slate-400" />
                  <p className="font-semibold text-slate-800">
                    {school.headmaster_name} ({school.headmaster_title})
                  </p>
                </div>
              </div>
              <p className="text-center text-[11px] text-slate-500">{school.report_footer}</p>
            </div>
          )}
        </div>
      )}

      {/* MODE 3: PRACTICAL ASSESSMENT REPORTS (6 OFFICIAL VIEWS + TOP 10) */}
      {viewMode === 'PRACTICALS' && (
        <div
          ref={practicalReportRef}
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
        >
          <div className="flex flex-col justify-between gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center">
            <div>
              <h2 className="font-serif-school text-xl font-bold text-slate-900">
                Practical & Theory Assessment Analysis · {examInfo?.name || 'Examination'}
              </h2>
              <p className="text-xs text-slate-600">
                {school.school_name} · Cohort: {selectedFormLabel} · Academic Year {examInfo?.academic_year_name}
              </p>
            </div>
            <div className="no-print flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 text-xs">
              {(
                [
                  ['INDIVIDUAL', '1. Individual Practical'],
                  ['COMPARISON', '2. Theory vs Practical'],
                  ['SUBJECT', '3. Subject Analysis'],
                  ['CLASS', '4. Form / Class'],
                  ['MISSING', '5. Missing Practicals'],
                  ['COMBINED', '6. Final & Top 10'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setPracticalTab(key)}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1.5 font-semibold ${
                    practicalTab === key
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {!practicalData ? (
            <p className="py-8 text-center text-sm text-slate-500">
              Loading practical assessment reports...
            </p>
          ) : practicalTab === 'INDIVIDUAL' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-700">
                    <th className="px-3 py-2">Adm No</th>
                    <th className="px-3 py-2">Student</th>
                    <th className="px-3 py-2">Form</th>
                    <th className="px-3 py-2">Subject</th>
                    <th className="px-3 py-2">Paper Raw Marks</th>
                    <th className="px-3 py-2 text-right">Theory %</th>
                    <th className="px-3 py-2 text-right">Practical %</th>
                    <th className="px-3 py-2 text-right">Final %</th>
                    <th className="px-3 py-2 text-center">Grade</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {practicalData.individualPracticalRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-6 text-center text-slate-500">
                        No practical-bearing subject entries recorded for this cohort yet.
                      </td>
                    </tr>
                  ) : (
                    practicalData.individualPracticalRows.map((row, idx) => (
                      <tr key={`${row.studentId}-${row.subjectId}-${idx}`}>
                        <td className="font-mono-tabular px-3 py-2 font-semibold">{row.admissionNumber}</td>
                        <td className="px-3 py-2 font-medium text-slate-900">{row.studentName}</td>
                        <td className="px-3 py-2 text-slate-600">{row.className}</td>
                        <td className="px-3 py-2">
                          <span className="font-mono-tabular font-semibold">{row.subjectCode}</span> · {row.subjectName}
                        </td>
                        <td className="font-mono-tabular px-3 py-2 text-[11px] text-slate-600">
                          {row.components
                            .map((c) => `${c.paperCode}: ${c.rawScore ?? c.status}/${c.maxMarks}`)
                            .join(' · ')}
                        </td>
                        <td className="font-mono-tabular px-3 py-2 text-right">
                          {row.theoryPercent !== null ? `${row.theoryPercent.toFixed(1)}%` : '—'}
                        </td>
                        <td className="font-mono-tabular px-3 py-2 text-right font-semibold text-emerald-900">
                          {row.practicalPercent !== null ? `${row.practicalPercent.toFixed(1)}%` : 'I'}
                        </td>
                        <td className="font-mono-tabular px-3 py-2 text-right font-bold">
                          {row.finalPercent !== null ? `${row.finalPercent.toFixed(1)}%` : '—'}
                        </td>
                        <td className="font-mono-tabular px-3 py-2 text-center font-bold">{row.grade}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : practicalTab === 'COMPARISON' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-700">
                    <th className="px-3 py-2">Code</th>
                    <th className="px-3 py-2">Subject</th>
                    <th className="px-3 py-2 text-right">Theory Mean %</th>
                    <th className="px-3 py-2 text-right">Practical Mean %</th>
                    <th className="px-3 py-2 text-right">Final Mean %</th>
                    <th className="px-3 py-2 text-right">Practical − Theory Gap</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {practicalData.theoryVsPracticalComparison.map((row) => (
                    <tr key={row.subjectCode}>
                      <td className="font-mono-tabular px-3 py-2 font-semibold">{row.subjectCode}</td>
                      <td className="px-3 py-2 font-medium text-slate-900">{row.subjectName}</td>
                      <td className="font-mono-tabular px-3 py-2 text-right">
                        {row.theoryMean !== null ? `${row.theoryMean}%` : '—'}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right font-semibold text-emerald-900">
                        {row.practicalMean !== null ? `${row.practicalMean}%` : '—'}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right font-bold">
                        {row.finalMean !== null ? `${row.finalMean}%` : '—'}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right">
                        {row.difference !== null
                          ? `${row.difference > 0 ? '+' : ''}${row.difference}%`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : practicalTab === 'SUBJECT' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-700">
                    <th className="px-3 py-2">Subject</th>
                    <th className="px-3 py-2 text-right">Reg</th>
                    <th className="px-3 py-2 text-right">Theory Sat</th>
                    <th className="px-3 py-2 text-right">Prac Sat</th>
                    <th className="px-3 py-2 text-right">Missing Prac</th>
                    <th className="px-3 py-2 text-right">Prac Mean %</th>
                    <th className="px-3 py-2 text-right">High / Low Prac</th>
                    <th className="px-3 py-2 text-right">Pass Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {practicalData.subjectPracticalAnalysis.map((s) => (
                    <tr key={s.subjectId}>
                      <td className="px-3 py-2 font-medium text-slate-900">
                        <span className="font-mono-tabular font-semibold">{s.subjectCode}</span> · {s.subjectName}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right">{s.registered}</td>
                      <td className="font-mono-tabular px-3 py-2 text-right">{s.theorySat}</td>
                      <td className="font-mono-tabular px-3 py-2 text-right">{s.practicalSat}</td>
                      <td className="font-mono-tabular px-3 py-2 text-right font-semibold text-amber-800">
                        {s.missingPractical}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right font-semibold text-emerald-900">
                        {s.practicalMean !== null ? `${s.practicalMean}%` : '—'}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right">
                        {s.highestPractical !== null ? `${s.highestPractical}% / ${s.lowestPractical}%` : '—'}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right font-bold">
                        {s.passRate !== null ? `${s.passRate}%` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : practicalTab === 'CLASS' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-700">
                    <th className="px-3 py-2">Class / Form</th>
                    <th className="px-3 py-2 text-right">Students Evaluated</th>
                    <th className="px-3 py-2 text-right">Completed Practicals</th>
                    <th className="px-3 py-2 text-right">Missing Practicals</th>
                    <th className="px-3 py-2 text-right">Avg Theory %</th>
                    <th className="px-3 py-2 text-right">Avg Practical %</th>
                    <th className="px-3 py-2 text-right">Avg Final %</th>
                    <th className="px-3 py-2 text-right">Pass Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {practicalData.classPracticalAnalysis.map((c) => (
                    <tr key={c.className}>
                      <td className="px-3 py-2 font-semibold text-slate-900">{c.className}</td>
                      <td className="font-mono-tabular px-3 py-2 text-right">{c.studentsEvaluated}</td>
                      <td className="font-mono-tabular px-3 py-2 text-right">{c.completedPracticalEntries}</td>
                      <td className="font-mono-tabular px-3 py-2 text-right font-semibold text-amber-800">
                        {c.missingPracticalCount}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right">
                        {c.avgTheory !== null ? `${c.avgTheory}%` : '—'}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right font-semibold text-emerald-900">
                        {c.avgPractical !== null ? `${c.avgPractical}%` : '—'}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right font-bold">
                        {c.avgFinal !== null ? `${c.avgFinal}%` : '—'}
                      </td>
                      <td className="font-mono-tabular px-3 py-2 text-right font-bold">
                        {c.passRate !== null ? `${c.passRate}%` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : practicalTab === 'MISSING' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-700">
                    <th className="px-3 py-2">Adm No</th>
                    <th className="px-3 py-2">Student Name</th>
                    <th className="px-3 py-2">Form</th>
                    <th className="px-3 py-2">Subject</th>
                    <th className="px-3 py-2">Practical Paper</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {practicalData.missingPracticalRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-500">
                        No missing practical marks detected in this cohort.
                      </td>
                    </tr>
                  ) : (
                    practicalData.missingPracticalRows.map((m, idx) => (
                      <tr key={`${m.studentId}-${m.paperCode}-${idx}`}>
                        <td className="font-mono-tabular px-3 py-2 font-semibold">{m.admissionNumber}</td>
                        <td className="px-3 py-2 font-medium text-slate-900">{m.studentName}</td>
                        <td className="px-3 py-2 text-slate-600">{m.className}</td>
                        <td className="px-3 py-2">
                          <span className="font-mono-tabular">{m.subjectCode}</span> · {m.subjectName}
                        </td>
                        <td className="font-mono-tabular px-3 py-2">
                          {m.paperCode} · {m.componentName}
                        </td>
                        <td className="px-3 py-2 font-semibold text-amber-800">{m.status}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {(
                [
                  ['Top 10 Overall', practicalData.topRankings.overallTop10],
                  ['Top 10 Boys', practicalData.topRankings.boysTop10],
                  ['Top 10 Girls', practicalData.topRankings.girlsTop10],
                ] as const
              ).map(([title, list]) => (
                <div key={title} className="rounded-lg border border-slate-200 p-4">
                  <h3 className="text-sm font-bold text-slate-900">{title}</h3>
                  <table className="mt-2 w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-1.5">#</th>
                        <th className="py-1.5">Student</th>
                        <th className="py-1.5 text-right">Avg</th>
                        <th className="py-1.5 text-right">Div</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {list.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-4 text-center text-slate-500">
                            No graded candidates.
                          </td>
                        </tr>
                      ) : (
                        list.map((st, idx) => (
                          <tr key={st.studentId}>
                            <td className="font-mono-tabular py-1.5 font-bold">{idx + 1}</td>
                            <td className="py-1.5">
                              <p className="font-medium text-slate-900">{st.fullName}</p>
                              <p className="font-mono-tabular text-[10px] text-slate-500">
                                {st.admissionNumber} · {st.className}
                              </p>
                            </td>
                            <td className="font-mono-tabular py-1.5 text-right">
                              {st.averageMark !== null ? `${st.averageMark}%` : '—'}
                            </td>
                            <td className="font-mono-tabular py-1.5 text-right font-semibold text-emerald-900">
                              {st.division} ({st.nectaPoints})
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
