import { useEffect, useState, type FormEvent } from 'react';
import { FileSpreadsheet, Plus, Search, Trash2, Upload, User, UserPlus, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { downloadCsv, sanitizeFilename } from '../lib/downloadHelpers.ts';
import type { UserProfile } from '../shared/types.ts';
import { SchoolImage } from './SchoolImage.tsx';

interface ParentRecord {
  id: number;
  full_name: string;
  relationship: string;
  phone: string | null;
  email: string | null;
}

interface StudentRecord {
  id: number;
  admission_number: string;
  full_name: string;
  gender: 'M' | 'F';
  photo_url?: string;
  boarding_status: 'DAY' | 'BOARDING';
  class_id: number;
  class_name: string;
  stream: string;
  form_level: number;
  level: 'O_LEVEL' | 'A_LEVEL';
  academic_year_id: number;
  academic_year_name: string;
  combination_id: number | null;
  combination_code: string | null;
  status: string;
  parents: ParentRecord[];
  subjects: Array<{ subject_id: number; code: string; name: string }>;
}

interface AcademicRefs {
  years: Array<{ id: number; name: string; is_current: number }>;
  classes: Array<{
    id: number;
    form_level: number;
    level: 'O_LEVEL' | 'A_LEVEL';
    name: string;
    stream: string;
    academic_year_id: number;
  }>;
  subjects: Array<{ id: number; code: string; name: string; level: string; is_compulsory: number }>;
  combinations: Array<{ id: number; code: string; name: string; cluster: string; is_active: number }>;
}

export function StudentsModule({ user }: { user: UserProfile }) {
  const canManage =
    user.roles.includes('IT_ADMIN') || user.permissions.includes('academic.students.manage');
  const canManageParents =
    user.roles.includes('IT_ADMIN') || user.permissions.includes('parents.manage');

  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [refs, setRefs] = useState<AcademicRefs | null>(null);
  const [search, setSearch] = useState('');
  const [levelFilter, setLevelFilter] = useState<'ALL' | 'O_LEVEL' | 'A_LEVEL'>('ALL');
  const [classFilter, setClassFilter] = useState<number | ''>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add student modal state
  const [showModal, setShowModal] = useState(false);
  const [admNo, setAdmNo] = useState('');
  const [fullName, setFullName] = useState('');
  const [gender, setGender] = useState<'M' | 'F'>('M');
  const [boarding, setBoarding] = useState<'DAY' | 'BOARDING'>('DAY');
  const [classId, setClassId] = useState<number | ''>('');
  const [combinationId, setCombinationId] = useState<number | ''>('');
  const [selectedSubjectIds, setSelectedSubjectIds] = useState<number[]>([]);
  const [parentName, setParentName] = useState('');
  const [parentRel, setParentRel] = useState('Parent / Guardian');
  const [parentPhone, setParentPhone] = useState('');
  const [parentEmail, setParentEmail] = useState('');

  // Add parent modal
  const [parentModalStudent, setParentModalStudent] = useState<StudentRecord | null>(null);
  const [newParentName, setNewParentName] = useState('');
  const [newParentRel, setNewParentRel] = useState('Parent / Guardian');
  const [newParentPhone, setNewParentPhone] = useState('');
  const [newParentEmail, setNewParentEmail] = useState('');

  async function loadAll() {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (levelFilter !== 'ALL') qs.set('level', levelFilter);
      if (classFilter) qs.set('classId', String(classFilter));
      if (search.trim()) qs.set('search', search.trim());

      const [stRes, acRes] = await Promise.all([
        apiRequest<{ students: StudentRecord[] }>(`/api/students?${qs.toString()}`),
        apiRequest<AcademicRefs>('/api/academic/overview'),
      ]);
      setStudents(stRes.students);
      setRefs(acRes);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load students.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [levelFilter, classFilter]);

  const selectedClassObj = refs?.classes.find((c) => c.id === classId);
  const currentYear = refs?.years.find((y) => y.is_current) || refs?.years[0];

  function openNewStudentModal() {
    setError(null);
    const defaultClass = refs?.classes.find((c) => !currentYear || c.academic_year_id === currentYear.id);
    setClassId(defaultClass?.id ?? '');
    setAdmNo('');
    setFullName('');
    setGender('M');
    setBoarding('DAY');
    setCombinationId('');
    const coreIds =
      refs?.subjects
        .filter((s) => (s.level === 'O_LEVEL' || s.level === 'BOTH') && s.is_compulsory)
        .map((s) => s.id) ?? [];
    setSelectedSubjectIds(coreIds);
    setParentName('');
    setParentPhone('');
    setParentEmail('');
    setShowModal(true);
  }

  async function handleCreateStudent(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!selectedClassObj) return;
    try {
      await apiRequest('/api/students', {
        method: 'POST',
        body: {
          admission_number: admNo,
          full_name: fullName,
          gender,
          boarding_status: boarding,
          class_id: selectedClassObj.id,
          academic_year_id: selectedClassObj.academic_year_id,
          combination_id: selectedClassObj.level === 'A_LEVEL' ? combinationId || null : null,
          subject_ids: selectedClassObj.level === 'O_LEVEL' ? selectedSubjectIds : [],
          parent_name: parentName || null,
          parent_relationship: parentRel,
          parent_phone: parentPhone || null,
          parent_email: parentEmail || null,
        },
      });
      setShowModal(false);
      setNotice(`Registered student ${fullName} (${admNo}) successfully.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to register student.');
    }
  }

  async function handleAddParent(e: FormEvent) {
    e.preventDefault();
    if (!parentModalStudent) return;
    setError(null);
    try {
      await apiRequest(`/api/students/${parentModalStudent.id}/parents`, {
        method: 'POST',
        body: {
          full_name: newParentName,
          relationship: newParentRel,
          phone: newParentPhone,
          email: newParentEmail,
        },
      });
      setParentModalStudent(null);
      setNewParentName('');
      setNewParentPhone('');
      setNewParentEmail('');
      setNotice('Parent/Guardian contact linked.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to add parent.');
    }
  }

  async function handleDeleteParent(parentId: number) {
    try {
      await apiRequest(`/api/parents/${parentId}`, { method: 'DELETE' });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove parent.');
    }
  }

  async function handleUploadStudentPhoto(studentId: number, file: File) {
    setError(null);
    setNotice(null);
    const fd = new FormData();
    fd.append('file', file);
    try {
      await apiRequest(`/api/students/${studentId}/photo`, {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setNotice('Student photo uploaded successfully.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Photo upload failed.');
    }
  }

  function handleDownloadStudentsCsv() {
    if (students.length === 0) return;
    const headers = [
      'Admission No',
      'Full Name',
      'Gender',
      'Class (Form)',
      'Level',
      'Boarding Status',
      'Combination',
      'Enrolled Subjects',
      'Parent / Guardian Contacts',
    ];
    const rows = students.map((st) => [
      st.admission_number,
      st.full_name,
      st.gender === 'M' ? 'Male' : 'Female',
      st.class_name,
      st.level === 'O_LEVEL' ? 'O-Level' : 'A-Level',
      st.boarding_status,
      st.combination_code || '',
      st.subjects.map((s) => s.code).join('; '),
      st.parents.map((p) => `${p.full_name} (${p.phone || p.email || p.relationship})`).join('; '),
    ]);
    downloadCsv(headers, rows, sanitizeFilename('Mabira_Students_Directory'));
    setNotice(`Downloaded ${students.length} student record(s) to CSV (Excel).`);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-6 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Students & Guardians Directory</h1>
          <p className="mt-1 text-sm text-slate-600">
            Ordinary Level (Forms I–IV) and Advanced Level (Forms V–VI) student registration, subject enrollment, and parent contacts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleDownloadStudentsCsv}
            disabled={students.length === 0}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-emerald-900 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Download Excel / CSV ({students.length})
          </button>
          {canManage && (
            <button
              onClick={openNewStudentModal}
              className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
            >
              <Plus className="h-4 w-4" />
              Register Student
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {/* Search & Filters */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 md:flex-row md:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void loadAll()}
            placeholder="Search by student name or admission number..."
            className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(['ALL', 'O_LEVEL', 'A_LEVEL'] as const).map((lv) => (
              <button
                key={lv}
                onClick={() => setLevelFilter(lv)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  levelFilter === lv ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {lv === 'ALL' ? 'All Levels' : lv === 'O_LEVEL' ? 'O-Level (I–IV)' : 'A-Level (V–VI)'}
              </button>
            ))}
          </div>
          <select
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value ? Number(e.target.value) : '')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
          >
            <option value="">All Forms</option>
            {refs?.classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.level === 'O_LEVEL' ? 'O' : 'A'})
              </option>
            ))}
          </select>
          <button
            onClick={() => void loadAll()}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Search
          </button>
        </div>
      </div>

      {/* Students Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="px-4 py-3">Admission No.</th>
                <th className="px-4 py-3">Student & Photo</th>
                <th className="px-4 py-3">Gender</th>
                <th className="px-4 py-3">Class (Form)</th>
                <th className="px-4 py-3">Track / Subjects</th>
                <th className="px-4 py-3">Parents / Guardians</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-sm text-slate-500">
                    Loading student records...
                  </td>
                </tr>
              ) : students.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                    No students match your current filter. Click "Register Student" to add students.
                  </td>
                </tr>
              ) : (
                students.map((st) => (
                  <tr key={st.id} className="hover:bg-slate-50/70">
                    <td className="font-mono-tabular px-4 py-3 font-semibold text-slate-900">
                      {st.admission_number}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                          {st.photo_url ? (
                            <SchoolImage
                              src={st.photo_url}
                              alt={st.full_name}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <User className="h-4 w-4 text-slate-400" />
                          )}
                        </div>
                        <div>
                          <p className="font-medium text-slate-900">{st.full_name}</p>
                          <div className="flex items-center gap-2 text-xs text-slate-500">
                            <span>
                              {st.boarding_status === 'BOARDING' ? 'Boarding' : 'Day'} · {st.academic_year_name}
                            </span>
                            {canManage && (
                              <label className="inline-flex cursor-pointer items-center gap-1 font-medium text-emerald-900 hover:underline">
                                <Upload className="h-3 w-3" />
                                {st.photo_url ? 'Photo' : 'Add Photo'}
                                <input
                                  type="file"
                                  accept="image/png,image/jpeg,image/webp"
                                  className="hidden"
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (f) void handleUploadStudentPhoto(st.id, f);
                                  }}
                                />
                              </label>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{st.gender === 'M' ? 'Boy' : 'Girl'}</td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-800">{st.class_name}</p>
                      <p className="text-xs text-slate-500">
                        {st.level === 'O_LEVEL' ? 'Ordinary Level' : 'Advanced Level'}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {st.combination_code ? (
                        <span className="font-semibold text-emerald-900">
                          Combo: {st.combination_code}
                        </span>
                      ) : (
                        <span>{st.subjects.length} enrolled subjects</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="space-y-1 text-xs">
                        {st.parents.map((p) => (
                          <div key={p.id} className="flex items-center justify-between gap-2 text-slate-700">
                            <span>
                              {p.full_name} ({p.relationship}) · {p.phone || p.email}
                            </span>
                            {canManageParents && (
                              <button
                                onClick={() => void handleDeleteParent(p.id)}
                                title="Remove parent contact"
                                className="text-slate-400 hover:text-red-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                        {canManageParents && (
                          <button
                            onClick={() => setParentModalStudent(st)}
                            className="inline-flex items-center gap-1 font-medium text-emerald-900 hover:underline"
                          >
                            <UserPlus className="h-3 w-3" />
                            Add Guardian
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Register Student Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="text-lg font-bold text-slate-900">Register New Student</h2>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleCreateStudent} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Admission Number</label>
                  <input
                    required
                    value={admNo}
                    onChange={(e) => setAdmNo(e.target.value)}
                    placeholder="e.g. MSS/2026/001"
                    className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Full Name</label>
                  <input
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Student full legal name"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Gender</label>
                  <select
                    value={gender}
                    onChange={(e) => setGender(e.target.value as 'M' | 'F')}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="M">Male (Boy)</option>
                    <option value="F">Female (Girl)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Day / Boarding</label>
                  <select
                    value={boarding}
                    onChange={(e) => setBoarding(e.target.value as 'DAY' | 'BOARDING')}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="DAY">Day Scholar</option>
                    <option value="BOARDING">Boarding Scholar</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Class (Form)</label>
                  <select
                    required
                    value={classId}
                    onChange={(e) => setClassId(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="">Select Class (Form)</option>
                    {refs?.classes
                      .filter((c) => !currentYear || c.academic_year_id === currentYear.id)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.level === 'O_LEVEL' ? 'O-Level' : 'A-Level'})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              {selectedClassObj?.level === 'A_LEVEL' && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Approved A-Level Combination
                  </label>
                  <select
                    required
                    value={combinationId}
                    onChange={(e) => setCombinationId(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="">Select Combination (e.g. PCM, PCB, HGL)</option>
                    {refs?.combinations
                      .filter((cb) => cb.is_active)
                      .map((cb) => (
                        <option key={cb.id} value={cb.id}>
                          {cb.code} — {cb.name} ({cb.cluster})
                        </option>
                      ))}
                  </select>
                </div>
              )}

              {selectedClassObj?.level === 'O_LEVEL' && (
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Enrolled O-Level Subjects ({selectedSubjectIds.length} selected)
                  </label>
                  <div className="grid max-h-40 grid-cols-2 gap-2 overflow-y-auto rounded-lg border border-slate-200 p-3 sm:grid-cols-3">
                    {refs?.subjects
                      .filter((s) => s.level === 'O_LEVEL' || s.level === 'BOTH')
                      .map((sub) => {
                        const checked = selectedSubjectIds.includes(sub.id);
                        return (
                          <label key={sub.id} className="flex items-center gap-2 text-xs text-slate-700">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) setSelectedSubjectIds([...selectedSubjectIds, sub.id]);
                                else setSelectedSubjectIds(selectedSubjectIds.filter((id) => id !== sub.id));
                              }}
                            />
                            <span>
                              {sub.code} · {sub.name}
                            </span>
                          </label>
                        );
                      })}
                  </div>
                </div>
              )}

              <div className="border-t border-slate-200 pt-4">
                <p className="mb-2 text-xs font-semibold text-slate-700">
                  Primary Parent / Guardian (Optional — used for result notifications)
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    value={parentName}
                    onChange={(e) => setParentName(e.target.value)}
                    placeholder="Guardian full name"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    value={parentRel}
                    onChange={(e) => setParentRel(e.target.value)}
                    placeholder="Relationship (e.g. Father, Mother)"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    value={parentPhone}
                    onChange={(e) => setParentPhone(e.target.value)}
                    placeholder="Phone (+255...)"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="email"
                    value={parentEmail}
                    onChange={(e) => setParentEmail(e.target.value)}
                    placeholder="Parent email address"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
                >
                  Save Student
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Parent Modal */}
      {parentModalStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                Link Guardian for {parentModalStudent.full_name}
              </h3>
              <button onClick={() => setParentModalStudent(null)} className="text-slate-400">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleAddParent} className="mt-4 space-y-3">
              <input
                required
                value={newParentName}
                onChange={(e) => setNewParentName(e.target.value)}
                placeholder="Parent / Guardian full name"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                value={newParentRel}
                onChange={(e) => setNewParentRel(e.target.value)}
                placeholder="Relationship"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                value={newParentPhone}
                onChange={(e) => setNewParentPhone(e.target.value)}
                placeholder="Phone (+2557...)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                type="email"
                value={newParentEmail}
                onChange={(e) => setNewParentEmail(e.target.value)}
                placeholder="Email address"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setParentModalStudent(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white"
                >
                  Save Guardian
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
