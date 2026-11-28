export type RoleCode =
  | 'IT_ADMIN'
  | 'HEADMASTER'
  | 'ACADEMIC_MASTER'
  | 'EXAM_MASTER'
  | 'TEACHER';

export type EducationLevel = 'O_LEVEL' | 'A_LEVEL';
export type Gender = 'M' | 'F';
export type BoardingStatus = 'DAY' | 'BOARDING';

export type MarkStatus = 'PRESENT' | 'ABSENT' | 'INCOMPLETE' | 'EXEMPTED';

export type ExamType =
  | 'INTERNAL_MIDTERM'
  | 'INTERNAL_TERMINAL'
  | 'INTERNAL_ANNUAL'
  | 'NECTA_MOCK'
  | 'NECTA_FTNA'
  | 'NECTA_CSEE'
  | 'NECTA_ACSEE';

export type ExamWorkflowStatus =
  | 'DRAFT'
  | 'MARKS_ENTRY'
  | 'VERIFIED'
  | 'SUBMITTED_FOR_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'PUBLISHED';

export interface GradeBand {
  grade: string;
  minScore: number;
  maxScore: number;
  nectaPoints: number;
  tcuPoints?: number;
  isPass: boolean;
  isPrincipalPass?: boolean;
  isSubsidiaryPass?: boolean;
  remark: string;
}

export interface DivisionBand {
  division: 'I' | 'II' | 'III' | 'IV' | '0';
  minPoints: number;
  maxPoints: number;
  label: string;
}

export interface GradingRuleConfig {
  level: EducationLevel;
  gradeBands: GradeBand[];
  divisionBands: DivisionBand[];
  minSubjectsForDivision: number;
  requireMinPassForDivIV: boolean;
  minCreditsOrPassesRule: 'NECTA_CSEE_1C_OR_2D' | 'NECTA_ACSEE_1E_OR_2S' | 'NONE';
  enforceGeneralStudiesPassCap: boolean;
  generalStudiesSubjectCode: string;
  treatMissingAsIncomplete: boolean;
}

export interface FlyingImageItem {
  id: string;
  url: string;
  title: string;
  caption: string;
}

export interface SchoolSettings {
  id: number;
  school_name: string;
  district: string;
  region: string;
  country: string;
  address: string;
  phone_primary: string;
  phone_secondary: string;
  email: string;
  motto: string;
  registration_number: string;
  headmaster_name: string;
  headmaster_title: string;
  report_header: string;
  report_footer: string;
  primary_color: string;
  accent_color: string;
  logo_url: string;
  national_logo_url?: string;
  hero_image_url: string;
  study_image_url: string;
  show_ambient_images: number;
  flying_images_json?: string;
  flying_images?: FlyingImageItem[];
  flying_image_interval_sec?: number;
  updated_at: string;
}

export interface UserProfile {
  id: number;
  full_name: string;
  username: string;
  email: string;
  phone: string | null;
  status: 'PENDING_VERIFICATION' | 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
  is_email_verified: number;
  responsibilities?: string;
  last_login_at?: string | null;
  custom_permissions?: { grant: string[]; revoke: string[] } | null;
  roles: RoleCode[];
  permissions: string[];
  created_at: string;
}

export interface TimetableSlotConfig {
  key: string;
  label: string;
  startTime: string;
  endTime: string;
  slotType: 'LESSON' | 'BREAK' | 'PRAYER';
  days: string[];
}

export interface TimetableSettings {
  id: number;
  working_days: string[];
  slots: TimetableSlotConfig[];
  class_streams: Record<string, string[]>;
  updated_at: string;
}

export interface TimetableAllocation {
  id: number;
  academic_year_id: number;
  class_id: number;
  class_name: string;
  form_level: number;
  subject_id: number;
  subject_code: string;
  subject_name: string;
  teacher_user_id: number | null;
  teacher_name: string;
  teacher_initials: string;
  periods_per_week: number;
  target_streams: string;
  combine_streams: string;
}

export interface TimetableEntry {
  id: number;
  academic_year_id: number;
  class_id: number;
  stream_code: string;
  day_of_week: string;
  slot_key: string;
  subject_id: number | null;
  subject_code: string | null;
  subject_name: string | null;
  teacher_user_id: number | null;
  teacher_name: string | null;
  teacher_initials: string | null;
  entry_type: 'LESSON' | 'BREAK' | 'PRAYER' | 'FREE';
  label: string | null;
}

export interface CertificateCandidate {
  studentId: number;
  admissionNumber: string;
  fullName: string;
  gender: Gender;
  photoUrl: string;
  classId: number;
  className: string;
  formLevel: number;
  level: EducationLevel;
  combinationCode?: string | null;
  totalMarks: number | null;
  averageMark: number | null;
  nectaPoints: number | null;
  nectaGpa: number | null;
  division: string;
  positionInClass: number | null;
  totalInClass: number;
  awardTitle: string;
}

export type AssessmentComponentType = 'THEORY' | 'PRACTICAL' | 'OTHER' | 'CA';
export type AggregationMode =
  | 'SINGLE_PAPER'
  | 'RAW_SUM_TO_100'
  | 'WEIGHTED_COMPONENTS'
  | 'BEST_COMPONENTS';
export type FormatAuthority = 'OFFICIAL_NECTA' | 'SCHOOL_CONFIGURABLE';

export interface AssessmentComponentDef {
  id: number;
  formatId: number;
  paperCode: string;
  componentName: string;
  componentType: AssessmentComponentType;
  maxMarks: number;
  weightPercent: number | null;
  durationMinutes: number | null;
  isRequired: boolean;
  rubricSummary: string;
  sortOrder: number;
}

export interface SubjectAssessmentFormat {
  id: number;
  subjectId: number;
  subjectCode?: string;
  subjectName?: string;
  level: EducationLevel;
  examCategory: string;
  formatName: string;
  sourceAuthority: FormatAuthority;
  officialDocRef: string;
  officialDocUrl: string;
  aggregationMode: AggregationMode;
  totalRawMarks: number;
  requiresAllRequiredComponents: boolean;
  notes: string;
  isDefault: boolean;
  isActive: boolean;
  components: AssessmentComponentDef[];
}

export interface ComponentMarkInput {
  componentId: number;
  paperCode: string;
  componentName: string;
  componentType: AssessmentComponentType;
  maxMarks: number;
  weightPercent: number | null;
  isRequired: boolean;
  rawScore: number | null;
  status: MarkStatus;
}

export interface ComputedComponentResult {
  componentId: number;
  paperCode: string;
  componentName: string;
  componentType: AssessmentComponentType;
  maxMarks: number;
  weightPercent: number | null;
  rawScore: number | null;
  percentScore: number | null;
  status: MarkStatus;
}

export interface SubjectMarkInput {
  subjectId: number;
  subjectCode: string;
  subjectName: string;
  isPrincipal: boolean;
  isSubsidiary: boolean;
  isGeneralStudies: boolean;
  isExempted: boolean;
  score: number | null;
  status: MarkStatus;
  components?: ComponentMarkInput[];
  aggregationLabel?: string;
}

export interface ComputedSubjectResult {
  subjectId: number;
  subjectCode: string;
  subjectName: string;
  isPrincipal: boolean;
  isSubsidiary: boolean;
  score: number | null;
  status: MarkStatus;
  grade: string;
  nectaPoints: number | null;
  tcuPoints: number | null;
  remark: string;
  subjectPosition?: number | null;
  subjectTotalSat?: number;
  components?: ComputedComponentResult[];
  theoryScore?: number | null;
  practicalScore?: number | null;
  otherScore?: number | null;
  hasPractical?: boolean;
  aggregationLabel?: string;
}

export interface ComputedStudentResult {
  studentId: number;
  admissionNumber: string;
  fullName: string;
  gender: Gender;
  classId: number;
  className: string;
  stream: string;
  combinationCode?: string | null;
  level: EducationLevel;
  subjects: ComputedSubjectResult[];
  satCount: number;
  registeredCount: number;
  absentCount: number;
  incompleteCount: number;
  exemptedCount: number;
  totalMarks: number | null;
  averageMark: number | null;
  nectaPoints: number | null;
  tcuPoints: number | null;
  nectaGpa: number | null;
  division: 'I' | 'II' | 'III' | 'IV' | '0' | 'INC' | 'ABS';
  gsCapApplied: boolean;
  divisionNote: string;
  positionInClass: number | null;
  totalInClass: number;
  positionInStream: number | null;
  totalInStream: number;
}

export interface TopStudentRankings {
  overallTop10: ComputedStudentResult[];
  boysTop10: ComputedStudentResult[];
  girlsTop10: ComputedStudentResult[];
}

export interface SubjectAnalytics {
  subjectId: number;
  subjectCode: string;
  subjectName: string;
  registered: number;
  sat: number;
  absent: number;
  incomplete: number;
  meanScore: number | null;
  passCount: number;
  failCount: number;
  passRate: number | null;
  subjectGpa: number | null;
  gradeCounts: Record<string, number>;
  rank: number | null;
}

export interface ClassAnalyticsSummary {
  totalRegistered: number;
  totalSat: number;
  totalIncomplete: number;
  totalAbsent: number;
  divisionCounts: Record<'I' | 'II' | 'III' | 'IV' | '0' | 'INC' | 'ABS', number>;
  passRate: number | null;
  meanAverage: number | null;
  schoolGpa: number | null;
  genderBreakdown: {
    M: { count: number; meanAverage: number | null; passRate: number | null; divI: number; divII: number; divIII: number; divIV: number; div0: number };
    F: { count: number; meanAverage: number | null; passRate: number | null; divI: number; divII: number; divIII: number; divIV: number; div0: number };
  };
}
