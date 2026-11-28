import { useEffect, useRef, useState } from 'react';
import { Award, Download, FileImage, Printer, Trash2, Upload, User } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import {
  downloadElementAsPng,
  downloadElementsAsPdf,
  sanitizeFilename,
} from '../lib/downloadHelpers.ts';
import type { CertificateCandidate, SchoolSettings, UserProfile } from '../shared/types.ts';
import { SchoolImage } from './SchoolImage.tsx';

function DistrictNationalShieldEmblem({ district }: { district: string }) {
  return (
    <svg
      viewBox="0 0 100 112"
      className="h-16 w-16 shrink-0"
      role="img"
      aria-label={`${district} Official Emblem`}
    >
      <defs>
        <linearGradient id="shieldGold" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#F59E0B" />
          <stop offset="50%" stopColor="#B45309" />
          <stop offset="100%" stopColor="#78350F" />
        </linearGradient>
        <linearGradient id="shieldGreen" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#065F46" />
          <stop offset="100%" stopColor="#022C22" />
        </linearGradient>
      </defs>
      <path
        d="M12 10 H88 V54 C88 82 50 104 50 104 C50 104 12 82 12 54 Z"
        fill="url(#shieldGreen)"
        stroke="url(#shieldGold)"
        strokeWidth="4.5"
      />
      <clipPath id="shieldClip">
        <path d="M16 14 H84 V53 C84 78 50 98 50 98 C50 98 16 78 16 53 Z" />
      </clipPath>
      <g clipPath="url(#shieldClip)">
        <path d="M10 86 L90 22 L90 38 L10 102 Z" fill="#FBBF24" />
        <path d="M10 92 L90 28 L90 34 L10 98 Z" fill="#0F172A" />
        <path d="M10 100 L90 36 L90 106 L10 106 Z" fill="#0369A1" opacity="0.88" />
      </g>
      <circle cx="50" cy="34" r="10" fill="#FEF3C7" stroke="#B45309" strokeWidth="2" />
      <path d="M50 26 L53 33 L50 39 L47 33 Z" fill="#B45309" />
      <text
        x="50"
        y="83"
        textAnchor="middle"
        fill="#FEF3C7"
        fontSize="8"
        fontWeight="700"
        letterSpacing="1"
      >
        TANZANIA
      </text>
    </svg>
  );
}

function CertificateGoldSeal() {
  return (
    <svg viewBox="0 0 110 110" className="h-18 w-18 shrink-0" aria-hidden="true">
      <defs>
        <radialGradient id="sealBg" cx="50%" cy="40%" r="60%">
          <stop offset="0%" stopColor="#FDE68A" />
          <stop offset="60%" stopColor="#D97706" />
          <stop offset="100%" stopColor="#78350F" />
        </radialGradient>
      </defs>
      <path d="M36 74 L26 106 L40 97 L48 106 L52 78 Z" fill="#064E3B" />
      <path d="M74 74 L84 106 L70 97 L62 106 L58 78 Z" fill="#064E3B" />
      <circle cx="55" cy="48" r="34" fill="url(#sealBg)" stroke="#78350F" strokeWidth="2.5" strokeDasharray="4 2" />
      <circle cx="55" cy="48" r="27" fill="none" stroke="#FFFBEB" strokeWidth="1.5" />
      <text x="55" y="42" textAnchor="middle" fill="#451A03" fontSize="8" fontWeight="800" letterSpacing="1">
        MERIT
      </text>
      <text x="55" y="53" textAnchor="middle" fill="#451A03" fontSize="9.5" fontWeight="900" letterSpacing="0.8">
        EXCELLENCE
      </text>
      <text x="55" y="64" textAnchor="middle" fill="#78350F" fontSize="7" fontWeight="700">
        ★ HONOURS ★
      </text>
    </svg>
  );
}

export function CertificatesModule({
  user,
  school,
  onSchoolUpdated,
}: {
  user: UserProfile;
  school: SchoolSettings;
  onSchoolUpdated: (s: SchoolSettings) => void;
}) {
  const [exams, setExams] = useState<
    Array<{ id: number; name: string; academic_year_name: string; status: string; level: string }>
  >([]);
  const [examId, setExamId] = useState<number | ''>('');
  const [formFilter, setFormFilter] = useState<number | 'ALL'>('ALL');
  const [certificates, setCertificates] = useState<CertificateCandidate[]>([]);
  const [examInfo, setExamInfo] = useState<{
    name: string;
    academic_year_name: string;
    level: string;
    status: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const certRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const canUploadSchoolMedia =
    user.roles.includes('IT_ADMIN') || user.permissions.includes('system.media.manage');
  const canUploadStudentPhoto =
    user.roles.includes('IT_ADMIN') ||
    user.permissions.includes('academic.students.manage') ||
    user.permissions.includes('reports.generate') ||
    user.permissions.includes('certificates.view');

  useEffect(() => {
    apiRequest<{ examinations: typeof exams }>('/api/examinations')
      .then((res) => {
        setExams(res.examinations);
        if (res.examinations.length > 0) setExamId(res.examinations[0].id);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Unable to load examinations.');
      });
  }, []);

  async function loadCertificates() {
    if (!examId) return;
    setLoading(true);
    setError(null);
    try {
      const qs = formFilter !== 'ALL' ? `?formLevel=${formFilter}` : '';
      const res = await apiRequest<{
        school: SchoolSettings;
        exam: typeof examInfo;
        certificates: CertificateCandidate[];
      }>(`/api/examinations/${examId}/certificates${qs}`);
      setExamInfo(res.exam);
      setCertificates(res.certificates);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load merit certificates.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadCertificates();
  }, [examId, formFilter]);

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
      setNotice('Student photograph updated on merit certificate.');
      await loadCertificates();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Photo upload failed.');
    }
  }

  async function handleRemoveStudentPhoto(studentId: number) {
    setError(null);
    try {
      await apiRequest(`/api/students/${studentId}/photo`, { method: 'DELETE' });
      setNotice('Student photograph removed.');
      await loadCertificates();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to remove photo.');
    }
  }

  async function handleUploadNationalLogo(file: File) {
    setError(null);
    setNotice(null);
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await apiRequest<{ school: SchoolSettings }>('/api/school/media/national_logo', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      onSchoolUpdated(res.school);
      setNotice('National / District logo updated for all official certificates.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Logo upload failed.');
    }
  }

  async function handleDownloadAllPdf() {
    const nodes = certificates
      .map((c) => certRefs.current[`${c.studentId}-${c.gender}`])
      .filter((el): el is HTMLDivElement => Boolean(el));
    if (nodes.length === 0) return;
    setError(null);
    setDownloadingKey('ALL_PDF');
    try {
      const formSuffix = formFilter === 'ALL' ? 'All_Forms' : `Form_${formFilter}`;
      const fname = sanitizeFilename(
        `Mabira_Merit_Certificates_${examInfo?.name || 'Exam'}_${formSuffix}`
      );
      await downloadElementsAsPdf(nodes, fname, 'landscape');
      setNotice(`Downloaded ${nodes.length} merit certificate(s) as PDF.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to export certificates PDF.');
    } finally {
      setDownloadingKey(null);
    }
  }

  async function handleDownloadSingle(cert: CertificateCandidate, format: 'pdf' | 'png') {
    const key = `${cert.studentId}-${cert.gender}`;
    const node = certRefs.current[key];
    if (!node) return;
    setError(null);
    setDownloadingKey(`${key}-${format}`);
    try {
      const base = sanitizeFilename(
        `Certificate_${cert.className}_${cert.gender === 'M' ? 'Best_Male' : 'Best_Female'}_${cert.fullName}`
      );
      if (format === 'pdf') {
        await downloadElementsAsPdf([node], base, 'landscape');
      } else {
        await downloadElementAsPng(node, base);
      }
      setNotice(`Downloaded ${cert.fullName}'s certificate as ${format.toUpperCase()}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Unable to download certificate ${format.toUpperCase()}.`);
    } finally {
      setDownloadingKey(null);
    }
  }

  const issueDate = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });

  return (
    <div className="space-y-6">
      {/* Screen Toolbar */}
      <div className="no-print rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Merit Certificates — Best Male & Best Female Per Class
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Honours the highest-ranking Male (Boy) and Female (Girl) scholar per Form. Header displays United Republic of Tanzania, District Council, and School centered between both official logos, with the student portrait directly above the recipient name.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canUploadSchoolMedia && (
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                <Upload className="h-3.5 w-3.5" />
                {school.national_logo_url ? 'Replace National/District Logo' : 'Upload National/District Logo'}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadNationalLogo(f);
                  }}
                />
              </label>
            )}
            <button
              onClick={() => void handleDownloadAllPdf()}
              disabled={certificates.length === 0 || downloadingKey !== null}
              className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <Download className="h-4 w-4" />
              {downloadingKey === 'ALL_PDF'
                ? 'Generating PDF...'
                : `Download All PDF (${certificates.length})`}
            </button>
            <button
              onClick={() => window.print()}
              disabled={certificates.length === 0}
              className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <Printer className="h-4 w-4" />
              Print
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Examination</label>
            <select
              value={examId}
              onChange={(e) => setExamId(Number(e.target.value))}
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
            <label className="mb-1 block text-xs font-semibold text-slate-700">Class (Form) Filter</label>
            <select
              value={formFilter}
              onChange={(e) => setFormFilter(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="ALL">All Forms in Examination</option>
              <option value={1}>Form I</option>
              <option value={2}>Form II</option>
              <option value={3}>Form III</option>
              <option value={4}>Form IV</option>
              <option value={5}>Form V</option>
              <option value={6}>Form VI</option>
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div className="no-print rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="no-print rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {/* Printable / Downloadable Certificates */}
      <div className="print-only-container space-y-8">
        {loading ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            Generating official merit certificates...
          </div>
        ) : certificates.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            No complete graded male or female candidates found for the selected examination and Form. Enter examination marks first.
          </div>
        ) : (
          certificates.map((cert) => {
            const key = `${cert.studentId}-${cert.gender}`;
            return (
              <div key={key} className="space-y-2">
                {/* Screen-only quick action & download bar */}
                <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs">
                  <div className="flex items-center gap-2">
                    <Award className="h-4 w-4 text-amber-700" />
                    <span className="font-bold text-slate-900">{cert.awardTitle}</span>
                    <span className="text-slate-400">·</span>
                    <span className="font-semibold text-emerald-900">{cert.fullName}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => void handleDownloadSingle(cert, 'pdf')}
                      disabled={downloadingKey !== null}
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-900 bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {downloadingKey === `${key}-pdf` ? 'Downloading...' : 'Download PDF'}
                    </button>
                    <button
                      onClick={() => void handleDownloadSingle(cert, 'png')}
                      disabled={downloadingKey !== null}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <FileImage className="h-3.5 w-3.5" />
                      {downloadingKey === `${key}-png` ? 'Saving PNG...' : 'Download PNG'}
                    </button>
                    {canUploadStudentPhoto && (
                      <>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-emerald-900 px-3 py-1.5 font-semibold text-white hover:bg-emerald-800">
                          <Upload className="h-3.5 w-3.5" />
                          {cert.photoUrl ? 'Replace Photo' : 'Upload Student Photo'}
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void handleUploadStudentPhoto(cert.studentId, f);
                            }}
                          />
                        </label>
                        {cert.photoUrl && (
                          <button
                            onClick={() => void handleRemoveStudentPhoto(cert.studentId)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-slate-600 hover:bg-slate-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Remove Photo
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Graphic-Designer A4 Landscape Certificate Surface */}
                <div
                  ref={(el) => {
                    certRefs.current[key] = el;
                  }}
                  className="certificate-page relative overflow-hidden rounded-lg border-[6px] border-emerald-950 bg-[#FFFDF7] p-3 shadow-lg"
                >
                  {/* Inner Gold Ornamental Frame */}
                  <div className="relative border-[3px] border-amber-700/80 px-8 py-5">
                    {/* Thin Emerald Inner Hairline */}
                    <div className="pointer-events-none absolute inset-2 border border-emerald-900/30" />

                    {/* Decorative Corner Filigree Brackets */}
                    <svg className="pointer-events-none absolute left-3 top-3 h-10 w-10 text-amber-700" viewBox="0 0 40 40">
                      <path d="M2 38 V6 C2 3 3 2 6 2 H38 M8 28 V10 C8 8 8 8 10 8 H28" fill="none" stroke="currentColor" strokeWidth="2.2" />
                    </svg>
                    <svg className="pointer-events-none absolute right-3 top-3 h-10 w-10 text-amber-700" viewBox="0 0 40 40">
                      <path d="M38 38 V6 C38 3 37 2 34 2 H2 M32 28 V10 C32 8 32 8 30 8 H12" fill="none" stroke="currentColor" strokeWidth="2.2" />
                    </svg>
                    <svg className="pointer-events-none absolute bottom-3 left-3 h-10 w-10 text-amber-700" viewBox="0 0 40 40">
                      <path d="M2 2 V34 C2 37 3 38 6 38 H38 M8 12 V30 C8 32 8 32 10 32 H28" fill="none" stroke="currentColor" strokeWidth="2.2" />
                    </svg>
                    <svg className="pointer-events-none absolute bottom-3 right-3 h-10 w-10 text-amber-700" viewBox="0 0 40 40">
                      <path d="M38 2 V34 C38 37 37 38 34 38 H2 M32 12 V30 C32 32 32 32 30 32 H12" fill="none" stroke="currentColor" strokeWidth="2.2" />
                    </svg>

                    {/* TOP INSTITUTIONAL HEADER: School Logo (Left) | United Republic of Tanzania -> District -> School (Centered between logos) | National / District Logo (Right) */}
                    <div className="relative z-10 grid grid-cols-12 items-center gap-4 border-b border-amber-700/35 pb-3.5">
                      {/* LEFT LOGO: School Logo */}
                      <div className="col-span-2 flex justify-start">
                        <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg border-2 border-amber-700/65 bg-white p-1 shadow-sm">
                          <SchoolImage
                            src={school.logo_url}
                            alt={school.school_name}
                            variant="crest"
                            className="h-full w-full object-contain"
                          />
                        </div>
                      </div>

                      {/* CENTER BETWEEN BOTH LOGOS: 1) United Republic of Tanzania, 2) District, 3) School */}
                      <div className="col-span-8 text-center">
                        <p className="text-xs font-extrabold uppercase tracking-[0.22em] text-emerald-950">
                          The United Republic of {school.country}
                        </p>
                        <p className="mt-0.5 text-xs font-bold uppercase tracking-[0.16em] text-amber-800">
                          {school.district} · {school.region}
                        </p>
                        <h2 className="font-serif-school mt-1 text-2xl font-extrabold uppercase tracking-wider text-emerald-950">
                          {school.school_name}
                        </h2>
                        <p className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-600">
                          "{school.motto}"
                        </p>
                      </div>

                      {/* RIGHT LOGO: National / District Logo */}
                      <div className="col-span-2 flex justify-end">
                        <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg border-2 border-amber-700/65 bg-white p-1 shadow-sm">
                          {school.national_logo_url ? (
                            <SchoolImage
                              src={school.national_logo_url}
                              alt="National / District Emblem"
                              variant="crest"
                              className="h-full w-full object-contain"
                            />
                          ) : (
                            <DistrictNationalShieldEmblem district={school.district} />
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Certificate Title & Best Male / Best Female Award Banner */}
                    <div className="relative z-10 mt-3 text-center">
                      <h3 className="font-serif-school text-[26px] font-extrabold uppercase tracking-wider text-emerald-950 leading-tight">
                        Certificate of Academic Excellence
                      </h3>
                      <div className="mx-auto mt-1.5 inline-block rounded-sm border border-amber-500 bg-gradient-to-r from-emerald-950 via-emerald-900 to-emerald-950 px-8 py-1 shadow-sm">
                        <span className="text-xs font-extrabold uppercase tracking-[0.22em] text-amber-300">
                          {cert.awardTitle}
                        </span>
                      </div>
                    </div>

                    {/* Recipient Block: Student Portrait Centered Directly ABOVE His/Her Name */}
                    <div className="relative z-10 mx-auto mt-3.5 max-w-3xl text-center">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-600">
                        This prestigious merit honour is proudly awarded to
                      </p>

                      {/* Student Photo Directly Above Student Name */}
                      <div className="mt-2.5 flex justify-center">
                        <div className="relative flex h-26 w-22 items-center justify-center overflow-hidden rounded-t-full rounded-b-lg border-[3px] border-amber-700 bg-emerald-950/5 shadow-md ring-2 ring-emerald-900/20">
                          {cert.photoUrl ? (
                            <SchoolImage
                              src={cert.photoUrl}
                              alt={cert.fullName}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex flex-col items-center justify-center text-emerald-900/60">
                              <User className="h-9 w-9" />
                              <span className="mt-0.5 text-[8px] font-bold uppercase tracking-wider">
                                Student Photo
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Recipient Name Immediately Below Student Portrait */}
                      <p className="font-serif-school mt-2 inline-block min-w-[340px] border-b-2 border-amber-700/60 px-6 pb-1 text-3xl font-bold tracking-wide text-slate-900">
                        {cert.fullName}
                      </p>

                      <p className="mt-2 text-sm leading-relaxed text-slate-700">
                        Admission No.{' '}
                        <strong className="font-mono-tabular text-slate-900">{cert.admissionNumber}</strong> of{' '}
                        <strong className="text-emerald-950">
                          {cert.className}
                          {cert.combinationCode ? ` (${cert.combinationCode})` : ''}
                        </strong>{' '}
                        for achieving outstanding academic distinction as the{' '}
                        <strong>
                          {cert.gender === 'M' ? 'Top Male (Boy) Scholar' : 'Top Female (Girl) Scholar'}
                        </strong>{' '}
                        in <strong>{examInfo?.name}</strong> (Academic Year {examInfo?.academic_year_name}).
                      </p>

                      {/* Academic Distinction Metrics Strip */}
                      <div className="mx-auto mt-3 grid max-w-2xl grid-cols-5 divide-x divide-amber-700/30 rounded-lg border border-amber-700/40 bg-amber-50/50 py-2 text-center">
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Division</p>
                          <p className="font-mono-tabular text-sm font-extrabold text-emerald-950">
                            Div {cert.division}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Points</p>
                          <p className="font-mono-tabular text-sm font-extrabold text-slate-900">
                            {cert.nectaPoints ?? '—'}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Average</p>
                          <p className="font-mono-tabular text-sm font-extrabold text-emerald-950">
                            {cert.averageMark !== null ? `${cert.averageMark}%` : '—'}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">NECTA GPA</p>
                          <p className="font-mono-tabular text-sm font-extrabold text-slate-900">
                            {cert.nectaGpa ?? '—'}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Form Rank</p>
                          <p className="font-mono-tabular text-sm font-extrabold text-amber-800">
                            #{cert.positionInClass ?? 1} / {cert.totalInClass}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Bottom Signatories & Gold Seal */}
                    <div className="relative z-10 mt-4 grid grid-cols-12 items-end gap-4 pt-1">
                      <div className="col-span-4 text-center">
                        <div className="mx-auto mb-1 h-6 w-44 border-b border-slate-600" />
                        <p className="text-xs font-bold uppercase tracking-wide text-slate-900">
                          Academic Master
                        </p>
                        <p className="text-[10px] text-slate-500">{school.school_name}</p>
                      </div>

                      <div className="col-span-4 flex flex-col items-center">
                        <CertificateGoldSeal />
                        <p className="mt-0.5 font-mono-tabular text-[10px] font-semibold text-slate-600">
                          Issued on {issueDate}
                        </p>
                      </div>

                      <div className="col-span-4 text-center">
                        <div className="mx-auto mb-1 h-6 w-44 border-b border-slate-600" />
                        <p className="text-xs font-bold uppercase tracking-wide text-slate-900">
                          {school.headmaster_name}
                        </p>
                        <p className="text-[10px] text-slate-500">{school.headmaster_title}</p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
