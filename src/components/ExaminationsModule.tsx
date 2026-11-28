import { useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  CheckCircle2,
  FlaskConical,
  Lock,
  Plus,
  Send,
  Settings2,
  Unlock,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type {
  AggregationMode,
  AssessmentComponentDef,
  GradingRuleConfig,
  SubjectAssessmentFormat,
  UserProfile,
} from '../shared/types.ts';

interface ExamItem {
  id: number;
  name: string;
  exam_type: string;
  is_official_necta: number;
  level: 'O_LEVEL' | 'A_LEVEL';
  academic_year_name: string;
  grading_profile_name: string;
  start_date: string;
  end_date: string;
  marks_entry_open: number;
  status: string;
  headmaster_comment: string | null;
  approved_by_name: string | null;
}

interface GradingProfile {
  id: number;
  name: string;
  level: 'O_LEVEL' | 'A_LEVEL';
  exam_category: string;
  rules_json: string;
  verified_against_necta: number;
  verification_notes: string | null;
}

interface AcademicRefs {
  years: Array<{ id: number; name: string; is_current: number }>;
  subjects: Array<{ id: number; code: string; name: string; level: string }>;
  gradingProfiles: GradingProfile[];
}

export function ExaminationsModule({ user }: { user: UserProfile }) {
  const [exams, setExams] = useState<ExamItem[]>([]);
  const [refs, setRefs] = useState<AcademicRefs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create exam form
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [examType, setExamType] = useState('INTERNAL_TERMINAL');
  const [level, setLevel] = useState<'O_LEVEL' | 'A_LEVEL'>('O_LEVEL');
  const [yearId, setYearId] = useState<number | ''>('');
  const [profileId, setProfileId] = useState<number | ''>('');
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(new Date().toISOString().slice(0, 10));

  // Rules editor modal
  const [editingProfile, setEditingProfile] = useState<GradingProfile | null>(null);
  const [editingRules, setEditingRules] = useState<GradingRuleConfig | null>(null);
  const [editingNotes, setEditingNotes] = useState('');
  const [editingVerified, setEditingVerified] = useState(true);

  // Headmaster comment input per exam
  const [hmComments, setHmComments] = useState<Record<number, string>>({});

  // Assessment Formats & Practical Configuration
  const [formats, setFormats] = useState<SubjectAssessmentFormat[]>([]);
  const [formatLevelFilter, setFormatLevelFilter] = useState<'ALL' | 'O_LEVEL' | 'A_LEVEL'>('ALL');
  const [formatSearch, setFormatSearch] = useState('');
  const [practicalOnlyFilter, setPracticalOnlyFilter] = useState(false);
  const [editingFormat, setEditingFormat] = useState<SubjectAssessmentFormat | null>(null);
  const [editingComponents, setEditingComponents] = useState<AssessmentComponentDef[]>([]);

  // Per-Exam Subject Format Binding Modal
  const [bindingExam, setBindingExam] = useState<ExamItem | null>(null);
  const [examSubjectBindings, setExamSubjectBindings] = useState<
    Array<{
      subjectId: number;
      subjectCode: string;
      subjectName: string;
      effectiveFormat: SubjectAssessmentFormat | null;
      hasOverride: boolean;
    }>
  >([]);

  async function load() {
    try {
      const [exRes, acRes, fmtRes] = await Promise.all([
        apiRequest<{ examinations: ExamItem[] }>('/api/examinations'),
        apiRequest<AcademicRefs>('/api/academic/overview'),
        apiRequest<{ formats: SubjectAssessmentFormat[] }>('/api/assessment-formats'),
      ]);
      setExams(exRes.examinations);
      setRefs(acRes);
      setFormats(fmtRes.formats);
      const currYear = acRes.years.find((y) => y.is_current) || acRes.years[0];
      if (currYear && !yearId) setYearId(currYear.id);
      const matchProfile = acRes.gradingProfiles.find((p) => p.level === level);
      if (matchProfile && !profileId) setProfileId(matchProfile.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load examinations.');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    const match = refs?.gradingProfiles.find((p) => p.level === level);
    if (match) setProfileId(match.id);
  }, [level, refs]);

  const isAdmin = user.roles.includes('IT_ADMIN');
  const canCreate = isAdmin || user.permissions.includes('exams.create');
  const canVerify = isAdmin || user.permissions.includes('exams.marks.verify');
  const canSubmit = isAdmin || user.permissions.includes('exams.submit_for_approval');
  const canApprove = isAdmin || user.permissions.includes('exams.approve_reject');
  const canPublish = isAdmin || user.permissions.includes('exams.publish');
  const canEditRules = isAdmin || user.permissions.includes('exams.rules.manage');

  async function handleCreateExam(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/examinations', {
        method: 'POST',
        body: {
          name,
          exam_type: examType,
          level,
          academic_year_id: yearId,
          grading_profile_id: profileId,
          start_date: startDate,
          end_date: endDate,
        },
      });
      setName('');
      setShowCreate(false);
      setNotice('Examination created and marks entry opened.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create examination.');
    }
  }

  async function handleWorkflowAction(examId: number, action: string) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/examinations/${examId}/status`, {
        method: 'PATCH',
        body: { action, comment: hmComments[examId] || '' },
      });
      setNotice(`Examination updated (${action.replace(/_/g, ' ')}).`);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    }
  }

  function openRuleEditor(profile: GradingProfile) {
    setEditingProfile(profile);
    setEditingRules(JSON.parse(profile.rules_json) as GradingRuleConfig);
    setEditingNotes(profile.verification_notes || '');
    setEditingVerified(Boolean(profile.verified_against_necta));
  }

  async function saveRules() {
    if (!editingProfile || !editingRules) return;
    setError(null);
    try {
      await apiRequest(`/api/grading-profiles/${editingProfile.id}`, {
        method: 'PUT',
        body: {
          rules: editingRules,
          verification_notes: editingNotes,
          verified_against_necta: editingVerified,
        },
      });
      setEditingProfile(null);
      setNotice('Configurable examination rules updated.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update rules.');
    }
  }

  function openFormatEditor(fmt: SubjectAssessmentFormat) {
    setEditingFormat({ ...fmt });
    setEditingComponents(fmt.components.map((c) => ({ ...c })));
  }

  async function saveAssessmentFormat() {
    if (!editingFormat) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/assessment-formats/${editingFormat.id}`, {
        method: 'PUT',
        body: {
          formatName: editingFormat.formatName,
          aggregationMode: editingFormat.aggregationMode,
          requiresAllRequiredComponents: editingFormat.requiresAllRequiredComponents,
          notes: editingFormat.notes,
          components: editingComponents,
        },
      });
      setEditingFormat(null);
      setNotice(`Assessment format updated for ${editingFormat.subjectCode} (${editingFormat.level}).`);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update assessment format.');
    }
  }

  async function openExamFormatBindings(exam: ExamItem) {
    setError(null);
    try {
      const res = await apiRequest<{
        subjects: Array<{
          subjectId: number;
          subjectCode: string;
          subjectName: string;
          effectiveFormat: SubjectAssessmentFormat | null;
          hasOverride: boolean;
        }>;
      }>(`/api/examinations/${exam.id}/subject-formats`);
      setBindingExam(exam);
      setExamSubjectBindings(res.subjects);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load examination subject formats.');
    }
  }

  async function updateExamSubjectBinding(
    examId: number,
    subjectId: number,
    assessmentFormatId: number,
    aggregationModeOverride: AggregationMode | null
  ) {
    setError(null);
    try {
      await apiRequest(`/api/examinations/${examId}/subject-formats`, {
        method: 'PUT',
        body: {
          subjectId,
          assessmentFormatId,
          aggregationModeOverride,
        },
      });
      setNotice('Examination subject assessment structure updated and existing marks recalculated.');
      if (bindingExam) await openExamFormatBindings(bindingExam);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update examination subject format.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-6 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            Examinations, Approval Workflow & NECTA Rules
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Create internal and NECTA-style examinations, control marks-entry periods, submit verified results to the Headmaster, and configure grading scales.
          </p>
        </div>
        {canCreate && (
          <button
            onClick={() => setShowCreate(!showCreate)}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
          >
            <Plus className="h-4 w-4" />
            Create Examination
          </button>
        )}
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">{error}</div>}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {showCreate && canCreate && (
        <form onSubmit={handleCreateExam} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-base font-bold text-slate-900">New Examination Setup</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Examination Title</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Form IV Terminal Examination"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Category / Type</label>
              <select
                value={examType}
                onChange={(e) => setExamType(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="INTERNAL_MIDTERM">Internal School Midterm</option>
                <option value="INTERNAL_TERMINAL">Internal School Terminal</option>
                <option value="INTERNAL_ANNUAL">Internal School Annual</option>
                <option value="NECTA_MOCK">Regional / Joint Mock (NECTA Style)</option>
                <option value="NECTA_FTNA">NECTA FTNA (Form II)</option>
                <option value="NECTA_CSEE">NECTA CSEE (Form IV)</option>
                <option value="NECTA_ACSEE">NECTA ACSEE (Form VI)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Education Level</label>
              <select
                value={level}
                onChange={(e) => setLevel(e.target.value as 'O_LEVEL' | 'A_LEVEL')}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="O_LEVEL">Ordinary Level (Forms I–IV)</option>
                <option value="A_LEVEL">Advanced Level (Forms V–VI)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Academic Year</label>
              <select
                required
                value={yearId}
                onChange={(e) => setYearId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                {refs?.years.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Grading Rule Profile</label>
              <select
                required
                value={profileId}
                onChange={(e) => setProfileId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                {refs?.gradingProfiles
                  .filter((p) => p.level === level)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Start Date</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">End Date</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                />
              </div>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white"
            >
              Create Examination
            </button>
          </div>
        </form>
      )}

      {/* Examinations List */}
      <div className="space-y-4">
        {exams.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            No examinations created yet.
          </div>
        ) : (
          exams.map((ex) => (
            <div key={ex.id} className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-emerald-900">
                      {ex.is_official_necta ? 'Official NECTA Category' : 'Internal School Assessment'}
                    </span>
                    <span>·</span>
                    <span>{ex.level === 'O_LEVEL' ? 'O-Level (I–IV)' : 'A-Level (V–VI)'}</span>
                    <span>·</span>
                    <span className="font-mono-tabular">Year {ex.academic_year_name}</span>
                    <span>·</span>
                    <span className="font-mono-tabular">
                      {ex.start_date} to {ex.end_date}
                    </span>
                  </div>
                  <h3 className="mt-1 text-lg font-bold text-slate-900">{ex.name}</h3>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Rule Profile: {ex.grading_profile_name} · Workflow Status:{' '}
                    <strong className="text-slate-900">{ex.status.replace(/_/g, ' ')}</strong> · Marks Entry:{' '}
                    <strong>{ex.marks_entry_open ? 'Open' : 'Closed'}</strong>
                  </p>
                  {ex.headmaster_comment && (
                    <p className="mt-1 text-xs text-slate-700">
                      <strong>Headmaster Note:</strong> {ex.headmaster_comment}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {canEditRules && (
                    <button
                      onClick={() => void openExamFormatBindings(ex)}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <FlaskConical className="h-3.5 w-3.5" /> Paper & Practical Setup
                    </button>
                  )}
                  {(canCreate || canVerify) && (
                    <button
                      onClick={() => void handleWorkflowAction(ex.id, 'TOGGLE_MARKS_ENTRY')}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      {ex.marks_entry_open ? (
                        <>
                          <Lock className="h-3.5 w-3.5" /> Close Entry
                        </>
                      ) : (
                        <>
                          <Unlock className="h-3.5 w-3.5" /> Open Entry
                        </>
                      )}
                    </button>
                  )}
                  {canVerify && ex.status === 'MARKS_ENTRY' && (
                    <button
                      onClick={() => void handleWorkflowAction(ex.id, 'VERIFY')}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-700 px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50"
                    >
                      <Check className="h-3.5 w-3.5" /> Verify Marks
                    </button>
                  )}
                  {canSubmit && ['MARKS_ENTRY', 'VERIFIED', 'REJECTED'].includes(ex.status) && (
                    <button
                      onClick={() => void handleWorkflowAction(ex.id, 'SUBMIT_FOR_APPROVAL')}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      <Send className="h-3.5 w-3.5" /> Submit to Headmaster
                    </button>
                  )}
                  {canApprove &&
                    (ex.status === 'SUBMITTED_FOR_APPROVAL' ||
                      (isAdmin && ['MARKS_ENTRY', 'VERIFIED', 'REJECTED'].includes(ex.status))) && (
                      <>
                        <input
                          value={hmComments[ex.id] || ''}
                          onChange={(e) => setHmComments({ ...hmComments, [ex.id]: e.target.value })}
                          placeholder="Headmaster approval / rejection note..."
                          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                        />
                        <button
                          onClick={() => void handleWorkflowAction(ex.id, 'APPROVE')}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-emerald-900 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                        </button>
                        <button
                          onClick={() => void handleWorkflowAction(ex.id, 'REJECT')}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800 hover:bg-red-100"
                        >
                          <XCircle className="h-3.5 w-3.5" /> Reject
                        </button>
                      </>
                    )}
                  {canPublish && ex.status === 'APPROVED' && (
                    <button
                      onClick={() => void handleWorkflowAction(ex.id, 'PUBLISH')}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-amber-700 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-800"
                    >
                      Publish Official Results
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Configurable NECTA / TIE Grading Profiles */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Configurable NECTA & Internal Grading Profiles
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Future updates in NECTA / TIE regulations can be adjusted here without changing source code.
            </p>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          {refs?.gradingProfiles.map((gp) => (
            <div key={gp.id} className="flex flex-col justify-between rounded-lg border border-slate-200 p-4">
              <div>
                <p className="text-xs font-semibold text-emerald-900">
                  {gp.level === 'O_LEVEL' ? 'O-Level' : 'A-Level'} · {gp.exam_category}
                </p>
                <h3 className="mt-1 text-sm font-bold text-slate-900">{gp.name}</h3>
                <p className="mt-2 text-xs text-slate-600">{gp.verification_notes}</p>
              </div>
              {canEditRules && (
                <button
                  onClick={() => openRuleEditor(gp)}
                  className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-900 hover:underline"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  Configure Grade & Division Rules
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Rule Editor Modal */}
      {editingProfile && editingRules && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <h3 className="text-lg font-bold text-slate-900">Configure: {editingProfile.name}</h3>
            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Min Subjects for Division
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={editingRules.minSubjectsForDivision}
                    onChange={(e) =>
                      setEditingRules({
                        ...editingRules,
                        minSubjectsForDivision: Number(e.target.value),
                      })
                    }
                    className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="flex items-end">
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={editingRules.enforceGeneralStudiesPassCap}
                      onChange={(e) =>
                        setEditingRules({
                          ...editingRules,
                          enforceGeneralStudiesPassCap: e.target.checked,
                        })
                      }
                    />
                    Enforce A-Level General Studies pass cap (Div III max if F)
                  </label>
                </div>
              </div>

              <div>
                <p className="mb-2 text-xs font-semibold text-slate-700">Subject Grade Bands</p>
                <div className="space-y-2">
                  {editingRules.gradeBands.map((gb, idx) => (
                    <div key={gb.grade} className="grid grid-cols-4 items-center gap-2 text-xs">
                      <span className="font-mono-tabular font-bold">Grade {gb.grade}</span>
                      <input
                        type="number"
                        value={gb.minScore}
                        onChange={(e) => {
                          const next = [...editingRules.gradeBands];
                          next[idx] = { ...gb, minScore: Number(e.target.value) };
                          setEditingRules({ ...editingRules, gradeBands: next });
                        }}
                        className="font-mono-tabular rounded border border-slate-300 px-2 py-1"
                        title="Min Score"
                      />
                      <input
                        type="number"
                        value={Math.floor(gb.maxScore)}
                        onChange={(e) => {
                          const next = [...editingRules.gradeBands];
                          next[idx] = { ...gb, maxScore: Number(e.target.value) + 0.999 };
                          setEditingRules({ ...editingRules, gradeBands: next });
                        }}
                        className="font-mono-tabular rounded border border-slate-300 px-2 py-1"
                        title="Max Score"
                      />
                      <input
                        type="number"
                        value={gb.nectaPoints}
                        onChange={(e) => {
                          const next = [...editingRules.gradeBands];
                          next[idx] = { ...gb, nectaPoints: Number(e.target.value) };
                          setEditingRules({ ...editingRules, gradeBands: next });
                        }}
                        className="font-mono-tabular rounded border border-slate-300 px-2 py-1"
                        title="NECTA Points"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  NECTA / TIE Verification Notes
                </label>
                <textarea
                  rows={3}
                  value={editingNotes}
                  onChange={(e) => setEditingNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={editingVerified}
                  onChange={(e) => setEditingVerified(e.target.checked)}
                />
                Verified against current official NECTA / TIE circular
              </label>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  onClick={() => setEditingProfile(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm"
                >
                  Cancel
                </button>
                <button
                  onClick={() => void saveRules()}
                  className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white"
                >
                  Save Rules
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* NECTA & School-Configurable Subject Assessment Formats Registry */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              NECTA & School-Configurable Subject Assessment Formats (Theory & Practical)
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Paper structures seeded from official NECTA CSEE (2022), FTNA (2022), and ACSEE (2019) Format Booklets. Internal paper weighting remains configurable per subject or examination without altering code.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={formatLevelFilter}
              onChange={(e) => setFormatLevelFilter(e.target.value as 'ALL' | 'O_LEVEL' | 'A_LEVEL')}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
            >
              <option value="ALL">All Levels</option>
              <option value="O_LEVEL">O-Level (CSEE / FTNA)</option>
              <option value="A_LEVEL">A-Level (ACSEE)</option>
            </select>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={practicalOnlyFilter}
                onChange={(e) => setPracticalOnlyFilter(e.target.checked)}
              />
              Practical Subjects Only
            </label>
            <input
              value={formatSearch}
              onChange={(e) => setFormatSearch(e.target.value)}
              placeholder="Search code or subject..."
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
            />
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="px-3 py-2">Subject</th>
                <th className="px-3 py-2">Level · Exam</th>
                <th className="px-3 py-2">Papers & Max Marks</th>
                <th className="px-3 py-2">Aggregation</th>
                <th className="px-3 py-2">Authority / NECTA Reference</th>
                {canEditRules && <th className="px-3 py-2 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {formats
                .filter((f) => (formatLevelFilter === 'ALL' ? true : f.level === formatLevelFilter))
                .filter((f) =>
                  practicalOnlyFilter ? f.components.some((c) => c.componentType === 'PRACTICAL') : true
                )
                .filter((f) => {
                  const q = formatSearch.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    (f.subjectCode || '').toLowerCase().includes(q) ||
                    (f.subjectName || '').toLowerCase().includes(q) ||
                    f.formatName.toLowerCase().includes(q)
                  );
                })
                .map((f) => (
                  <tr key={f.id}>
                    <td className="px-3 py-2.5 align-top">
                      <p className="font-semibold text-slate-900">
                        <span className="font-mono-tabular">{f.subjectCode}</span> · {f.subjectName}
                      </p>
                      <p className="text-[11px] text-slate-500">{f.formatName}</p>
                    </td>
                    <td className="font-mono-tabular px-3 py-2.5 align-top text-slate-700 whitespace-nowrap">
                      {f.level === 'O_LEVEL' ? 'O-Level' : 'A-Level'} · {f.examCategory}
                    </td>
                    <td className="px-3 py-2.5 align-top">
                      <div className="space-y-1">
                        {f.components.map((c) => (
                          <div key={c.id} className="font-mono-tabular text-[11px] text-slate-700">
                            <span className="font-semibold text-slate-900">{c.paperCode}</span> ·{' '}
                            <span
                              className={
                                c.componentType === 'PRACTICAL'
                                  ? 'font-semibold text-emerald-900'
                                  : 'text-slate-700'
                              }
                            >
                              {c.componentType}
                            </span>{' '}
                            · Max {c.maxMarks}
                            {c.durationMinutes ? ` · ${c.durationMinutes}m` : ''}
                            {c.weightPercent !== null ? ` · Wt ${c.weightPercent}%` : ''}
                          </div>
                        ))}
                      </div>
                    </td>
                    <td className="font-mono-tabular px-3 py-2.5 align-top text-slate-800 whitespace-nowrap">
                      {f.aggregationMode === 'WEIGHTED_COMPONENTS'
                        ? 'Weighted (%)'
                        : f.aggregationMode === 'SINGLE_PAPER'
                          ? 'Single Paper (100)'
                          : `Raw Sum / ${f.totalRawMarks} → 100`}
                    </td>
                    <td className="px-3 py-2.5 align-top text-[11px] text-slate-600">
                      <p className="font-semibold text-slate-800">
                        {f.sourceAuthority === 'OFFICIAL_NECTA'
                          ? 'Official NECTA Format'
                          : 'School Configurable'}
                      </p>
                      <p>{f.officialDocRef}</p>
                    </td>
                    {canEditRules && (
                      <td className="px-3 py-2.5 text-right align-top">
                        <button
                          onClick={() => openFormatEditor(f)}
                          className="whitespace-nowrap font-semibold text-emerald-900 hover:underline"
                        >
                          Configure
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Assessment Format & Weighting Editor Modal */}
      {editingFormat && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <h3 className="text-lg font-bold text-slate-900">
              Configure Format: {editingFormat.subjectCode} · {editingFormat.subjectName} (
              {editingFormat.examCategory})
            </h3>
            <p className="mt-1 text-xs text-slate-600">{editingFormat.officialDocRef}</p>

            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Format Label</label>
                  <input
                    value={editingFormat.formatName}
                    onChange={(e) =>
                      setEditingFormat({ ...editingFormat, formatName: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Final Mark Aggregation Mode
                  </label>
                  <select
                    value={editingFormat.aggregationMode}
                    onChange={(e) =>
                      setEditingFormat({
                        ...editingFormat,
                        aggregationMode: e.target.value as AggregationMode,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="SINGLE_PAPER">Single Paper (Direct 0–100)</option>
                    <option value="RAW_SUM_TO_100">
                      NECTA Raw Sum Scaled to 100 (e.g. 100+50=150 → 100%)
                    </option>
                    <option value="WEIGHTED_COMPONENTS">
                      School-Configurable Weighted Components (Sum of Weights = 100%)
                    </option>
                  </select>
                </div>
              </div>

              <div>
                <p className="mb-2 text-xs font-semibold text-slate-700">
                  Examination Papers & Assessment Components
                </p>
                <div className="space-y-2">
                  {editingComponents.map((comp, idx) => (
                    <div
                      key={comp.id || idx}
                      className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs sm:grid-cols-6"
                    >
                      <input
                        value={comp.paperCode}
                        onChange={(e) => {
                          const next = [...editingComponents];
                          next[idx] = { ...comp, paperCode: e.target.value };
                          setEditingComponents(next);
                        }}
                        placeholder="Paper Code"
                        className="font-mono-tabular rounded border border-slate-300 bg-white px-2 py-1"
                      />
                      <input
                        value={comp.componentName}
                        onChange={(e) => {
                          const next = [...editingComponents];
                          next[idx] = { ...comp, componentName: e.target.value };
                          setEditingComponents(next);
                        }}
                        placeholder="Component Name"
                        className="rounded border border-slate-300 bg-white px-2 py-1 sm:col-span-2"
                      />
                      <select
                        value={comp.componentType}
                        onChange={(e) => {
                          const next = [...editingComponents];
                          next[idx] = {
                            ...comp,
                            componentType: e.target.value as AssessmentComponentDef['componentType'],
                          };
                          setEditingComponents(next);
                        }}
                        className="rounded border border-slate-300 bg-white px-2 py-1"
                      >
                        <option value="THEORY">THEORY</option>
                        <option value="PRACTICAL">PRACTICAL</option>
                        <option value="OTHER">OTHER</option>
                        <option value="CA">CA</option>
                      </select>
                      <input
                        type="number"
                        min={1}
                        step="0.5"
                        value={comp.maxMarks}
                        onChange={(e) => {
                          const next = [...editingComponents];
                          next[idx] = { ...comp, maxMarks: Number(e.target.value) };
                          setEditingComponents(next);
                        }}
                        placeholder="Max Marks"
                        title="Max Raw Marks"
                        className="font-mono-tabular rounded border border-slate-300 bg-white px-2 py-1"
                      />
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step="0.5"
                        value={comp.weightPercent ?? ''}
                        onChange={(e) => {
                          const next = [...editingComponents];
                          next[idx] = {
                            ...comp,
                            weightPercent: e.target.value === '' ? null : Number(e.target.value),
                          };
                          setEditingComponents(next);
                        }}
                        placeholder="Weight %"
                        title="Weight % (when using Weighted mode)"
                        className="font-mono-tabular rounded border border-slate-300 bg-white px-2 py-1"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  NECTA Format Notes & Rubric Summary
                </label>
                <textarea
                  rows={2}
                  value={editingFormat.notes}
                  onChange={(e) => setEditingFormat({ ...editingFormat, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  onClick={() => setEditingFormat(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm"
                >
                  Cancel
                </button>
                <button
                  onClick={() => void saveAssessmentFormat()}
                  className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white"
                >
                  Save Assessment Format
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Per-Examination Subject Format Override Modal */}
      {bindingExam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  Paper & Practical Format Setup · {bindingExam.name}
                </h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  Select which NECTA or school-configurable format applies to each subject in this examination. Switching aggregation mode recalculates existing component marks automatically.
                </p>
              </div>
              <button
                onClick={() => setBindingExam(null)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700"
              >
                Close
              </button>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="px-3 py-2">Subject</th>
                    <th className="px-3 py-2">Active Format</th>
                    <th className="px-3 py-2">Papers</th>
                    <th className="px-3 py-2">Aggregation Mode</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {examSubjectBindings.map((item) => {
                    const subjFormats = formats.filter(
                      (f) => f.subjectId === item.subjectId && f.level === bindingExam.level
                    );
                    const ef = item.effectiveFormat;
                    return (
                      <tr key={item.subjectId}>
                        <td className="px-3 py-2 font-semibold text-slate-900">
                          <span className="font-mono-tabular">{item.subjectCode}</span> ·{' '}
                          {item.subjectName}
                        </td>
                        <td className="px-3 py-2">
                          <select
                            value={ef?.id ?? ''}
                            onChange={(e) =>
                              void updateExamSubjectBinding(
                                bindingExam.id,
                                item.subjectId,
                                Number(e.target.value),
                                ef?.aggregationMode ?? null
                              )
                            }
                            className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                          >
                            {subjFormats.map((sf) => (
                              <option key={sf.id} value={sf.id}>
                                {sf.examCategory} — {sf.formatName}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="font-mono-tabular px-3 py-2 text-[11px] text-slate-700">
                          {ef?.components
                            .map((c) => `${c.paperCode} (${c.componentType}/${c.maxMarks})`)
                            .join(' + ') || 'Default 100'}
                        </td>
                        <td className="px-3 py-2">
                          {ef && (
                            <select
                              value={ef.aggregationMode}
                              onChange={(e) =>
                                void updateExamSubjectBinding(
                                  bindingExam.id,
                                  item.subjectId,
                                  ef.id,
                                  e.target.value as AggregationMode
                                )
                              }
                              className="rounded border border-slate-300 px-2 py-1 text-xs"
                            >
                              <option value="SINGLE_PAPER">Single Paper</option>
                              <option value="RAW_SUM_TO_100">Raw Sum → 100</option>
                              <option value="WEIGHTED_COMPONENTS">Weighted (%)</option>
                            </select>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
