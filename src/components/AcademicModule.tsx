import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { UserProfile } from '../shared/types.ts';

interface OverviewPayload {
  years: Array<{ id: number; name: string; is_current: number; status: string }>;
  classes: Array<{
    id: number;
    form_level: number;
    level: string;
    name: string;
    stream: string;
    academic_year_id: number;
    academic_year_name: string;
    class_teacher_id: number | null;
    class_teacher_name: string | null;
  }>;
  subjects: Array<{
    id: number;
    code: string;
    name: string;
    level: string;
    category: string;
    is_compulsory: number;
  }>;
  combinations: Array<{
    id: number;
    code: string;
    name: string;
    cluster: string;
    principal_subject_ids_json: string;
    subsidiary_subject_ids_json: string;
    is_active: number;
  }>;
  teachers: Array<{ id: number; full_name: string; email: string }>;
  assignments: Array<{
    id: number;
    teacher_name: string;
    class_name: string;
    stream: string;
    subject_code: string;
    subject_name: string;
    academic_year_name: string;
  }>;
}

export function AcademicModule({ user }: { user: UserProfile }) {
  const [tab, setTab] = useState<'CLASSES' | 'SUBJECTS' | 'COMBINATIONS' | 'ASSIGNMENTS' | 'YEARS'>('COMBINATIONS');
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Forms
  const [yearName, setYearName] = useState('');
  const [copyFromYearId, setCopyFromYearId] = useState<number | ''>('');

  const [formLevel, setFormLevel] = useState(1);
  const [classYearId, setClassYearId] = useState<number | ''>('');
  const [classTeacherId, setClassTeacherId] = useState<number | ''>('');

  const [subCode, setSubCode] = useState('');
  const [subName, setSubName] = useState('');
  const [subLevel, setSubLevel] = useState<'O_LEVEL' | 'A_LEVEL' | 'BOTH'>('O_LEVEL');
  const [subCategory, setSubCategory] = useState<'CORE_COMPULSORY' | 'ELECTIVE' | 'PRINCIPAL' | 'SUBSIDIARY'>('ELECTIVE');
  const [subCompulsory, setSubCompulsory] = useState(false);

  // Combination builder
  const [comboCode, setComboCode] = useState('');
  const [comboName, setComboName] = useState('');
  const [comboCluster, setComboCluster] = useState('Sciences & STEM');
  const [comboPrincipals, setComboPrincipals] = useState<number[]>([]);
  const [comboSubsidiaries, setComboSubsidiaries] = useState<number[]>([]);

  // Teacher assignment
  const [assignTeacherId, setAssignTeacherId] = useState<number | ''>('');
  const [assignClassId, setAssignClassId] = useState<number | ''>('');
  const [assignSubjectId, setAssignSubjectId] = useState<number | ''>('');

  async function load() {
    try {
      const res = await apiRequest<OverviewPayload>('/api/academic/overview');
      setData(res);
      const curr = res.years.find((y) => y.is_current) || res.years[0];
      if (curr && !classYearId) setClassYearId(curr.id);
      if (curr && !copyFromYearId) setCopyFromYearId(curr.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load academic data.');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const canManageYears = user.roles.includes('IT_ADMIN') || user.permissions.includes('academic.years.manage');
  const canManageClasses = user.roles.includes('IT_ADMIN') || user.permissions.includes('academic.classes.manage');
  const canManageSubjects = user.roles.includes('IT_ADMIN') || user.permissions.includes('academic.subjects.manage');
  const canManageCombos = user.roles.includes('IT_ADMIN') || user.permissions.includes('academic.combinations.manage');
  const canAssignTeachers = user.roles.includes('IT_ADMIN') || user.permissions.includes('academic.teachers.assign');

  async function handleCreateYear(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/academic/years', {
        method: 'POST',
        body: { name: yearName, copyClassesFromYearId: copyFromYearId || null },
      });
      setYearName('');
      setNotice('Academic year added. Historical records from previous years remain preserved.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to add year.');
    }
  }

  async function handleCreateClass(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/academic/classes', {
        method: 'POST',
        body: {
          form_level: formLevel,
          academic_year_id: classYearId,
          class_teacher_id: classTeacherId || null,
        },
      });
      setNotice('Form class registered successfully.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to create class.');
    }
  }

  async function handleUpdateClassTeacher(classId: number, teacherId: number | null) {
    setError(null);
    try {
      await apiRequest(`/api/academic/classes/${classId}`, {
        method: 'PUT',
        body: { class_teacher_id: teacherId },
      });
      setNotice('Class teacher updated.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to update class teacher.');
    }
  }

  async function handleCreateSubject(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/academic/subjects', {
        method: 'POST',
        body: {
          code: subCode,
          name: subName,
          level: subLevel,
          category: subCategory,
          is_compulsory: subCompulsory,
        },
      });
      setSubCode('');
      setSubName('');
      setNotice('Subject added to curriculum catalog.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to add subject.');
    }
  }

  async function handleCreateCombo(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/academic/combinations', {
        method: 'POST',
        body: {
          code: comboCode,
          name: comboName,
          cluster: comboCluster,
          principal_subject_ids: comboPrincipals,
          subsidiary_subject_ids: comboSubsidiaries,
        },
      });
      setComboCode('');
      setComboName('');
      setComboPrincipals([]);
      setComboSubsidiaries([]);
      setNotice('New A-Level combination saved.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to add combination.');
    }
  }

  async function handleAssignTeacher(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const cls = data?.classes.find((c) => c.id === assignClassId);
    if (!cls) return;
    try {
      await apiRequest('/api/academic/teacher-assignments', {
        method: 'POST',
        body: {
          teacher_user_id: assignTeacherId,
          class_id: assignClassId,
          subject_id: assignSubjectId,
          academic_year_id: cls.academic_year_id,
        },
      });
      setNotice('Teacher assigned to class and subject.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Assignment failed.');
    }
  }

  const subjectById = new Map(data?.subjects.map((s) => [s.id, s]) ?? []);

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <h1 className="text-xl font-bold text-slate-900">
          Academic Structure, Subjects & A-Level Combinations
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Manage Forms I–VI, TIE O-Level and A-Level subjects, configurable 65+ A-Level combinations, teacher allocations, and academic years.
        </p>

        <div className="mt-4 flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
          {(
            [
              ['COMBINATIONS', 'A-Level Combinations'],
              ['CLASSES', 'Classes (Forms I–VI)'],
              ['SUBJECTS', 'Curriculum Subjects'],
              ['ASSIGNMENTS', 'Teacher Allocations'],
              ['YEARS', 'Academic Years'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`rounded-md px-3.5 py-2 text-xs font-semibold whitespace-nowrap ${
                tab === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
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

      {tab === 'COMBINATIONS' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {canManageCombos && (
            <form
              onSubmit={handleCreateCombo}
              className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5"
            >
              <h2 className="text-sm font-bold text-slate-900">Add Approved A-Level Combination</h2>
              <p className="text-xs text-slate-500">
                Add any new TIE-approved combination across Science, Business, Languages, Arts, Sports, or Religious clusters without modifying code.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Code</label>
                  <input
                    required
                    value={comboCode}
                    onChange={(e) => setComboCode(e.target.value.toUpperCase())}
                    placeholder="e.g. PMC"
                    className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Cluster</label>
                  <select
                    value={comboCluster}
                    onChange={(e) => setComboCluster(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option>Sciences & STEM</option>
                    <option>Social Sciences</option>
                    <option>Business Studies</option>
                    <option>Languages</option>
                    <option>Arts & Humanities</option>
                    <option>Sports & Physical Education</option>
                    <option>Religious Studies</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Combination Name</label>
                <input
                  required
                  value={comboName}
                  onChange={(e) => setComboName(e.target.value)}
                  placeholder="Physics, Mathematics, Computer Science"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Principal Subjects (Select 3) — Selected: {comboPrincipals.length}
                </label>
                <div className="grid max-h-40 grid-cols-2 gap-1.5 overflow-y-auto rounded-lg border border-slate-200 p-2.5">
                  {data?.subjects
                    .filter((s) => (s.level === 'A_LEVEL' || s.level === 'BOTH') && s.category !== 'SUBSIDIARY')
                    .map((s) => (
                      <label key={s.id} className="flex items-center gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={comboPrincipals.includes(s.id)}
                          onChange={(e) => {
                            if (e.target.checked) setComboPrincipals([...comboPrincipals, s.id]);
                            else setComboPrincipals(comboPrincipals.filter((x) => x !== s.id));
                          }}
                        />
                        <span>
                          {s.code} · {s.name}
                        </span>
                      </label>
                    ))}
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Subsidiary Subjects</label>
                <div className="flex flex-wrap gap-3 rounded-lg border border-slate-200 p-2.5">
                  {data?.subjects
                    .filter((s) => s.category === 'SUBSIDIARY')
                    .map((s) => (
                      <label key={s.id} className="flex items-center gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={comboSubsidiaries.includes(s.id)}
                          onChange={(e) => {
                            if (e.target.checked) setComboSubsidiaries([...comboSubsidiaries, s.id]);
                            else setComboSubsidiaries(comboSubsidiaries.filter((x) => x !== s.id));
                          }}
                        />
                        <span>
                          {s.code} · {s.name}
                        </span>
                      </label>
                    ))}
                </div>
              </div>
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
              >
                <Plus className="h-4 w-4" />
                Save A-Level Combination
              </button>
            </form>
          )}

          <div
            className={`rounded-xl border border-slate-200 bg-white p-5 ${
              canManageCombos ? 'lg:col-span-7' : 'lg:col-span-12'
            }`}
          >
            <h2 className="text-sm font-bold text-slate-900">
              Configured A-Level Combinations ({data?.combinations.length ?? 0})
            </h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2">Code</th>
                    <th className="py-2">Cluster & Subjects</th>
                    <th className="py-2">Subsidiaries</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data?.combinations.map((cb) => {
                    const pIds = JSON.parse(cb.principal_subject_ids_json) as number[];
                    const sIds = JSON.parse(cb.subsidiary_subject_ids_json) as number[];
                    return (
                      <tr key={cb.id}>
                        <td className="font-mono-tabular py-2.5 font-bold text-emerald-900">{cb.code}</td>
                        <td className="py-2.5">
                          <p className="font-medium text-slate-900">{cb.name}</p>
                          <p className="text-xs text-slate-500">
                            {cb.cluster} · Principals:{' '}
                            {pIds.map((id) => subjectById.get(id)?.code).filter(Boolean).join(', ')}
                          </p>
                        </td>
                        <td className="font-mono-tabular py-2.5 text-xs text-slate-600">
                          {sIds.map((id) => subjectById.get(id)?.code).filter(Boolean).join(', ') || '—'}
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

      {tab === 'CLASSES' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {canManageClasses && (
            <form
              onSubmit={handleCreateClass}
              className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-4"
            >
              <h2 className="text-sm font-bold text-slate-900">Register Form Class</h2>
              <p className="text-xs text-slate-500">
                Classes are organized strictly by Form (Form I–VI) without stream divisions so reports and broadsheets unify the whole Form.
              </p>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Form Level</label>
                <select
                  value={formLevel}
                  onChange={(e) => setFormLevel(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value={1}>Form I (O-Level)</option>
                  <option value={2}>Form II (O-Level)</option>
                  <option value={3}>Form III (O-Level)</option>
                  <option value={4}>Form IV (O-Level)</option>
                  <option value={5}>Form V (A-Level)</option>
                  <option value={6}>Form VI (A-Level)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Academic Year</label>
                <select
                  required
                  value={classYearId}
                  onChange={(e) => setClassYearId(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  {data?.years.map((y) => (
                    <option key={y.id} value={y.id}>
                      {y.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Class Teacher</label>
                <select
                  value={classTeacherId}
                  onChange={(e) => setClassTeacherId(e.target.value ? Number(e.target.value) : '')}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">Unassigned</option>
                  {data?.teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.full_name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white"
              >
                Register Form Class
              </button>
            </form>
          )}

          <div
            className={`rounded-xl border border-slate-200 bg-white p-5 ${
              canManageClasses ? 'lg:col-span-8' : 'lg:col-span-12'
            }`}
          >
            <h2 className="text-sm font-bold text-slate-900">Registered Form Classes</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2">Class (Form)</th>
                    <th className="py-2">Level</th>
                    <th className="py-2">Year</th>
                    <th className="py-2">Class Teacher</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data?.classes.map((c) => (
                    <tr key={c.id}>
                      <td className="py-2.5 font-semibold text-slate-900">{c.name}</td>
                      <td className="py-2.5 text-xs text-slate-600">
                        {c.level === 'O_LEVEL' ? 'Ordinary Level' : 'Advanced Level'}
                      </td>
                      <td className="font-mono-tabular py-2.5 text-xs text-slate-600">
                        {c.academic_year_name}
                      </td>
                      <td className="py-2.5 text-xs text-slate-700">
                        {canManageClasses ? (
                          <select
                            value={c.class_teacher_id ?? ''}
                            onChange={(e) =>
                              void handleUpdateClassTeacher(
                                c.id,
                                e.target.value ? Number(e.target.value) : null
                              )
                            }
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                          >
                            <option value="">Not assigned</option>
                            {data?.teachers.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.full_name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          c.class_teacher_name || 'Not assigned'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'SUBJECTS' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {canManageSubjects && (
            <form
              onSubmit={handleCreateSubject}
              className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-4"
            >
              <h2 className="text-sm font-bold text-slate-900">Add Subject</h2>
              <input
                required
                value={subCode}
                onChange={(e) => setSubCode(e.target.value.toUpperCase())}
                placeholder="Code (e.g. ICT)"
                className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                required
                value={subName}
                onChange={(e) => setSubName(e.target.value)}
                placeholder="Subject Name"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <select
                value={subLevel}
                onChange={(e) => setSubLevel(e.target.value as 'O_LEVEL' | 'A_LEVEL' | 'BOTH')}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="O_LEVEL">O-Level Only</option>
                <option value="A_LEVEL">A-Level Only</option>
                <option value="BOTH">Both O-Level & A-Level</option>
              </select>
              <select
                value={subCategory}
                onChange={(e) =>
                  setSubCategory(e.target.value as 'CORE_COMPULSORY' | 'ELECTIVE' | 'PRINCIPAL' | 'SUBSIDIARY')
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="CORE_COMPULSORY">Core Compulsory</option>
                <option value="ELECTIVE">Elective</option>
                <option value="PRINCIPAL">A-Level Principal</option>
                <option value="SUBSIDIARY">A-Level Subsidiary</option>
              </select>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={subCompulsory}
                  onChange={(e) => setSubCompulsory(e.target.checked)}
                />
                Compulsory for all level students
              </label>
              <button
                type="submit"
                className="w-full rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white"
              >
                Save Subject
              </button>
            </form>
          )}

          <div
            className={`rounded-xl border border-slate-200 bg-white p-5 ${
              canManageSubjects ? 'lg:col-span-8' : 'lg:col-span-12'
            }`}
          >
            <h2 className="text-sm font-bold text-slate-900">
              Curriculum Subjects ({data?.subjects.length ?? 0})
            </h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2">Code</th>
                    <th className="py-2">Subject</th>
                    <th className="py-2">Level</th>
                    <th className="py-2">Category</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data?.subjects.map((s) => (
                    <tr key={s.id}>
                      <td className="font-mono-tabular py-2 font-semibold text-slate-900">{s.code}</td>
                      <td className="py-2 font-medium text-slate-800">{s.name}</td>
                      <td className="py-2 text-xs text-slate-600">{s.level}</td>
                      <td className="py-2 text-xs text-slate-600">
                        {s.category.replace(/_/g, ' ')} {s.is_compulsory ? '· Compulsory' : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'ASSIGNMENTS' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {canAssignTeachers && (
            <form
              onSubmit={handleAssignTeacher}
              className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-4"
            >
              <h2 className="text-sm font-bold text-slate-900">Assign Teacher to Subject & Class</h2>
              <p className="text-xs text-slate-500">
                Teachers can only enter marks for classes and subjects explicitly assigned to them here.
              </p>
              <select
                required
                value={assignTeacherId}
                onChange={(e) => setAssignTeacherId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Select Teacher</option>
                {data?.teachers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.full_name} ({t.email})
                  </option>
                ))}
              </select>
              <select
                required
                value={assignClassId}
                onChange={(e) => setAssignClassId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Select Class (Form)</option>
                {data?.classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.academic_year_name})
                  </option>
                ))}
              </select>
              <select
                required
                value={assignSubjectId}
                onChange={(e) => setAssignSubjectId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Select Subject</option>
                {data?.subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="w-full rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white"
              >
                Assign Teacher
              </button>
            </form>
          )}

          <div
            className={`rounded-xl border border-slate-200 bg-white p-5 ${
              canAssignTeachers ? 'lg:col-span-8' : 'lg:col-span-12'
            }`}
          >
            <h2 className="text-sm font-bold text-slate-900">Active Teacher Allocations</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2">Teacher</th>
                    <th className="py-2">Class</th>
                    <th className="py-2">Subject</th>
                    <th className="py-2">Year</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data?.assignments.map((a) => (
                    <tr key={a.id}>
                      <td className="py-2 font-medium text-slate-900">{a.teacher_name}</td>
                      <td className="py-2 text-xs text-slate-700">{a.class_name}</td>
                      <td className="py-2 text-xs text-slate-700">
                        {a.subject_code} · {a.subject_name}
                      </td>
                      <td className="font-mono-tabular py-2 text-xs text-slate-500">
                        {a.academic_year_name}
                      </td>
                      <td className="py-2 text-right">
                        {canAssignTeachers && (
                          <button
                            onClick={async () => {
                              await apiRequest(`/api/academic/teacher-assignments/${a.id}`, {
                                method: 'DELETE',
                              });
                              await load();
                            }}
                            className="text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'YEARS' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {canManageYears && (
            <form
              onSubmit={handleCreateYear}
              className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-4"
            >
              <h2 className="text-sm font-bold text-slate-900">Start New Academic Year</h2>
              <p className="text-xs text-slate-500">
                Historical examination records from earlier years are permanently preserved.
              </p>
              <input
                required
                value={yearName}
                onChange={(e) => setYearName(e.target.value)}
                placeholder="e.g. 2027"
                className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Copy Form Classes From
                </label>
                <select
                  value={copyFromYearId}
                  onChange={(e) => setCopyFromYearId(e.target.value ? Number(e.target.value) : '')}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">None (Start Empty)</option>
                  {data?.years.map((y) => (
                    <option key={y.id} value={y.id}>
                      {y.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white"
              >
                Create Academic Year
              </button>
            </form>
          )}
          <div
            className={`rounded-xl border border-slate-200 bg-white p-5 ${
              canManageYears ? 'lg:col-span-8' : 'lg:col-span-12'
            }`}
          >
            <h2 className="text-sm font-bold text-slate-900">Academic Years Archive</h2>
            <div className="mt-3 space-y-2">
              {data?.years.map((y) => (
                <div
                  key={y.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 p-3.5"
                >
                  <div>
                    <p className="font-mono-tabular text-sm font-bold text-slate-900">
                      Academic Year {y.name}
                    </p>
                    <p className="text-xs text-slate-500">
                      Status: {y.is_current ? 'Current Active Year' : y.status}
                    </p>
                  </div>
                  {canManageYears && !y.is_current && (
                    <button
                      onClick={async () => {
                        await apiRequest(`/api/academic/years/${y.id}/activate`, { method: 'PATCH' });
                        await load();
                      }}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Set as Current
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
