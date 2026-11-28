import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FlaskConical,
  History,
  Save,
  Upload,
} from 'lucide-react';
import { apiDownloadFile, apiRequest } from '../lib/api.ts';
import { downloadCsv, downloadExcelWorkbook, sanitizeFilename } from '../lib/downloadHelpers.ts';
import {
  computeSubjectFinalFromComponents,
  DEFAULT_A_LEVEL_RULES,
  DEFAULT_O_LEVEL_RULES,
  resolveGradeBand,
} from '../shared/nectaEngine.ts';
import type {
  AssessmentComponentType,
  ComponentMarkInput,
  MarkStatus,
  SubjectAssessmentFormat,
  UserProfile,
} from '../shared/types.ts';

interface ComponentEntryCell {
  componentId: number;
  paperCode: string;
  componentName: string;
  componentType: AssessmentComponentType;
  maxMarks: number;
  weightPercent: number | null;
  isRequired: boolean;
  rawScore: number | null;
  percentScore: number | null;
  status: MarkStatus;
  entered_at: string | null;
  modified_at: string | null;
}

interface MarksSheetRow {
  student_id: number;
  admission_number: string;
  full_name: string;
  gender: 'M' | 'F';
  score: number | null;
  status: MarkStatus;
  entered_at: string | null;
  modified_at: string | null;
  components: ComponentEntryCell[];
}

interface MissingMarkRow {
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
}

interface MarksAuditRow {
  id: number;
  admission_number: string;
  student_name: string;
  subject_code: string;
  paper_code: string | null;
  component_name: string | null;
  previous_score: number | null;
  new_score: number | null;
  previous_status: string | null;
  new_status: string;
  changed_by_name: string | null;
  changed_at: string;
  reason: string | null;
}

interface ExamMeta {
  id: number;
  name: string;
  exam_type: string;
  level: 'O_LEVEL' | 'A_LEVEL';
  academic_year_id: number;
  academic_year_name?: string;
  marks_entry_open: number;
}

interface AcademicYearRef {
  id: number;
  name: string;
  is_current: number;
}

interface ClassRef {
  id: number;
  name: string;
  stream: string;
  form_level: number;
  level: string;
  academic_year_id: number;
}

interface SubjectRef {
  id: number;
  code: string;
  name: string;
  level: string;
}

export function MarksEntryModule({ user }: { user: UserProfile }) {
  const [tab, setTab] = useState<'ENTRY' | 'MISSING' | 'AUDIT'>('ENTRY');
  const [componentSection, setComponentSection] = useState<string>('ALL_MATRIX');

  const [years, setYears] = useState<AcademicYearRef[]>([]);
  const [exams, setExams] = useState<ExamMeta[]>([]);
  const [classes, setClasses] = useState<ClassRef[]>([]);
  const [subjects, setSubjects] = useState<SubjectRef[]>([]);

  const [yearId, setYearId] = useState<number | ''>('');
  const [examId, setExamId] = useState<number | ''>('');
  const [formLevel, setFormLevel] = useState<number | ''>('');
  const [classId, setClassId] = useState<number | ''>('');
  const [subjectId, setSubjectId] = useState<number | ''>('');
  const [reason, setReason] = useState('Examination marks entry');

  const [assessmentFormat, setAssessmentFormat] = useState<SubjectAssessmentFormat | null>(null);
  const [rows, setRows] = useState<MarksSheetRow[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [dirty, setDirty] = useState(false);

  const [missingRows, setMissingRows] = useState<MissingMarkRow[]>([]);
  const [missingSummary, setMissingSummary] = useState({
    totalMissing: 0,
    missingPracticalCount: 0,
    missingTheoryCount: 0,
  });
  const [missingFilter, setMissingFilter] = useState<'ALL' | 'PRACTICAL' | 'THEORY'>('ALL');
  const [auditRows, setAuditRows] = useState<MarksAuditRow[]>([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Import state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<{
    ok: boolean;
    matchedUpdates: number;
    matchedColumns: string[];
    errors: Array<{ row: number; admissionNumber: string; message: string }>;
    preview: Array<{
      admissionNumber: string;
      studentName: string;
      paperCode: string;
      rawScore: number | null;
      status: MarkStatus;
    }>;
  } | null>(null);

  useEffect(() => {
    Promise.all([
      apiRequest<{ examinations: ExamMeta[] }>('/api/examinations'),
      apiRequest<{ years: AcademicYearRef[]; classes: ClassRef[]; subjects: SubjectRef[] }>(
        '/api/academic/overview'
      ),
    ])
      .then(([exRes, acRes]) => {
        setYears(acRes.years);
        setExams(exRes.examinations);
        setClasses(acRes.classes);
        setSubjects(acRes.subjects);
        const currYear = acRes.years.find((y) => y.is_current) || acRes.years[0];
        if (currYear) setYearId(currYear.id);
        const firstExam =
          exRes.examinations.find((e) => !currYear || e.academic_year_id === currYear.id) ||
          exRes.examinations[0];
        if (firstExam) setExamId(firstExam.id);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Unable to load marks entry setup.');
      });
  }, []);

  const filteredExams = useMemo(
    () => exams.filter((e) => (!yearId ? true : e.academic_year_id === yearId)),
    [exams, yearId]
  );

  const selectedExam = exams.find((e) => e.id === examId);

  const availableForms = useMemo(() => {
    const levelForms = selectedExam?.level === 'A_LEVEL' ? [5, 6] : [1, 2, 3, 4];
    const roman = ['I', 'II', 'III', 'IV', 'V', 'VI'];
    return levelForms.map((fl) => ({ level: fl, label: `Form ${roman[fl - 1]}` }));
  }, [selectedExam]);

  const availableClasses = useMemo(
    () =>
      classes.filter(
        (c) =>
          (!selectedExam ||
            (c.level === selectedExam.level && c.academic_year_id === selectedExam.academic_year_id)) &&
          (!formLevel || c.form_level === formLevel)
      ),
    [classes, selectedExam, formLevel]
  );

  const availableSubjects = useMemo(
    () =>
      subjects.filter(
        (s) => !selectedExam || s.level === selectedExam.level || s.level === 'BOTH'
      ),
    [subjects, selectedExam]
  );

  async function loadSheet() {
    if (!examId || !classId || !subjectId) return;
    setLoading(true);
    setError(null);
    setNotice(null);
    setImportPreview(null);
    try {
      const res = await apiRequest<{
        assessmentFormat: SubjectAssessmentFormat | null;
        students: MarksSheetRow[];
        canEdit: boolean;
      }>(`/api/examinations/${examId}/marks-sheet?classId=${classId}&subjectId=${subjectId}`);
      setAssessmentFormat(res.assessmentFormat);
      setRows(res.students);
      setCanEdit(res.canEdit);
      setDirty(false);
      setComponentSection('ALL_MATRIX');
    } catch (err: unknown) {
      setRows([]);
      setAssessmentFormat(null);
      setError(err instanceof Error ? err.message : 'Unable to load marks sheet.');
    } finally {
      setLoading(false);
    }
  }

  async function loadMissing() {
    if (!examId) return;
    try {
      const res = await apiRequest<{
        totalMissing: number;
        missingPracticalCount: number;
        missingTheoryCount: number;
        missingRows: MissingMarkRow[];
      }>(`/api/examinations/${examId}/missing-marks`);
      setMissingRows(res.missingRows);
      setMissingSummary({
        totalMissing: res.totalMissing,
        missingPracticalCount: res.missingPracticalCount ?? 0,
        missingTheoryCount: res.missingTheoryCount ?? 0,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load missing marks.');
    }
  }

  useEffect(() => {
    if (tab === 'ENTRY' && examId && classId && subjectId) {
      void loadSheet();
    } else if (tab === 'MISSING' && examId) {
      void loadMissing();
    } else if (tab === 'AUDIT' && examId) {
      apiRequest<{ history: MarksAuditRow[] }>(`/api/examinations/${examId}/marks-audit`)
        .then((res) => setAuditRows(res.history))
        .catch((err: unknown) =>
          setError(err instanceof Error ? err.message : 'Failed to load audit trail.')
        );
    }
  }, [tab, examId, classId, subjectId]);

  function computeLiveSummary(row: MarksSheetRow): {
    finalScore: number | null;
    status: MarkStatus;
    grade: string;
    missingCodes: string[];
  } {
    if (!assessmentFormat || row.components.length === 0) {
      const g =
        row.status === 'PRESENT' && row.score !== null
          ? resolveGradeBand(
              row.score,
              selectedExam?.level === 'A_LEVEL'
                ? DEFAULT_A_LEVEL_RULES.gradeBands
                : DEFAULT_O_LEVEL_RULES.gradeBands
            ).grade
          : row.status === 'ABSENT'
            ? 'X'
            : row.status === 'EXEMPTED'
              ? 'EX'
              : 'I';
      return { finalScore: row.score, status: row.status, grade: g, missingCodes: [] };
    }

    const inputs: ComponentMarkInput[] = row.components.map((c) => ({
      componentId: c.componentId,
      paperCode: c.paperCode,
      componentName: c.componentName,
      componentType: c.componentType,
      maxMarks: c.maxMarks,
      weightPercent: c.weightPercent,
      isRequired: c.isRequired,
      rawScore: c.rawScore,
      status: c.status,
    }));

    const agg = computeSubjectFinalFromComponents(
      inputs,
      assessmentFormat.aggregationMode,
      assessmentFormat.requiresAllRequiredComponents
    );
    const grade =
      agg.status === 'PRESENT' && agg.finalScore !== null
        ? resolveGradeBand(
            agg.finalScore,
            selectedExam?.level === 'A_LEVEL'
              ? DEFAULT_A_LEVEL_RULES.gradeBands
              : DEFAULT_O_LEVEL_RULES.gradeBands
          ).grade
        : agg.status === 'ABSENT'
          ? 'X'
          : agg.status === 'EXEMPTED'
            ? 'EX'
            : 'I';

    return {
      finalScore: agg.finalScore,
      status: agg.status,
      grade,
      missingCodes: agg.missingComponentCodes,
    };
  }

  function updateComponentCell(
    studentId: number,
    componentId: number,
    patch: Partial<ComponentEntryCell>
  ) {
    setDirty(true);
    setRows((prev) =>
      prev.map((r) => {
        if (r.student_id !== studentId) return r;
        const nextComponents = r.components.map((c) => {
          if (c.componentId !== componentId) return c;
          const updated = { ...c, ...patch };
          const pct =
            updated.status === 'PRESENT' &&
            updated.rawScore !== null &&
            updated.maxMarks > 0
              ? Math.round((updated.rawScore / updated.maxMarks) * 10000) / 100
              : null;
          return { ...updated, percentScore: pct };
        });
        return { ...r, components: nextComponents };
      })
    );
  }

  function updateLegacyRow(studentId: number, patch: Partial<MarksSheetRow>) {
    setDirty(true);
    setRows((prev) => prev.map((r) => (r.student_id === studentId ? { ...r, ...patch } : r)));
  }

  function applyBulkIncompleteToBlank() {
    setDirty(true);
    setRows((prev) =>
      prev.map((r) => ({
        ...r,
        components: r.components.map((c) =>
          c.rawScore === null && c.status !== 'ABSENT' && c.status !== 'EXEMPTED'
            ? { ...c, status: 'INCOMPLETE' as MarkStatus }
            : c
        ),
      }))
    );
    setNotice('Marked all unfilled entries as Incomplete (I).');
  }

  async function handleSaveMarks() {
    if (!examId || !classId || !subjectId) return;
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const hasComponents = Boolean(assessmentFormat && assessmentFormat.components.length > 0);
      const selectedCompId =
        componentSection.startsWith('COMP:') ? Number(componentSection.slice(5)) : null;

      let body: Record<string, unknown>;
      if (hasComponents && selectedCompId) {
        body = {
          classId,
          subjectId,
          componentId: selectedCompId,
          reason,
          entries: rows.map((r) => {
            const cell = r.components.find((c) => c.componentId === selectedCompId);
            return {
              studentId: r.student_id,
              rawScore: cell?.status === 'PRESENT' ? cell.rawScore : null,
              status: cell?.status ?? 'INCOMPLETE',
            };
          }),
        };
      } else if (hasComponents) {
        body = {
          classId,
          subjectId,
          reason,
          entries: rows.map((r) => ({
            studentId: r.student_id,
            components: r.components.map((c) => ({
              componentId: c.componentId,
              rawScore: c.status === 'PRESENT' ? c.rawScore : null,
              status: c.status,
            })),
          })),
        };
      } else {
        body = {
          classId,
          subjectId,
          reason,
          entries: rows.map((r) => ({
            studentId: r.student_id,
            score: r.status === 'PRESENT' ? r.score : null,
            status: r.status,
          })),
        };
      }

      const res = await apiRequest<{ message: string }>(`/api/examinations/${examId}/marks`, {
        method: 'POST',
        body,
      });
      setDirty(false);
      setNotice(res.message);
      await loadSheet();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save marks.');
    } finally {
      setLoading(false);
    }
  }

  async function handleDownloadTemplate(format: 'xlsx' | 'csv') {
    if (!examId || !classId || !subjectId) return;
    setError(null);
    try {
      await apiDownloadFile(
        `/api/examinations/${examId}/marks/template?classId=${classId}&subjectId=${subjectId}&format=${format}`,
        `Marks_Template.${format}`
      );
      setNotice(`Downloaded ${format.toUpperCase()} marks entry template.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to download template.');
    }
  }

  async function handleImportPreview(file: File) {
    if (!examId || !classId || !subjectId) return;
    setError(null);
    setNotice(null);
    setImportFile(file);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('classId', String(classId));
    fd.append('subjectId', String(subjectId));
    fd.append('dryRun', 'true');
    try {
      const res = await apiRequest<NonNullable<typeof importPreview>>(
        `/api/examinations/${examId}/marks/import`,
        { method: 'POST', body: fd, isFormData: true }
      );
      setImportPreview(res);
    } catch (err: unknown) {
      setImportPreview(null);
      setError(err instanceof Error ? err.message : 'Failed to validate uploaded marks file.');
    }
  }

  async function handleConfirmImport() {
    if (!examId || !classId || !subjectId || !importFile) return;
    setError(null);
    setLoading(true);
    const fd = new FormData();
    fd.append('file', importFile);
    fd.append('classId', String(classId));
    fd.append('subjectId', String(subjectId));
    fd.append('reason', reason || 'Bulk Excel/CSV marks import');
    try {
      const res = await apiRequest<{ message: string }>(
        `/api/examinations/${examId}/marks/import`,
        { method: 'POST', body: fd, isFormData: true }
      );
      setImportFile(null);
      setImportPreview(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setNotice(res.message);
      await loadSheet();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setLoading(false);
    }
  }

  const visibleComponents = useMemo(() => {
    const all = assessmentFormat?.components ?? [];
    if (componentSection === 'ALL_MATRIX') return all;
    if (componentSection === 'THEORY') return all.filter((c) => c.componentType === 'THEORY');
    if (componentSection === 'PRACTICAL') return all.filter((c) => c.componentType === 'PRACTICAL');
    if (componentSection === 'OTHER')
      return all.filter((c) => c.componentType === 'OTHER' || c.componentType === 'CA');
    if (componentSection.startsWith('COMP:')) {
      const id = Number(componentSection.slice(5));
      return all.filter((c) => c.id === id);
    }
    return all;
  }, [assessmentFormat, componentSection]);

  const missingComponentCount = useMemo(() => {
    let count = 0;
    for (const r of rows) {
      const live = computeLiveSummary(r);
      if (live.missingCodes.length > 0 || live.status === 'INCOMPLETE') count++;
    }
    return count;
  }, [rows, assessmentFormat, selectedExam]);

  const filteredMissingRows = useMemo(() => {
    if (missingFilter === 'PRACTICAL') {
      return missingRows.filter((m) => m.componentType === 'PRACTICAL');
    }
    if (missingFilter === 'THEORY') {
      return missingRows.filter((m) => m.componentType === 'THEORY');
    }
    return missingRows;
  }, [missingRows, missingFilter]);

  const canViewAudit =
    user.roles.includes('IT_ADMIN') ||
    user.permissions.includes('exams.marks.verify') ||
    user.permissions.includes('system.audit.view');

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Theory, Practical & Assessment Marks Entry
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Enter marks per paper using NECTA subject formats or bulk Excel/CSV import. Missing required theory or practical papers keep the subject Incomplete (I) and never convert to zero.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            <button
              onClick={() => setTab('ENTRY')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                tab === 'ENTRY' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Marks Entry
            </button>
            {(user.roles.includes('IT_ADMIN') || user.permissions.includes('exams.marks.verify')) && (
              <button
                onClick={() => setTab('MISSING')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  tab === 'MISSING' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Missing Marks
              </button>
            )}
            {canViewAudit && (
              <button
                onClick={() => setTab('AUDIT')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  tab === 'AUDIT' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Marks Audit Trail
              </button>
            )}
          </div>
        </div>

        {/* Cascaded Filters */}
        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Academic Year</label>
            <select
              value={yearId}
              onChange={(e) => {
                const nextYear = e.target.value ? Number(e.target.value) : '';
                setYearId(nextYear);
                setExamId('');
                setFormLevel('');
                setClassId('');
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Years</option>
              {years.map((y) => (
                <option key={y.id} value={y.id}>
                  {y.name} {y.is_current ? '(Current)' : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Examination</label>
            <select
              value={examId}
              onChange={(e) => {
                setExamId(e.target.value ? Number(e.target.value) : '');
                setFormLevel('');
                setClassId('');
                setSubjectId('');
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Select Examination</option>
              {filteredExams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.name} ({ex.marks_entry_open ? 'Entry Open' : 'Closed'})
                </option>
              ))}
            </select>
          </div>
          {tab === 'ENTRY' && (
            <>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Form Level</label>
                <select
                  value={formLevel}
                  onChange={(e) => {
                    setFormLevel(e.target.value ? Number(e.target.value) : '');
                    setClassId('');
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">All Forms</option>
                  {availableForms.map((f) => (
                    <option key={f.level} value={f.level}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Class</label>
                <select
                  value={classId}
                  onChange={(e) => setClassId(e.target.value ? Number(e.target.value) : '')}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">Select Class</option>
                  {availableClasses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Subject</label>
                <select
                  value={subjectId}
                  onChange={(e) => setSubjectId(e.target.value ? Number(e.target.value) : '')}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">Select Subject</option>
                  {availableSubjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {tab === 'ENTRY' && (
        <div className="space-y-4">
          {/* Active Subject Assessment Structure Banner */}
          {assessmentFormat && examId && classId && subjectId && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                    <FlaskConical className="h-4 w-4 text-emerald-900" />
                    <span className="font-bold text-slate-900">{assessmentFormat.formatName}</span>
                    <span>·</span>
                    <span>
                      {assessmentFormat.sourceAuthority === 'OFFICIAL_NECTA'
                        ? 'Official NECTA Paper Structure'
                        : 'School Configurable Format'}
                    </span>
                    <span>·</span>
                    <span className="font-mono-tabular font-semibold text-emerald-900">
                      Aggregation:{' '}
                      {assessmentFormat.aggregationMode === 'WEIGHTED_COMPONENTS'
                        ? 'Weighted (%)'
                        : assessmentFormat.aggregationMode === 'SINGLE_PAPER'
                          ? 'Single Paper (0–100)'
                          : `Raw Sum / ${assessmentFormat.totalRawMarks} → 100%`}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    {assessmentFormat.components
                      .map(
                        (c) =>
                          `${c.paperCode} ${c.componentName} (${c.componentType}, Max ${c.maxMarks}${
                            c.durationMinutes ? `, ${c.durationMinutes} min` : ''
                          }${c.weightPercent !== null ? `, Wt ${c.weightPercent}%` : ''})`
                      )
                      .join(' · ')}
                  </p>
                  {assessmentFormat.notes && (
                    <p className="mt-1 text-[11px] text-slate-500">{assessmentFormat.notes}</p>
                  )}
                </div>

                {/* Component Section Switcher */}
                {assessmentFormat.components.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                    <button
                      onClick={() => setComponentSection('ALL_MATRIX')}
                      className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                        componentSection === 'ALL_MATRIX'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600'
                      }`}
                    >
                      Combined Matrix
                    </button>
                    {assessmentFormat.components.some((c) => c.componentType === 'THEORY') && (
                      <button
                        onClick={() => setComponentSection('THEORY')}
                        className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                          componentSection === 'THEORY'
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600'
                        }`}
                      >
                        Theory Only
                      </button>
                    )}
                    {assessmentFormat.components.some((c) => c.componentType === 'PRACTICAL') && (
                      <button
                        onClick={() => setComponentSection('PRACTICAL')}
                        className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                          componentSection === 'PRACTICAL'
                            ? 'bg-white text-emerald-950 shadow-sm'
                            : 'text-slate-600'
                        }`}
                      >
                        Practical Only
                      </button>
                    )}
                    {assessmentFormat.components.some(
                      (c) => c.componentType === 'OTHER' || c.componentType === 'CA'
                    ) && (
                      <button
                        onClick={() => setComponentSection('OTHER')}
                        className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                          componentSection === 'OTHER'
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600'
                        }`}
                      >
                        Other / Coursework
                      </button>
                    )}
                    {assessmentFormat.components.map((c) => (
                      <button
                        key={c.id}
                        onClick={() => setComponentSection(`COMP:${c.id}`)}
                        className={`font-mono-tabular whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                          componentSection === `COMP:${c.id}`
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600'
                        }`}
                      >
                        {c.paperCode}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Excel / CSV Bulk Import & Template Toolbar */}
          {examId && classId && subjectId && canEdit && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
                <div>
                  <h2 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                    Excel (.xlsx) & CSV Bulk Marks Template & Import
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Download the subject-specific paper template, fill Theory & Practical raw marks offline, validate, and import cleanly.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDownloadTemplate('xlsx')}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-800" />
                    Excel Template (.xlsx)
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadTemplate('csv')}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    CSV Template
                  </button>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-900 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-100">
                    <Upload className="h-3.5 w-3.5" />
                    Upload Excel / CSV
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".xlsx,.csv"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleImportPreview(f);
                      }}
                    />
                  </label>
                </div>
              </div>

              {importPreview && (
                <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-slate-900">
                      Validation Preview: {importPreview.matchedUpdates} component mark(s) matched across{' '}
                      {importPreview.matchedColumns.join(', ') || 'no columns'}
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setImportPreview(null);
                          setImportFile(null);
                          if (fileInputRef.current) fileInputRef.current.value = '';
                        }}
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700"
                      >
                        Cancel
                      </button>
                      {importPreview.ok && importPreview.matchedUpdates > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleConfirmImport()}
                          className="rounded bg-emerald-900 px-3 py-1 font-semibold text-white hover:bg-emerald-800"
                        >
                          Confirm & Import Marks
                        </button>
                      )}
                    </div>
                  </div>
                  {importPreview.errors.length > 0 && (
                    <div className="mt-2 space-y-1 text-red-700">
                      {importPreview.errors.slice(0, 8).map((er, i) => (
                        <p key={i}>
                          Row {er.row} ({er.admissionNumber}): {er.message}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Main Sheet */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            {!examId || !classId || !subjectId ? (
              <p className="py-8 text-center text-sm text-slate-500">
                Select an Academic Year, Examination, Class, and Subject above to load Theory & Practical marks entry.
              </p>
            ) : loading ? (
              <p className="py-8 text-center text-sm text-slate-500">Loading marks sheet...</p>
            ) : rows.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">
                No enrolled students found for this class and subject.
              </p>
            ) : (
              <>
                {missingComponentCount > 0 && (
                  <div className="mb-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                    <span>
                      <strong>{missingComponentCount}</strong> student(s) currently have incomplete Theory or Practical entries. Subjects missing required papers remain marked <strong>I (Incomplete)</strong>.
                    </span>
                  </div>
                )}

                <div className="mb-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Audit note / reason for entry"
                      className="w-64 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                    />
                    {canEdit && assessmentFormat && assessmentFormat.components.length > 0 && (
                      <button
                        type="button"
                        onClick={applyBulkIncompleteToBlank}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Mark Unfilled Incomplete (I)
                      </button>
                    )}
                    {dirty && (
                      <span className="text-xs font-semibold text-amber-700">
                        Unsaved changes
                      </span>
                    )}
                  </div>
                  {canEdit && (
                    <button
                      onClick={() => void handleSaveMarks()}
                      disabled={loading}
                      className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                    >
                      <Save className="h-4 w-4" />
                      Save & Calculate Final Marks
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto">
                  {assessmentFormat && assessmentFormat.components.length > 0 ? (
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                          <th className="px-3 py-2.5">Admission No.</th>
                          <th className="px-3 py-2.5">Student Name</th>
                          {visibleComponents.map((comp) => (
                            <th key={comp.id} className="px-3 py-2.5">
                              <span className="font-mono-tabular block text-slate-900">
                                {comp.paperCode} · {comp.componentType}
                              </span>
                              <span className="font-normal text-[11px] text-slate-500">
                                {comp.componentName} (Max {comp.maxMarks})
                              </span>
                            </th>
                          ))}
                          <th className="px-3 py-2.5 text-right">Final Mark (%)</th>
                          <th className="px-3 py-2.5 text-center">Grade</th>
                          <th className="px-3 py-2.5">Missing / Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {rows.map((r) => {
                          const live = computeLiveSummary(r);
                          return (
                            <tr key={r.student_id}>
                              <td className="font-mono-tabular whitespace-nowrap px-3 py-2.5 font-semibold text-slate-800">
                                {r.admission_number}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2.5 font-medium text-slate-900">
                                {r.full_name}
                              </td>
                              {visibleComponents.map((compDef) => {
                                const cell = r.components.find(
                                  (c) => c.componentId === compDef.id
                                ) || {
                                  componentId: compDef.id,
                                  paperCode: compDef.paperCode,
                                  componentName: compDef.componentName,
                                  componentType: compDef.componentType,
                                  maxMarks: compDef.maxMarks,
                                  weightPercent: compDef.weightPercent,
                                  isRequired: compDef.isRequired,
                                  rawScore: null,
                                  percentScore: null,
                                  status: 'INCOMPLETE' as MarkStatus,
                                  entered_at: null,
                                  modified_at: null,
                                };
                                return (
                                  <td key={compDef.id} className="px-3 py-2.5">
                                    <div className="flex items-center gap-1.5">
                                      <input
                                        type="number"
                                        min={0}
                                        max={compDef.maxMarks}
                                        step="0.5"
                                        disabled={!canEdit || cell.status === 'EXEMPTED' || cell.status === 'ABSENT'}
                                        value={
                                          cell.status === 'PRESENT' && cell.rawScore !== null
                                            ? cell.rawScore
                                            : ''
                                        }
                                        onChange={(e) => {
                                          const raw = e.target.value;
                                          if (raw === '') {
                                            updateComponentCell(r.student_id, compDef.id, {
                                              status: 'INCOMPLETE',
                                              rawScore: null,
                                            });
                                            return;
                                          }
                                          const parsed = Number(raw);
                                          if (!Number.isFinite(parsed)) return;
                                          const clamped = Math.max(
                                            0,
                                            Math.min(compDef.maxMarks, parsed)
                                          );
                                          updateComponentCell(r.student_id, compDef.id, {
                                            status: 'PRESENT',
                                            rawScore: clamped,
                                          });
                                        }}
                                        placeholder={`0–${compDef.maxMarks}`}
                                        className="font-mono-tabular w-20 rounded-md border border-slate-300 px-2 py-1 text-xs disabled:bg-slate-100"
                                      />
                                      <select
                                        disabled={!canEdit}
                                        value={cell.status}
                                        onChange={(e) => {
                                          const nextSt = e.target.value as MarkStatus;
                                          updateComponentCell(r.student_id, compDef.id, {
                                            status: nextSt,
                                            rawScore: nextSt === 'PRESENT' ? cell.rawScore : null,
                                          });
                                        }}
                                        className="rounded-md border border-slate-300 bg-white px-1.5 py-1 text-[11px]"
                                        title="Paper Status"
                                      >
                                        <option value="PRESENT">P</option>
                                        <option value="INCOMPLETE">I</option>
                                        <option value="ABSENT">X</option>
                                        <option value="EXEMPTED">EX</option>
                                      </select>
                                    </div>
                                  </td>
                                );
                              })}
                              <td className="font-mono-tabular px-3 py-2.5 text-right font-bold text-slate-900">
                                {live.finalScore !== null ? `${live.finalScore.toFixed(1)}%` : '—'}
                              </td>
                              <td className="font-mono-tabular px-3 py-2.5 text-center font-bold text-emerald-900">
                                {live.grade}
                              </td>
                              <td className="px-3 py-2.5 text-xs">
                                {live.missingCodes.length > 0 ? (
                                  <span className="font-semibold text-amber-800">
                                    Missing: {live.missingCodes.join(', ')}
                                  </span>
                                ) : live.status === 'PRESENT' ? (
                                  <span className="text-emerald-800">Complete</span>
                                ) : (
                                  <span className="text-slate-600">{live.status}</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ) : (
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                          <th className="px-3 py-2.5">Admission No.</th>
                          <th className="px-3 py-2.5">Student Name</th>
                          <th className="px-3 py-2.5">Status</th>
                          <th className="px-3 py-2.5">Score (0–100)</th>
                          <th className="px-3 py-2.5">Last Updated</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {rows.map((r) => (
                          <tr key={r.student_id}>
                            <td className="font-mono-tabular px-3 py-2.5 font-semibold text-slate-800">
                              {r.admission_number}
                            </td>
                            <td className="px-3 py-2.5 font-medium text-slate-900">{r.full_name}</td>
                            <td className="px-3 py-2.5">
                              <select
                                disabled={!canEdit}
                                value={r.status}
                                onChange={(e) => {
                                  const nextStatus = e.target.value as MarkStatus;
                                  updateLegacyRow(r.student_id, {
                                    status: nextStatus,
                                    score: nextStatus === 'PRESENT' ? r.score : null,
                                  });
                                }}
                                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium"
                              >
                                <option value="PRESENT">Present (Scored)</option>
                                <option value="INCOMPLETE">Incomplete / Missing (I)</option>
                                <option value="ABSENT">Absent (X)</option>
                                <option value="EXEMPTED">Exempted (EX)</option>
                              </select>
                            </td>
                            <td className="px-3 py-2.5">
                              <input
                                type="number"
                                min={0}
                                max={100}
                                step="0.5"
                                disabled={!canEdit || r.status !== 'PRESENT'}
                                value={r.status === 'PRESENT' && r.score !== null ? r.score : ''}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  if (raw === '') {
                                    updateLegacyRow(r.student_id, {
                                      status: 'INCOMPLETE',
                                      score: null,
                                    });
                                    return;
                                  }
                                  const parsed = Number(raw);
                                  if (!Number.isFinite(parsed)) return;
                                  const clamped = Math.max(0, Math.min(100, parsed));
                                  updateLegacyRow(r.student_id, {
                                    status: 'PRESENT',
                                    score: clamped,
                                  });
                                }}
                                placeholder={r.status === 'PRESENT' ? '0–100' : '—'}
                                className="font-mono-tabular w-28 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-100"
                              />
                            </td>
                            <td className="font-mono-tabular px-3 py-2.5 text-xs text-slate-500">
                              {r.modified_at || r.entered_at || 'Not entered'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {tab === 'MISSING' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Missing / Incomplete Marks Report ({filteredMissingRows.length})
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Total Missing: {missingSummary.totalMissing} · Missing Practical:{' '}
                <strong className="text-amber-800">{missingSummary.missingPracticalCount}</strong> ·
                Missing Theory: <strong>{missingSummary.missingTheoryCount}</strong>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={missingFilter}
                onChange={(e) =>
                  setMissingFilter(e.target.value as 'ALL' | 'PRACTICAL' | 'THEORY')
                }
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              >
                <option value="ALL">All Missing Marks</option>
                <option value="PRACTICAL">Missing Practical Only</option>
                <option value="THEORY">Missing Theory Only</option>
              </select>
              <button
                type="button"
                disabled={filteredMissingRows.length === 0}
                onClick={() =>
                  void downloadExcelWorkbook(
                    [
                      {
                        name: 'Missing Marks',
                        headers: ['Admission No', 'Student', 'Class', 'Subject', 'Paper Code', 'Status'],
                        rows: filteredMissingRows.map((m) => [
                          m.admissionNumber,
                          m.studentName,
                          m.className,
                          `${m.subjectCode} ${m.subjectName}`,
                          m.componentCode || 'ALL',
                          m.status,
                        ]),
                      },
                    ],
                    sanitizeFilename(`Mabira_Missing_Marks_${selectedExam?.name || 'Exam'}`)
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-900 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-950 disabled:opacity-50"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                Excel (.xlsx)
              </button>
              <button
                type="button"
                disabled={filteredMissingRows.length === 0}
                onClick={() =>
                  downloadCsv(
                    ['Admission No', 'Student', 'Class', 'Subject', 'Paper Code', 'Status'],
                    filteredMissingRows.map((m) => [
                      m.admissionNumber,
                      m.studentName,
                      m.className,
                      `${m.subjectCode} ${m.subjectName}`,
                      m.componentCode || 'ALL',
                      m.status,
                    ]),
                    sanitizeFilename(`Mabira_Missing_Marks_${selectedExam?.name || 'Exam'}`)
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-50"
              >
                CSV
              </button>
            </div>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-2">Admission No.</th>
                  <th className="py-2">Student</th>
                  <th className="py-2">Class</th>
                  <th className="py-2">Subject</th>
                  <th className="py-2">Paper / Component</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredMissingRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-xs text-slate-500">
                      All registered student marks are accounted for in this view.
                    </td>
                  </tr>
                ) : (
                  filteredMissingRows.map((m, idx) => (
                    <tr key={`${m.studentId}-${m.subjectCode}-${m.componentCode ?? 'all'}-${idx}`}>
                      <td className="font-mono-tabular py-2 font-semibold">{m.admissionNumber}</td>
                      <td className="py-2">{m.studentName}</td>
                      <td className="py-2 text-xs text-slate-600">{m.className}</td>
                      <td className="py-2 text-xs">
                        <span className="font-mono-tabular">{m.subjectCode}</span> · {m.subjectName}
                      </td>
                      <td className="font-mono-tabular py-2 text-xs text-slate-700">
                        {m.componentCode ? `${m.componentCode} · ${m.componentName}` : 'Subject Total'}
                      </td>
                      <td className="py-2 text-xs font-semibold text-amber-800">{m.status}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'AUDIT' && canViewAudit && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-slate-600" />
            <h2 className="text-sm font-bold text-slate-900">
              Original vs Modified Marks Audit History (Theory, Practical & Final)
            </h2>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-2">Timestamp</th>
                  <th className="py-2">Student</th>
                  <th className="py-2">Subject · Paper</th>
                  <th className="py-2">Original</th>
                  <th className="py-2">Updated</th>
                  <th className="py-2">Staff & Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditRows.map((a) => (
                  <tr key={a.id}>
                    <td className="font-mono-tabular py-2 text-xs text-slate-500">{a.changed_at}</td>
                    <td className="py-2">
                      <span className="font-medium text-slate-900">{a.student_name}</span>
                      <span className="ml-1.5 font-mono-tabular text-xs text-slate-500">
                        {a.admission_number}
                      </span>
                    </td>
                    <td className="font-mono-tabular py-2 text-xs">
                      {a.subject_code}
                      {a.paper_code ? ` · ${a.paper_code}` : ''}
                    </td>
                    <td className="font-mono-tabular py-2 text-xs text-slate-500">
                      {a.previous_status
                        ? `${a.previous_status} (${a.previous_score ?? '—'})`
                        : 'New Entry'}
                    </td>
                    <td className="font-mono-tabular py-2 text-xs font-semibold text-emerald-900">
                      {a.new_status} ({a.new_score ?? '—'})
                    </td>
                    <td className="py-2 text-xs text-slate-600">
                      {a.changed_by_name || 'Staff'} · {a.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
