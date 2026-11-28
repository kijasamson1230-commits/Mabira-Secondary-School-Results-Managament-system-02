import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  Clock,
  Download,
  FileImage,
  FileSpreadsheet,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import {
  downloadCsv,
  downloadElementAsPng,
  downloadElementsAsPdf,
  sanitizeFilename,
} from '../lib/downloadHelpers.ts';
import type {
  SchoolSettings,
  TimetableAllocation,
  TimetableEntry,
  TimetableSettings,
  TimetableSlotConfig,
  UserProfile,
} from '../shared/types.ts';
import { SchoolImage } from './SchoolImage.tsx';

const ALL_WEEK_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function computeInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].slice(0, 3).toUpperCase();
  return parts.map((p) => `${p[0].toUpperCase()}.`).join('');
}

function shortFormLabel(formLevel: number): string {
  const romans = ['FI', 'FII', 'FIII', 'FIV', 'FV', 'FVI'];
  return romans[formLevel - 1] || `F${formLevel}`;
}

function shortDayLabel(day: string): string {
  return day.slice(0, 3).toUpperCase();
}

interface TimetableResponse {
  academicYearId: number;
  years: Array<{ id: number; name: string; is_current: number }>;
  settings: TimetableSettings;
  classes: Array<{ id: number; form_level: number; level: string; name: string }>;
  allocations: TimetableAllocation[];
  entries: TimetableEntry[];
}

interface AcademicCatalog {
  subjects: Array<{ id: number; code: string; name: string; level: string }>;
  teachers: Array<{ id: number; full_name: string; email: string }>;
}

export function TimetableModule({
  user,
  school,
}: {
  user: UserProfile;
  school: SchoolSettings;
}) {
  const canManage =
    user.roles.includes('IT_ADMIN') || user.permissions.includes('academic.timetable.manage');

  const [subTab, setSubTab] = useState<'VIEW' | 'ALLOCATIONS' | 'SETTINGS'>('VIEW');
  const [selectedYearId, setSelectedYearId] = useState<number | ''>('');
  const [selectedFormFilter, setSelectedFormFilter] = useState<number | 'ALL'>('ALL');
  const [data, setData] = useState<TimetableResponse | null>(null);
  const [catalog, setCatalog] = useState<AcademicCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const timetableRef = useRef<HTMLDivElement | null>(null);

  // Allocation form state
  const [allocClassId, setAllocClassId] = useState<number | ''>('');
  const [allocSubjectId, setAllocSubjectId] = useState<number | ''>('');
  const [allocTeacherUserId, setAllocTeacherUserId] = useState<number | ''>('');
  const [allocTeacherName, setAllocTeacherName] = useState('');
  const [allocTeacherInitials, setAllocTeacherInitials] = useState('');
  const [allocPeriods, setAllocPeriods] = useState(4);
  const [allocTargetStreams, setAllocTargetStreams] = useState<string[]>([]);
  const [allocCombineStreams, setAllocCombineStreams] = useState<string[]>([]);

  // Settings draft state
  const [draftDays, setDraftDays] = useState<string[]>([]);
  const [draftSlots, setDraftSlots] = useState<TimetableSlotConfig[]>([]);
  const [draftClassStreams, setDraftClassStreams] = useState<Record<string, string[]>>({
    '1': ['A'],
    '2': ['A'],
    '3': ['A'],
    '4': ['A'],
    '5': ['A'],
    '6': ['A'],
  });

  // Manual cell edit modal state
  const [editingCell, setEditingCell] = useState<{
    classId: number;
    className: string;
    streamCode: string;
    day: string;
    slot: TimetableSlotConfig;
    entryType: 'LESSON' | 'BREAK' | 'PRAYER' | 'FREE';
    subjectId: number | '';
    teacherName: string;
    teacherInitials: string;
    label: string;
  } | null>(null);

  async function loadAll(yearOverride?: number) {
    setLoading(true);
    setError(null);
    try {
      const qs = yearOverride ? `?academicYearId=${yearOverride}` : selectedYearId ? `?academicYearId=${selectedYearId}` : '';
      const [ttRes, acRes] = await Promise.all([
        apiRequest<TimetableResponse>(`/api/timetable${qs}`),
        apiRequest<AcademicCatalog>('/api/academic/overview'),
      ]);
      setData(ttRes);
      setCatalog(acRes);
      if (!selectedYearId && ttRes.academicYearId) {
        setSelectedYearId(ttRes.academicYearId);
      }
      const nextClassId = allocClassId || (ttRes.classes[0]?.id ?? '');
      if (!allocClassId && ttRes.classes.length > 0) {
        setAllocClassId(ttRes.classes[0].id);
      }
      setDraftDays(ttRes.settings.working_days);
      setDraftSlots(ttRes.settings.slots);
      const streamsMap = ttRes.settings.class_streams || {
        '1': ['A'],
        '2': ['A'],
        '3': ['A'],
        '4': ['A'],
        '5': ['A'],
        '6': ['A'],
      };
      setDraftClassStreams(streamsMap);
      const activeCls = ttRes.classes.find((c) => c.id === nextClassId);
      if (activeCls) {
        const clsStreams = streamsMap[String(activeCls.form_level)] || ['A'];
        setAllocTargetStreams((prev) => (prev.length > 0 ? prev.filter((s) => clsStreams.includes(s)) : clsStreams));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load timetable.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleYearChange(yearId: number) {
    setSelectedYearId(yearId);
    setAllocClassId('');
    await loadAll(yearId);
  }

  async function handleSaveAllocation(e: FormEvent) {
    e.preventDefault();
    if (!selectedYearId || !allocClassId || !allocSubjectId) return;
    if (allocCombineStreams.length > 2) {
      setError('One teacher can combine at most 2 streams at once (e.g. A & B).');
      return;
    }
    const maxWeeklyPerSubject = Math.max(2, (data?.settings.working_days.length ?? 5) * 2);
    if (allocPeriods < 1 || allocPeriods > maxWeeklyPerSubject) {
      setError(
        `Maximum frequency for one subject is 2 periods per day (at most ${maxWeeklyPerSubject} periods/week across ${data?.settings.working_days.length ?? 5} working days).`
      );
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const selectedCls = data?.classes.find((c) => c.id === allocClassId);
      const clsStreams = selectedCls
        ? data?.settings.class_streams?.[String(selectedCls.form_level)] || ['A']
        : ['A'];
      const effectiveTarget =
        allocTargetStreams.length === 0 || allocTargetStreams.length === clsStreams.length
          ? 'ALL'
          : allocTargetStreams.join(',');

      await apiRequest('/api/timetable/allocations', {
        method: 'POST',
        body: {
          academic_year_id: selectedYearId,
          class_id: allocClassId,
          subject_id: allocSubjectId,
          teacher_user_id: allocTeacherUserId || null,
          teacher_name: allocTeacherName,
          teacher_initials: allocTeacherInitials,
          periods_per_week: allocPeriods,
          target_streams: effectiveTarget,
          combine_streams: allocCombineStreams.length === 2 ? allocCombineStreams.join(',') : '',
        },
      });
      setNotice('Subject teacher, stream pairing, and weekly periods saved.');
      setAllocSubjectId('');
      setAllocCombineStreams([]);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save allocation.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteAllocation(id: number) {
    setError(null);
    try {
      await apiRequest(`/api/timetable/allocations/${id}`, { method: 'DELETE' });
      setNotice('Subject allocation removed.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to delete allocation.');
    }
  }

  async function handleGenerateTimetable() {
    if (!selectedYearId) return;
    setError(null);
    setNotice(null);
    setWarnings([]);
    setBusy(true);
    try {
      const res = await apiRequest<{ ok: boolean; warnings: string[] }>('/api/timetable/generate', {
        method: 'POST',
        body: { academic_year_id: selectedYearId },
      });
      setWarnings(res.warnings || []);
      setNotice(
        res.warnings && res.warnings.length > 0
          ? 'General teaching timetable generated with placement notes below.'
          : 'General teaching timetable generated cleanly with zero teacher clashes.'
      );
      setSubTab('VIEW');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to generate timetable.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiRequest('/api/timetable/settings', {
        method: 'PUT',
        body: {
          working_days: draftDays,
          slots: draftSlots,
          class_streams: draftClassStreams,
        },
      });
      setNotice('Working days, class streams, time slots, Break, Lunch & Prayer settings saved. Regenerate the timetable to apply changes.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save timetable settings.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveManualCell(e: FormEvent) {
    e.preventDefault();
    if (!editingCell || !selectedYearId) return;
    setError(null);
    setBusy(true);
    try {
      await apiRequest('/api/timetable/entry', {
        method: 'PUT',
        body: {
          academic_year_id: selectedYearId,
          class_id: editingCell.classId,
          stream_code: editingCell.streamCode,
          day_of_week: editingCell.day,
          slot_key: editingCell.slot.key,
          entry_type: editingCell.entryType,
          subject_id: editingCell.entryType === 'LESSON' && editingCell.subjectId ? editingCell.subjectId : null,
          teacher_name: editingCell.entryType === 'LESSON' ? editingCell.teacherName : null,
          teacher_initials: editingCell.entryType === 'LESSON' ? editingCell.teacherInitials : null,
          label:
            editingCell.entryType === 'BREAK' || editingCell.entryType === 'PRAYER'
              ? editingCell.label || editingCell.entryType
              : null,
        },
      });
      setEditingCell(null);
      setNotice('Timetable slot updated without teacher conflicts.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update timetable cell.');
    } finally {
      setBusy(false);
    }
  }

  const entryMap = useMemo(() => {
    const m = new Map<string, TimetableEntry>();
    for (const e of data?.entries ?? []) {
      const stream = (e.stream_code || 'A').toUpperCase();
      m.set(`${e.class_id}|${stream}|${e.day_of_week}|${e.slot_key}`, e);
    }
    return m;
  }, [data]);

  const teacherLegend = useMemo(() => {
    const map = new Map<string, { initials: string; name: string; subjects: Set<string> }>();
    for (const a of data?.allocations ?? []) {
      const k = `${a.teacher_initials}|${a.teacher_name}`;
      const existing = map.get(k) ?? { initials: a.teacher_initials, name: a.teacher_name, subjects: new Set<string>() };
      existing.subjects.add(`${a.subject_code} (${shortFormLabel(a.form_level)})`);
      map.set(k, existing);
    }
    for (const e of data?.entries ?? []) {
      if (e.entry_type === 'LESSON' && e.teacher_initials && e.teacher_name) {
        const k = `${e.teacher_initials}|${e.teacher_name}`;
        if (!map.has(k)) {
          map.set(k, {
            initials: e.teacher_initials,
            name: e.teacher_name,
            subjects: new Set(e.subject_code ? [e.subject_code] : []),
          });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.initials.localeCompare(b.initials));
  }, [data]);

  const visibleClasses = useMemo(() => {
    const cls = data?.classes ?? [];
    if (selectedFormFilter === 'ALL') return cls;
    return cls.filter((c) => c.form_level === selectedFormFilter);
  }, [data, selectedFormFilter]);

  const weeklyLessonCapacity = useMemo(() => {
    if (!data) return 0;
    let total = 0;
    for (const slot of data.settings.slots) {
      if (slot.slotType !== 'LESSON') continue;
      for (const day of data.settings.working_days) {
        if (!slot.days || slot.days.length === 0 || slot.days.includes(day)) total++;
      }
    }
    return total;
  }, [data]);

  const periodsByClass = useMemo(() => {
    const counts = new Map<number, number>();
    for (const cls of data?.classes ?? []) {
      const formStreams = data?.settings.class_streams?.[String(cls.form_level)] || ['A'];
      let maxForClass = 0;
      for (const st of formStreams) {
        let sumSt = 0;
        for (const a of data?.allocations ?? []) {
          if (a.class_id !== cls.id) continue;
          const targets =
            !a.target_streams || a.target_streams === 'ALL'
              ? formStreams
              : a.target_streams.split(',').map((s) => s.trim().toUpperCase());
          if (targets.includes(st)) sumSt += a.periods_per_week;
        }
        if (sumSt > maxForClass) maxForClass = sumSt;
      }
      counts.set(cls.id, maxForClass);
    }
    return counts;
  }, [data]);

  function getFormStreams(formLevel: number): string[] {
    return data?.settings.class_streams?.[String(formLevel)] || ['A'];
  }

  const totalBodyRows = useMemo(() => {
    if (!data) return 0;
    return visibleClasses.reduce(
      (sum, c) => sum + data.settings.working_days.length * getFormStreams(c.form_level).length,
      0
    );
  }, [data, visibleClasses]);

  const wholeWeekMergedSlots = useMemo(() => {
    const merged = new Map<string, { label: string; slotType: 'BREAK' | 'PRAYER' }>();
    if (!data || totalBodyRows === 0) return merged;
    const workingDays = data.settings.working_days;

    for (const slot of data.settings.slots) {
      if (slot.slotType !== 'BREAK' && slot.slotType !== 'PRAYER') continue;
      const appliesWholeWeek =
        !slot.days || slot.days.length === 0 || workingDays.every((d) => slot.days.includes(d));
      if (!appliesWholeWeek) continue;

      let uniform = true;
      for (const cls of visibleClasses) {
        const streams = data.settings.class_streams?.[String(cls.form_level)] || ['A'];
        for (const day of workingDays) {
          for (const st of streams) {
            const saved = entryMap.get(`${cls.id}|${st}|${day}|${slot.key}`);
            if (saved && saved.entry_type !== slot.slotType) {
              uniform = false;
              break;
            }
          }
          if (!uniform) break;
        }
        if (!uniform) break;
      }

      if (uniform) {
        merged.set(slot.key, {
          label: (slot.label || slot.slotType).toUpperCase(),
          slotType: slot.slotType,
        });
      }
    }
    return merged;
  }, [data, visibleClasses, totalBodyRows, entryMap]);

  const activeYearName =
    data?.years.find((y) => y.id === selectedYearId)?.name || data?.years[0]?.name || '';

  async function handleDownloadTimetableVisual(format: 'pdf' | 'png') {
    if (!timetableRef.current) return;
    setError(null);
    setDownloadingKey(format);
    try {
      const formLabel =
        selectedFormFilter === 'ALL'
          ? 'All_Forms'
          : `Form_${['I', 'II', 'III', 'IV', 'V', 'VI'][Number(selectedFormFilter) - 1]}`;
      const fname = sanitizeFilename(
        `Mabira_Teaching_Timetable_${activeYearName || 'Current'}_${formLabel}`
      );
      if (format === 'pdf') {
        await downloadElementsAsPdf([timetableRef.current], fname, 'landscape');
      } else {
        await downloadElementAsPng(timetableRef.current, fname);
      }
      setNotice(`Downloaded General Teaching Timetable (${format.toUpperCase()}).`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Unable to download timetable ${format.toUpperCase()}.`);
    } finally {
      setDownloadingKey(null);
    }
  }

  function handleDownloadTimetableCsv() {
    if (!data || data.settings.slots.length === 0) return;
    const headers = [
      'Class',
      'Day',
      'Stream',
      ...data.settings.slots.map((s) => `${s.startTime}-${s.endTime} (${s.label})`),
    ];
    const rows: Array<Array<string>> = [];
    for (const cls of visibleClasses) {
      const streams = getFormStreams(cls.form_level);
      for (const day of data.settings.working_days) {
        for (const stream of streams) {
          const row = [cls.name, day, stream];
          for (const slot of data.settings.slots) {
            const saved = entryMap.get(`${cls.id}|${stream}|${day}|${slot.key}`);
            const slotActiveOnDay =
              !slot.days || slot.days.length === 0 || slot.days.includes(day);
            const effectiveType =
              saved?.entry_type ??
              (slot.slotType !== 'LESSON' && slotActiveOnDay ? slot.slotType : 'FREE');
            if (effectiveType === 'BREAK') {
              row.push((saved?.label || slot.label || 'BREAK TIME').toUpperCase());
            } else if (effectiveType === 'PRAYER') {
              row.push((saved?.label || slot.label || 'PRAYER').toUpperCase());
            } else if (effectiveType === 'LESSON' && saved?.subject_code) {
              row.push(`${saved.subject_code} (${saved.teacher_initials || ''})`.trim());
            } else {
              row.push('FREE');
            }
          }
          rows.push(row);
        }
      }
    }
    const formLabel =
      selectedFormFilter === 'ALL'
        ? 'All_Forms'
        : `Form_${['I', 'II', 'III', 'IV', 'V', 'VI'][Number(selectedFormFilter) - 1]}`;
    downloadCsv(
      headers,
      rows,
      sanitizeFilename(`Mabira_Teaching_Timetable_${activeYearName || 'Current'}_${formLabel}`)
    );
    setNotice('Downloaded General Teaching Timetable CSV (Excel).');
  }

  return (
    <div className="space-y-6">
      {/* Control Header */}
      <div className="no-print rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              General Teaching Timetable & Time Settings
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Configure school working days, horizontal lesson times, Break and Prayer schedules, subject teachers with initials, and download or print clash-free timetables across Forms I–VI.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManage && (
              <button
                onClick={() => void handleGenerateTimetable()}
                disabled={busy || !selectedYearId}
                className="inline-flex items-center gap-2 rounded-lg bg-amber-700 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                Generate General Timetable
              </button>
            )}
            <button
              onClick={() => {
                if (subTab !== 'VIEW') setSubTab('VIEW');
                void handleDownloadTimetableVisual('pdf');
              }}
              disabled={!data || data.settings.slots.length === 0 || downloadingKey !== null || subTab !== 'VIEW'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingKey === 'pdf' ? 'Exporting PDF...' : 'Download PDF'}
            </button>
            <button
              onClick={handleDownloadTimetableCsv}
              disabled={!data || data.settings.slots.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-900 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              Excel / CSV
            </button>
            <button
              onClick={() => void handleDownloadTimetableVisual('png')}
              disabled={!data || data.settings.slots.length === 0 || downloadingKey !== null || subTab !== 'VIEW'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <FileImage className="h-3.5 w-3.5" />
              PNG
            </button>
            <button
              onClick={() => window.print()}
              disabled={!data || data.settings.slots.length === 0 || subTab !== 'VIEW'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <Printer className="h-3.5 w-3.5" />
              Print
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-col justify-between gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center">
          <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
            <button
              onClick={() => setSubTab('VIEW')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold ${
                subTab === 'VIEW' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5" /> General Timetable
            </button>
            {canManage && (
              <>
                <button
                  onClick={() => setSubTab('ALLOCATIONS')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold ${
                    subTab === 'ALLOCATIONS'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" /> Subject Teachers & Periods/Week
                </button>
                <button
                  onClick={() => setSubTab('SETTINGS')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold ${
                    subTab === 'SETTINGS'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" /> Time, Break & Prayer Settings
                </button>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedYearId}
              onChange={(e) => void handleYearChange(Number(e.target.value))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
            >
              {data?.years.map((y) => (
                <option key={y.id} value={y.id}>
                  Academic Year {y.name} {y.is_current ? '(Current)' : ''}
                </option>
              ))}
            </select>

            {subTab === 'VIEW' && (
              <select
                value={selectedFormFilter}
                onChange={(e) =>
                  setSelectedFormFilter(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))
                }
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
              >
                <option value="ALL">All Forms (FI – FVI)</option>
                {(data?.classes ?? []).map((c) => (
                  <option key={c.id} value={c.form_level}>
                    {c.name} ({shortFormLabel(c.form_level)})
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="no-print flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="no-print flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {warnings.length > 0 && (
        <div className="no-print rounded-lg border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
          <p className="font-bold">Placement Notes:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* SUBTAB 1: GENERAL TEACHING TIMETABLE MATRIX */}
      {subTab === 'VIEW' && (
        <div
          ref={timetableRef}
          className="timetable-landscape-page rounded-xl border border-slate-200 bg-white p-5 print:border-0 print:p-2"
        >
          {/* Official Printable School Letterhead */}
          <div className="mb-4 flex flex-col items-center justify-between gap-3 border-b-2 border-emerald-950 pb-3 sm:flex-row">
            <div className="flex items-center gap-3">
              <SchoolImage
                src={school.logo_url}
                alt={school.school_name}
                variant="crest"
                className="h-14 w-14 shrink-0 rounded-lg object-contain"
              />
              <div>
                <h2 className="font-serif-school text-lg font-bold uppercase tracking-wide text-slate-900">
                  {school.school_name}
                </h2>
                <p className="text-xs text-slate-600">
                  {school.district} · {school.region}, {school.country} · "{school.motto}"
                </p>
              </div>
            </div>
            <div className="text-center sm:text-right">
              <p className="text-sm font-bold uppercase tracking-wider text-emerald-950">
                General School Teaching Timetable
              </p>
              <p className="font-mono-tabular text-xs text-slate-600">
                Academic Year {activeYearName} ·{' '}
                {selectedFormFilter === 'ALL'
                  ? 'All Forms (FI – FVI)'
                  : `Form ${['I', 'II', 'III', 'IV', 'V', 'VI'][Number(selectedFormFilter) - 1]}`}
              </p>
            </div>
          </div>

          {loading || !data ? (
            <div className="py-10 text-center text-sm text-slate-500">Loading timetable grid...</div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-center text-[11px]">
                  <thead>
                    <tr className="bg-emerald-950 text-white">
                      <th className="border border-emerald-900 px-2 py-2 text-left font-bold uppercase tracking-wide">
                        Class
                      </th>
                      <th className="border border-emerald-900 px-2 py-2 text-left font-bold uppercase tracking-wide">
                        Day
                      </th>
                      <th className="border border-emerald-900 px-2 py-2 text-center font-bold uppercase tracking-wide">
                        Stream
                      </th>
                      {data.settings.slots.map((slot) => (
                        <th
                          key={slot.key}
                          className={`border border-emerald-900 px-1.5 py-2 font-semibold ${
                            slot.slotType === 'BREAK'
                              ? 'bg-amber-800'
                              : slot.slotType === 'PRAYER'
                                ? 'bg-teal-900'
                                : ''
                          }`}
                        >
                          <div className="font-mono-tabular text-[10px] font-bold whitespace-nowrap">
                            {slot.startTime}–{slot.endTime}
                          </div>
                          <div className="mt-0.5 text-[10px] font-medium text-emerald-100">
                            {slot.label}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleClasses.map((cls, cIdx) => {
                      const formStreams = getFormStreams(cls.form_level);
                      const classRowSpan = data.settings.working_days.length * formStreams.length;
                      return data.settings.working_days.map((day, dIdx) =>
                        formStreams.map((streamCode, sIdx) => {
                          const isFirstRowOfClass = dIdx === 0 && sIdx === 0;
                          const isFirstRowOfDay = sIdx === 0;
                          const isVeryFirstRow = cIdx === 0 && dIdx === 0 && sIdx === 0;
                          const formDivider =
                            isFirstRowOfClass && cIdx > 0 ? 'border-t-2 border-t-emerald-900' : '';
                          return (
                            <tr
                              key={`${cls.id}-${day}-${streamCode}`}
                              className={`${formDivider} ${dIdx % 2 === 1 ? 'bg-slate-50/50' : 'bg-white'}`}
                            >
                              {isFirstRowOfClass && (
                                <td
                                  rowSpan={classRowSpan}
                                  className="border border-slate-300 bg-emerald-50/75 px-2.5 py-2 text-center align-middle font-bold text-emerald-950"
                                >
                                  <div className="text-sm font-extrabold">{shortFormLabel(cls.form_level)}</div>
                                  <div className="text-[10px] font-medium text-slate-600">{cls.name}</div>
                                </td>
                              )}
                              {isFirstRowOfDay && (
                                <td
                                  rowSpan={formStreams.length}
                                  className="border border-slate-300 bg-slate-100/75 px-2 py-1.5 text-left align-middle font-bold text-slate-800 whitespace-nowrap"
                                >
                                  {shortDayLabel(day)}
                                </td>
                              )}
                              <td className="font-mono-tabular border border-slate-300 bg-slate-50 px-2 py-1.5 text-center font-bold text-emerald-950 whitespace-nowrap">
                                {streamCode}
                              </td>
                              {data.settings.slots.map((slot) => {
                                const wholeWeekInfo = wholeWeekMergedSlots.get(slot.key);
                                if (wholeWeekInfo) {
                                  if (!isVeryFirstRow) return null;
                                  const isBreak = wholeWeekInfo.slotType === 'BREAK';
                                  return (
                                    <td
                                      key={slot.key}
                                      rowSpan={totalBodyRows}
                                      className={`border border-slate-300 px-1.5 py-3 text-center align-middle font-extrabold uppercase tracking-[0.2em] ${
                                        isBreak
                                          ? 'bg-amber-50/90 text-amber-950'
                                          : 'bg-emerald-50/90 text-emerald-950'
                                      }`}
                                    >
                                      <div className="mx-auto max-w-[76px] leading-relaxed">
                                        {wholeWeekInfo.label}
                                      </div>
                                    </td>
                                  );
                                }

                                const saved = entryMap.get(`${cls.id}|${streamCode}|${day}|${slot.key}`);
                                const slotActiveOnDay =
                                  !slot.days || slot.days.length === 0 || slot.days.includes(day);
                                const effectiveType =
                                  saved?.entry_type ??
                                  (slot.slotType !== 'LESSON' && slotActiveOnDay ? slot.slotType : 'FREE');

                                const clickableClass = canManage
                                  ? 'cursor-pointer transition hover:ring-2 hover:ring-inset hover:ring-emerald-700'
                                  : '';

                                const openEditor = () => {
                                  if (!canManage) return;
                                  setEditingCell({
                                    classId: cls.id,
                                    className: cls.name,
                                    streamCode,
                                    day,
                                    slot,
                                    entryType: saved?.entry_type ?? (slotActiveOnDay ? slot.slotType : 'FREE'),
                                    subjectId: saved?.subject_id ?? '',
                                    teacherName: saved?.teacher_name ?? '',
                                    teacherInitials: saved?.teacher_initials ?? '',
                                    label: saved?.label ?? slot.label,
                                  });
                                };

                                if (effectiveType === 'BREAK') {
                                  return (
                                    <td
                                      key={slot.key}
                                      onClick={openEditor}
                                      title={canManage ? 'Click to edit slot' : undefined}
                                      className={`border border-slate-300 bg-amber-50 px-1.5 py-1.5 font-bold tracking-wider text-amber-900 ${clickableClass}`}
                                    >
                                      {(saved?.label || slot.label || 'BREAK TIME').toUpperCase()}
                                    </td>
                                  );
                                }

                                if (effectiveType === 'PRAYER') {
                                  return (
                                    <td
                                      key={slot.key}
                                      onClick={openEditor}
                                      title={canManage ? 'Click to edit slot' : undefined}
                                      className={`border border-slate-300 bg-emerald-50 px-1.5 py-1.5 font-bold tracking-wider text-emerald-900 ${clickableClass}`}
                                    >
                                      {(saved?.label || slot.label || 'PRAYER').toUpperCase()}
                                    </td>
                                  );
                                }

                                if (effectiveType === 'LESSON' && saved?.subject_code) {
                                  return (
                                    <td
                                      key={slot.key}
                                      onClick={openEditor}
                                      title={
                                        canManage
                                          ? `${saved.subject_name} (${saved.teacher_name}) — Click to edit`
                                          : `${saved.subject_name} (${saved.teacher_name})`
                                      }
                                      className={`border border-slate-300 bg-white px-1.5 py-1.5 ${clickableClass}`}
                                    >
                                      <div className="font-mono-tabular font-bold text-slate-900">
                                        {saved.subject_code}
                                      </div>
                                      <div className="font-mono-tabular text-[10px] font-semibold text-emerald-900">
                                        {saved.teacher_initials}
                                      </div>
                                    </td>
                                  );
                                }

                                return (
                                  <td
                                    key={slot.key}
                                    onClick={openEditor}
                                    title={canManage ? 'Free period — Click to assign lesson manually' : 'Free period'}
                                    className={`border border-slate-300 bg-sky-100/90 px-1.5 py-1.5 text-[10px] font-bold tracking-wider text-sky-900 ${clickableClass}`}
                                  >
                                    FREE
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Color Key + Teacher Initials Legend */}
              <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-slate-200 pt-3 text-[11px]">
                <span className="font-bold uppercase tracking-wider text-slate-700">Key:</span>
                <span className="inline-flex items-center gap-1.5 text-slate-700">
                  <span className="h-3.5 w-3.5 rounded border border-slate-300 bg-white" /> Teaching Session
                </span>
                <span className="inline-flex items-center gap-1.5 text-sky-900">
                  <span className="h-3.5 w-3.5 rounded border border-sky-300 bg-sky-100" /> Free Time (No Session)
                </span>
                <span className="inline-flex items-center gap-1.5 text-amber-900">
                  <span className="h-3.5 w-3.5 rounded border border-amber-300 bg-amber-50" /> Break / Lunch Time (Whole Week)
                </span>
                <span className="inline-flex items-center gap-1.5 text-emerald-900">
                  <span className="h-3.5 w-3.5 rounded border border-emerald-300 bg-emerald-50" /> Prayer Session
                </span>
              </div>

              {/* Teacher Initials Legend */}
              <div className="mt-4 border-t border-slate-200 pt-4">
                <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    Subject Teachers & Initials Key ({teacherLegend.length})
                  </h3>
                  {canManage && (
                    <span className="no-print text-[11px] text-slate-500">
                      Tip: Click any lesson or free cell in the timetable to manually adjust a slot (teacher clash, max 2 periods/day per subject & max-2 combined stream limits are enforced).
                    </span>
                  )}
                </div>
                {teacherLegend.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">
                    No subject teachers registered for this year yet. Open "Subject Teachers & Periods/Week" and click "Generate General Timetable".
                  </p>
                ) : (
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {teacherLegend.map((item) => (
                      <div
                        key={`${item.initials}-${item.name}`}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                      >
                        <span className="font-mono-tabular font-bold text-emerald-900">{item.initials}</span>{' '}
                        <span className="font-semibold text-slate-900">— {item.name}</span>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {Array.from(item.subjects).join(', ')}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* SUBTAB 2: SUBJECT TEACHERS & PERIODS PER WEEK */}
      {subTab === 'ALLOCATIONS' && canManage && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form
            onSubmit={handleSaveAllocation}
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-4"
          >
            <h2 className="text-sm font-bold text-slate-900">
              Register Subject Teacher & Weekly Periods
            </h2>
            <p className="text-xs text-slate-500">
              Set the teacher name, initials shown inside the timetable grid, and periods per week for each Form.
            </p>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Class (Form)</label>
              <select
                required
                value={allocClassId}
                onChange={(e) => {
                  const cid = Number(e.target.value);
                  setAllocClassId(cid);
                  const cls = data?.classes.find((c) => c.id === cid);
                  const clsStreams = cls ? getFormStreams(cls.form_level) : ['A'];
                  setAllocTargetStreams(clsStreams);
                  setAllocCombineStreams([]);
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Select Form</option>
                {(data?.classes ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({shortFormLabel(c.form_level)})
                  </option>
                ))}
              </select>
            </div>

            {(() => {
              const selectedCls = data?.classes.find((c) => c.id === allocClassId);
              const clsStreams = selectedCls ? getFormStreams(selectedCls.form_level) : ['A'];
              return (
                <>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Target Streams for {selectedCls ? shortFormLabel(selectedCls.form_level) : 'Class'}
                    </label>
                    <div className="flex flex-wrap gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                      {clsStreams.map((st) => {
                        const checked = allocTargetStreams.includes(st);
                        return (
                          <label key={st} className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? clsStreams.filter((x) => x === st || allocTargetStreams.includes(x))
                                  : allocTargetStreams.filter((x) => x !== st);
                                if (next.length > 0) {
                                  setAllocTargetStreams(next);
                                  setAllocCombineStreams((prev) => prev.filter((x) => next.includes(x)));
                                }
                              }}
                            />
                            Stream {st}
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {clsStreams.length >= 2 && (
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Combine Streams Together at Once (Optional · Max 2 Streams)
                      </label>
                      <p className="mb-1.5 text-[11px] text-slate-500">
                        Pick 2 streams to be taught together by this teacher in one slot (e.g. F1 A & B by S.N.). Other streams (e.g. C) are scheduled separately.
                      </p>
                      <div className="flex flex-wrap gap-2.5 rounded-lg border border-amber-200 bg-amber-50/70 p-2.5">
                        {allocTargetStreams.map((st) => {
                          const checked = allocCombineStreams.includes(st);
                          const disabled = !checked && allocCombineStreams.length >= 2;
                          return (
                            <label
                              key={st}
                              className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                                disabled ? 'cursor-not-allowed text-slate-400' : 'text-amber-950'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={disabled}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    if (allocCombineStreams.length < 2) {
                                      setAllocCombineStreams([...allocCombineStreams, st]);
                                    }
                                  } else {
                                    setAllocCombineStreams(allocCombineStreams.filter((x) => x !== st));
                                  }
                                }}
                              />
                              Combine {st}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              );
            })()}

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Subject</label>
              <select
                required
                value={allocSubjectId}
                onChange={(e) => setAllocSubjectId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Select Subject</option>
                {(catalog?.subjects ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name} ({s.level})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Select Registered Staff Teacher (Optional)
              </label>
              <select
                value={allocTeacherUserId}
                onChange={(e) => {
                  const uid = e.target.value ? Number(e.target.value) : '';
                  setAllocTeacherUserId(uid);
                  const found = catalog?.teachers.find((t) => t.id === uid);
                  if (found) {
                    setAllocTeacherName(found.full_name);
                    setAllocTeacherInitials(computeInitials(found.full_name));
                  }
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Enter teacher name manually below</option>
                {(catalog?.teachers ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.full_name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">Teacher Name</label>
                <input
                  required
                  value={allocTeacherName}
                  onChange={(e) => {
                    const nextName = e.target.value;
                    setAllocTeacherName(nextName);
                    if (!allocTeacherInitials || allocTeacherInitials === computeInitials(allocTeacherName)) {
                      setAllocTeacherInitials(computeInitials(nextName));
                    }
                  }}
                  placeholder="e.g. Mwl. Samwel N."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Initials</label>
                <input
                  required
                  maxLength={12}
                  value={allocTeacherInitials}
                  onChange={(e) => setAllocTeacherInitials(e.target.value.toUpperCase())}
                  placeholder="S.N."
                  className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold uppercase"
                />
              </div>
            </div>

            <div>
              {(() => {
                const maxWeeklyPerSubject = Math.max(
                  2,
                  (data?.settings.working_days.length ?? 5) * 2
                );
                return (
                  <>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Periods Per Week (1–{maxWeeklyPerSubject} · Max 2/Day)
                    </label>
                    <input
                      type="number"
                      required
                      min={1}
                      max={maxWeeklyPerSubject}
                      value={allocPeriods}
                      onChange={(e) =>
                        setAllocPeriods(
                          Math.max(1, Math.min(maxWeeklyPerSubject, Number(e.target.value) || 1))
                        )
                      }
                      className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Max 2 periods per subject on any day ({maxWeeklyPerSubject} max across{' '}
                      {data?.settings.working_days.length ?? 5} working days).
                    </p>
                  </>
                );
              })()}
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
            >
              {busy ? 'Saving...' : 'Save Subject Allocation'}
            </button>
          </form>

          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-8">
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Registered Timetable Allocations ({data?.allocations.length ?? 0})
                </h2>
                <p className="text-xs text-slate-500">
                  Weekly lesson slot capacity per stream: <strong className="font-mono-tabular">{weeklyLessonCapacity}</strong> periods/week
                </p>
              </div>
              <button
                onClick={() => void handleGenerateTimetable()}
                disabled={busy || (data?.allocations.length ?? 0) === 0}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Generate General Teaching Timetable
              </button>
            </div>

            {/* Form weekly load summary */}
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {(data?.classes ?? []).map((c) => {
                const used = periodsByClass.get(c.id) ?? 0;
                const over = used > weeklyLessonCapacity;
                const stCount = getFormStreams(c.form_level).length;
                return (
                  <div
                    key={c.id}
                    className={`rounded-lg border p-2.5 text-center text-xs ${
                      over ? 'border-red-300 bg-red-50 text-red-900' : 'border-slate-200 bg-slate-50 text-slate-800'
                    }`}
                  >
                    <p className="font-bold">
                      {shortFormLabel(c.form_level)} ({stCount}st)
                    </p>
                    <p className="font-mono-tabular text-[11px]">
                      {used} / {weeklyLessonCapacity}
                    </p>
                  </div>
                );
              })}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2">Form</th>
                    <th className="py-2">Streams / Combined</th>
                    <th className="py-2">Subject</th>
                    <th className="py-2">Teacher</th>
                    <th className="py-2 text-center">Initials</th>
                    <th className="py-2 text-right">Periods / Wk</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.allocations ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-xs text-slate-500">
                        No subject periods registered yet. Use the form on the left to add subjects, teachers, initials, stream pairings, and weekly periods.
                      </td>
                    </tr>
                  ) : (
                    data!.allocations.map((a) => (
                      <tr key={a.id}>
                        <td className="py-2.5 font-semibold text-slate-900">
                          {a.class_name} ({shortFormLabel(a.form_level)})
                        </td>
                        <td className="py-2.5 text-xs">
                          <span className="font-mono-tabular font-semibold text-slate-800">
                            {a.target_streams === 'ALL'
                              ? getFormStreams(a.form_level).join(', ')
                              : a.target_streams}
                          </span>
                          {a.combine_streams && (
                            <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                              Combined {a.combine_streams.replace(',', ' & ')}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 text-xs text-slate-700">
                          <span className="font-mono-tabular font-bold text-slate-900">{a.subject_code}</span> ·{' '}
                          {a.subject_name}
                        </td>
                        <td className="py-2.5 text-xs text-slate-800">{a.teacher_name}</td>
                        <td className="font-mono-tabular py-2.5 text-center text-xs font-bold text-emerald-900">
                          {a.teacher_initials}
                        </td>
                        <td className="font-mono-tabular py-2.5 text-right font-semibold text-slate-900">
                          {a.periods_per_week}
                        </td>
                        <td className="py-2.5 text-right">
                          <button
                            onClick={() => void handleDeleteAllocation(a.id)}
                            className="text-slate-400 hover:text-red-600"
                            title="Remove allocation"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 3: TIME SLOTS, BREAK & PRAYER SETTINGS */}
      {subTab === 'SETTINGS' && canManage && (
        <form onSubmit={handleSaveSettings} className="space-y-6 rounded-xl border border-slate-200 bg-white p-6">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Working Days, Horizontal Time Slots, Break & Prayer Configuration
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Configure which days appear vertically per Form, the horizontal period hours, and exact days & times for Break and Prayer sessions.
            </p>
          </div>

          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-700">
              School Working Days (Listed Vertically per Form)
            </p>
            <div className="flex flex-wrap gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
              {ALL_WEEK_DAYS.map((day) => {
                const checked = draftDays.includes(day);
                return (
                  <label key={day} className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setDraftDays(ALL_WEEK_DAYS.filter((d) => d === day || draftDays.includes(d)));
                        } else if (draftDays.length > 1) {
                          setDraftDays(draftDays.filter((d) => d !== day));
                        }
                      }}
                    />
                    {day}
                  </label>
                );
              })}
            </div>
          </div>

          {/* Class Streams Configuration for General Timetable (Supports 3 or more streams) */}
          <div>
            <p className="mb-1 text-xs font-bold uppercase tracking-wide text-slate-700">
              Class Streams for Timetable (Supports 1, 2, 3, or More Streams per Form)
            </p>
            <p className="mb-2 text-[11px] text-slate-500">
              Displayed in the Stream column after Day on the General Teaching Timetable. Enter comma-separated streams (e.g. A, B, C or A, B, C, D) or pick a preset count.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {['1', '2', '3', '4', '5', '6'].map((formKey) => {
                const roman = ['I', 'II', 'III', 'IV', 'V', 'VI'][Number(formKey) - 1];
                const current = draftClassStreams[formKey] || ['A'];
                return (
                  <div key={formKey} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-emerald-950">Form {roman}</span>
                      <div className="flex gap-1">
                        {[
                          { label: '1 (A)', val: ['A'] },
                          { label: '2 (A,B)', val: ['A', 'B'] },
                          { label: '3 (A,B,C)', val: ['A', 'B', 'C'] },
                          { label: '4 (A-D)', val: ['A', 'B', 'C', 'D'] },
                        ].map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() =>
                              setDraftClassStreams({ ...draftClassStreams, [formKey]: preset.val })
                            }
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                              current.join(',') === preset.val.join(',')
                                ? 'border-emerald-900 bg-emerald-900 text-white'
                                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      value={current.join(', ')}
                      onChange={(e) => {
                        const parsed = e.target.value
                          .split(',')
                          .map((s) => s.trim().toUpperCase())
                          .filter(Boolean);
                        setDraftClassStreams({
                          ...draftClassStreams,
                          [formKey]: parsed.length > 0 ? Array.from(new Set(parsed)) : ['A'],
                        });
                      }}
                      placeholder="A, B, C"
                      className="font-mono-tabular mt-2 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold uppercase"
                    />
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-700">
                Horizontal Time Columns ({draftSlots.length} Slots)
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setDraftSlots([
                      ...draftSlots,
                      {
                        key: `P_${Date.now()}`,
                        label: `Period ${draftSlots.filter((s) => s.slotType === 'LESSON').length + 1}`,
                        startTime: '15:15',
                        endTime: '15:55',
                        slotType: 'LESSON',
                        days: [...draftDays],
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Lesson Period
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDraftSlots([
                      ...draftSlots,
                      {
                        key: `BREAK_${Date.now()}`,
                        label: 'Break Time',
                        startTime: '10:00',
                        endTime: '10:30',
                        slotType: 'BREAK',
                        days: [...draftDays],
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Break Time
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDraftSlots([
                      ...draftSlots,
                      {
                        key: `LUNCH_${Date.now()}`,
                        label: 'Lunch Time',
                        startTime: '12:30',
                        endTime: '13:15',
                        slotType: 'BREAK',
                        days: [...draftDays],
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Lunch Time
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDraftSlots([
                      ...draftSlots,
                      {
                        key: `PRAYER_${Date.now()}`,
                        label: 'Prayer',
                        startTime: '07:30',
                        endTime: '07:55',
                        slotType: 'PRAYER',
                        days: ['Monday', 'Friday'].filter((d) => draftDays.includes(d)),
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Prayer Time
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="px-2.5 py-2">Slot Label</th>
                    <th className="px-2.5 py-2">Start</th>
                    <th className="px-2.5 py-2">End</th>
                    <th className="px-2.5 py-2">Type</th>
                    <th className="px-2.5 py-2">Active Days (Applies to Break / Prayer / Lesson)</th>
                    <th className="px-2.5 py-2 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {draftSlots.map((slot, idx) => (
                    <tr key={slot.key}>
                      <td className="px-2.5 py-2">
                        <input
                          required
                          value={slot.label}
                          onChange={(e) => {
                            const next = [...draftSlots];
                            next[idx] = { ...slot, label: e.target.value };
                            setDraftSlots(next);
                          }}
                          className="w-36 rounded border border-slate-300 px-2 py-1.5 text-xs font-semibold"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          type="time"
                          required
                          value={slot.startTime}
                          onChange={(e) => {
                            const next = [...draftSlots];
                            next[idx] = { ...slot, startTime: e.target.value };
                            setDraftSlots(next);
                          }}
                          className="font-mono-tabular rounded border border-slate-300 px-2 py-1 text-xs"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <input
                          type="time"
                          required
                          value={slot.endTime}
                          onChange={(e) => {
                            const next = [...draftSlots];
                            next[idx] = { ...slot, endTime: e.target.value };
                            setDraftSlots(next);
                          }}
                          className="font-mono-tabular rounded border border-slate-300 px-2 py-1 text-xs"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <select
                          value={slot.slotType}
                          onChange={(e) => {
                            const next = [...draftSlots];
                            next[idx] = {
                              ...slot,
                              slotType: e.target.value as 'LESSON' | 'BREAK' | 'PRAYER',
                            };
                            setDraftSlots(next);
                          }}
                          className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold"
                        >
                          <option value="LESSON">Lesson Period</option>
                          <option value="BREAK">Break Time</option>
                          <option value="PRAYER">Prayer Time</option>
                        </select>
                      </td>
                      <td className="px-2.5 py-2">
                        <div className="flex flex-wrap gap-2">
                          {draftDays.map((day) => {
                            const active = !slot.days || slot.days.length === 0 || slot.days.includes(day);
                            return (
                              <label key={day} className="inline-flex items-center gap-1 text-[11px] text-slate-700">
                                <input
                                  type="checkbox"
                                  checked={active}
                                  onChange={(e) => {
                                    const current = slot.days && slot.days.length > 0 ? slot.days : [...draftDays];
                                    const updated = e.target.checked
                                      ? Array.from(new Set([...current, day]))
                                      : current.filter((d) => d !== day);
                                    const next = [...draftSlots];
                                    next[idx] = { ...slot, days: updated };
                                    setDraftSlots(next);
                                  }}
                                />
                                {shortDayLabel(day)}
                              </label>
                            );
                          })}
                        </div>
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        {draftSlots.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setDraftSlots(draftSlots.filter((_, i) => i !== idx))}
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

          <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
            >
              <Save className="h-4 w-4" />
              {busy ? 'Saving...' : 'Save Time, Break & Prayer Settings'}
            </button>
          </div>
        </form>
      )}

      {/* Manual Cell Edit Modal */}
      {editingCell && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSaveManualCell}
            className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Edit Slot · {editingCell.className} (Stream {editingCell.streamCode}) · {editingCell.day}
                </h3>
                <p className="font-mono-tabular text-xs text-slate-500">
                  {editingCell.slot.startTime}–{editingCell.slot.endTime} ({editingCell.slot.label})
                </p>
              </div>
              <button type="button" onClick={() => setEditingCell(null)} className="text-slate-400">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Slot Entry Type</label>
              <select
                value={editingCell.entryType}
                onChange={(e) =>
                  setEditingCell({
                    ...editingCell,
                    entryType: e.target.value as 'LESSON' | 'BREAK' | 'PRAYER' | 'FREE',
                  })
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="LESSON">Teaching Lesson</option>
                <option value="BREAK">Break Time</option>
                <option value="PRAYER">Prayer Time</option>
                <option value="FREE">Free / Unassigned Period</option>
              </select>
            </div>

            {editingCell.entryType === 'LESSON' && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Subject</label>
                  <select
                    required
                    value={editingCell.subjectId}
                    onChange={(e) =>
                      setEditingCell({
                        ...editingCell,
                        subjectId: e.target.value ? Number(e.target.value) : '',
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="">Select Subject</option>
                    {(catalog?.subjects ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Teacher Name</label>
                    <input
                      required
                      value={editingCell.teacherName}
                      onChange={(e) =>
                        setEditingCell({
                          ...editingCell,
                          teacherName: e.target.value,
                        })
                      }
                      placeholder="Teacher name"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Initials</label>
                    <input
                      required
                      value={editingCell.teacherInitials}
                      onChange={(e) =>
                        setEditingCell({
                          ...editingCell,
                          teacherInitials: e.target.value.toUpperCase(),
                        })
                      }
                      placeholder="K.S."
                      className="font-mono-tabular w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase"
                    />
                  </div>
                </div>
              </>
            )}

            {(editingCell.entryType === 'BREAK' || editingCell.entryType === 'PRAYER') && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Display Label</label>
                <input
                  value={editingCell.label}
                  onChange={(e) => setEditingCell({ ...editingCell, label: e.target.value })}
                  placeholder={editingCell.entryType}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setEditingCell(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white"
              >
                Save Slot
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
