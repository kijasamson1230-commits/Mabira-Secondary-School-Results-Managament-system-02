import type {
  AggregationMode,
  ClassAnalyticsSummary,
  ComponentMarkInput,
  ComputedComponentResult,
  ComputedStudentResult,
  ComputedSubjectResult,
  EducationLevel,
  Gender,
  GradeBand,
  GradingRuleConfig,
  MarkStatus,
  SubjectAnalytics,
  SubjectMarkInput,
  TopStudentRankings,
} from './types.ts';

/**
 * Official NECTA CSEE / FTNA O-Level Default Rules (2016 Regulations & Current Practice)
 * Configurable via IT Admin / Exam Master Grading Profiles without touching source code.
 */
export const DEFAULT_O_LEVEL_RULES: GradingRuleConfig = {
  level: 'O_LEVEL',
  gradeBands: [
    { grade: 'A', minScore: 75, maxScore: 100, nectaPoints: 1, isPass: true, remark: 'Excellent' },
    { grade: 'B', minScore: 65, maxScore: 74.999, nectaPoints: 2, isPass: true, remark: 'Very Good' },
    { grade: 'C', minScore: 45, maxScore: 64.999, nectaPoints: 3, isPass: true, remark: 'Good' },
    { grade: 'D', minScore: 30, maxScore: 44.999, nectaPoints: 4, isPass: true, remark: 'Satisfactory' },
    { grade: 'F', minScore: 0, maxScore: 29.999, nectaPoints: 5, isPass: false, remark: 'Fail' },
  ],
  divisionBands: [
    { division: 'I', minPoints: 7, maxPoints: 17, label: 'Division I' },
    { division: 'II', minPoints: 18, maxPoints: 21, label: 'Division II' },
    { division: 'III', minPoints: 22, maxPoints: 25, label: 'Division III' },
    { division: 'IV', minPoints: 26, maxPoints: 33, label: 'Division IV' },
    { division: '0', minPoints: 34, maxPoints: 35, label: 'Division 0' },
  ],
  minSubjectsForDivision: 7,
  requireMinPassForDivIV: true,
  minCreditsOrPassesRule: 'NECTA_CSEE_1C_OR_2D',
  enforceGeneralStudiesPassCap: false,
  generalStudiesSubjectCode: 'GS',
  treatMissingAsIncomplete: true,
};

/**
 * Official NECTA ACSEE A-Level Default Rules (Principal + Subsidiary System)
 * Configurable via IT Admin / Exam Master Grading Profiles without touching source code.
 */
export const DEFAULT_A_LEVEL_RULES: GradingRuleConfig = {
  level: 'A_LEVEL',
  gradeBands: [
    { grade: 'A', minScore: 80, maxScore: 100, nectaPoints: 1, tcuPoints: 5, isPass: true, isPrincipalPass: true, remark: 'Excellent' },
    { grade: 'B', minScore: 70, maxScore: 79.999, nectaPoints: 2, tcuPoints: 4, isPass: true, isPrincipalPass: true, remark: 'Very Good' },
    { grade: 'C', minScore: 60, maxScore: 69.999, nectaPoints: 3, tcuPoints: 3, isPass: true, isPrincipalPass: true, remark: 'Good' },
    { grade: 'D', minScore: 50, maxScore: 59.999, nectaPoints: 4, tcuPoints: 2, isPass: true, isPrincipalPass: true, remark: 'Average' },
    { grade: 'E', minScore: 40, maxScore: 49.999, nectaPoints: 5, tcuPoints: 1, isPass: true, isPrincipalPass: true, remark: 'Satisfactory' },
    { grade: 'S', minScore: 35, maxScore: 39.999, nectaPoints: 6, tcuPoints: 0.5, isPass: true, isSubsidiaryPass: true, remark: 'Subsidiary Pass' },
    { grade: 'F', minScore: 0, maxScore: 34.999, nectaPoints: 7, tcuPoints: 0, isPass: false, remark: 'Fail' },
  ],
  divisionBands: [
    { division: 'I', minPoints: 3, maxPoints: 9, label: 'Division I' },
    { division: 'II', minPoints: 10, maxPoints: 12, label: 'Division II' },
    { division: 'III', minPoints: 13, maxPoints: 17, label: 'Division III' },
    { division: 'IV', minPoints: 18, maxPoints: 19, label: 'Division IV' },
    { division: '0', minPoints: 20, maxPoints: 21, label: 'Division 0' },
  ],
  minSubjectsForDivision: 3,
  requireMinPassForDivIV: true,
  minCreditsOrPassesRule: 'NECTA_ACSEE_1E_OR_2S',
  enforceGeneralStudiesPassCap: true,
  generalStudiesSubjectCode: 'GS',
  treatMissingAsIncomplete: true,
};

export function validateMarkValue(
  score: unknown,
  status: MarkStatus
): { valid: boolean; normalizedScore: number | null; error?: string } {
  if (status === 'ABSENT' || status === 'INCOMPLETE' || status === 'EXEMPTED') {
    return { valid: true, normalizedScore: null };
  }
  if (status !== 'PRESENT') {
    return { valid: false, normalizedScore: null, error: 'Invalid mark status.' };
  }
  if (score === null || score === undefined || score === '') {
    return { valid: false, normalizedScore: null, error: 'Score is required when status is PRESENT; use INCOMPLETE or ABSENT instead of leaving blank.' };
  }
  const num = typeof score === 'number' ? score : Number(score);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    return { valid: false, normalizedScore: null, error: 'Score must be a valid number between 0 and 100.' };
  }
  return { valid: true, normalizedScore: Math.round(num * 100) / 100 };
}

export function validateComponentMarkValue(
  rawScore: unknown,
  maxMarks: number,
  status: MarkStatus
): { valid: boolean; normalizedScore: number | null; error?: string } {
  if (status === 'ABSENT' || status === 'INCOMPLETE' || status === 'EXEMPTED') {
    return { valid: true, normalizedScore: null };
  }
  if (status !== 'PRESENT') {
    return { valid: false, normalizedScore: null, error: 'Invalid component mark status.' };
  }
  if (!Number.isFinite(maxMarks) || maxMarks <= 0) {
    return { valid: false, normalizedScore: null, error: 'Invalid component maximum marks configuration.' };
  }
  if (rawScore === null || rawScore === undefined || rawScore === '') {
    return {
      valid: false,
      normalizedScore: null,
      error: 'Raw mark is required when status is PRESENT; use INCOMPLETE or ABSENT instead of leaving blank.',
    };
  }
  const num = typeof rawScore === 'number' ? rawScore : Number(rawScore);
  if (!Number.isFinite(num) || num < 0 || num > maxMarks) {
    return {
      valid: false,
      normalizedScore: null,
      error: `Component mark must be a valid number between 0 and ${maxMarks}.`,
    };
  }
  return { valid: true, normalizedScore: Math.round(num * 100) / 100 };
}

export function computeSubjectFinalFromComponents(
  components: ComponentMarkInput[],
  aggregationMode: AggregationMode,
  requiresAllRequiredComponents = true
): {
  finalScore: number | null;
  status: MarkStatus;
  computedComponents: ComputedComponentResult[];
  theoryScore: number | null;
  practicalScore: number | null;
  otherScore: number | null;
  hasPractical: boolean;
  missingComponentCodes: string[];
} {
  const computedComponents: ComputedComponentResult[] = components.map((c) => {
    const percentScore =
      c.status === 'PRESENT' && c.rawScore !== null && Number.isFinite(c.rawScore) && c.maxMarks > 0
        ? Math.round((c.rawScore / c.maxMarks) * 10000) / 100
        : null;
    return {
      componentId: c.componentId,
      paperCode: c.paperCode,
      componentName: c.componentName,
      componentType: c.componentType,
      maxMarks: c.maxMarks,
      weightPercent: c.weightPercent,
      rawScore: c.status === 'PRESENT' ? c.rawScore : null,
      percentScore,
      status: c.status,
    };
  });

  const hasPractical = components.some((c) => c.componentType === 'PRACTICAL');
  const activeComponents = components.filter((c) => c.status !== 'EXEMPTED');

  const calcGroupPercent = (typeFilter: Array<ComponentMarkInput['componentType']>): number | null => {
    const group = computedComponents.filter(
      (c) => typeFilter.includes(c.componentType) && c.status === 'PRESENT' && c.rawScore !== null && c.maxMarks > 0
    );
    if (group.length === 0) return null;
    const rawSum = group.reduce((s, c) => s + (c.rawScore ?? 0), 0);
    const maxSum = group.reduce((s, c) => s + c.maxMarks, 0);
    return maxSum > 0 ? Math.round((rawSum / maxSum) * 10000) / 100 : null;
  };

  const theoryScore = calcGroupPercent(['THEORY']);
  const practicalScore = calcGroupPercent(['PRACTICAL']);
  const otherScore = calcGroupPercent(['OTHER', 'CA']);

  if (components.length > 0 && activeComponents.length === 0) {
    return {
      finalScore: null,
      status: 'EXEMPTED',
      computedComponents,
      theoryScore,
      practicalScore,
      otherScore,
      hasPractical,
      missingComponentCodes: [],
    };
  }

  if (activeComponents.length > 0 && activeComponents.every((c) => c.status === 'ABSENT')) {
    return {
      finalScore: null,
      status: 'ABSENT',
      computedComponents,
      theoryScore,
      practicalScore,
      otherScore,
      hasPractical,
      missingComponentCodes: [],
    };
  }

  // Never treat missing or incomplete practical/theory component as 0
  const missingComponents = activeComponents.filter((c) => {
    const isUnscored =
      c.status === 'INCOMPLETE' ||
      c.status === 'ABSENT' ||
      c.rawScore === null ||
      !Number.isFinite(c.rawScore);
    return requiresAllRequiredComponents ? c.isRequired && isUnscored : isUnscored;
  });

  if (missingComponents.length > 0) {
    return {
      finalScore: null,
      status: 'INCOMPLETE',
      computedComponents,
      theoryScore,
      practicalScore,
      otherScore,
      hasPractical,
      missingComponentCodes: missingComponents.map((c) => c.paperCode),
    };
  }

  const presentComponents = activeComponents.filter(
    (c) => c.status === 'PRESENT' && c.rawScore !== null && Number.isFinite(c.rawScore) && c.maxMarks > 0
  );

  if (presentComponents.length === 0) {
    return {
      finalScore: null,
      status: 'INCOMPLETE',
      computedComponents,
      theoryScore,
      practicalScore,
      otherScore,
      hasPractical,
      missingComponentCodes: activeComponents.map((c) => c.paperCode),
    };
  }

  let finalScore = 0;
  if (aggregationMode === 'SINGLE_PAPER') {
    const c = presentComponents[0];
    finalScore = ((c.rawScore ?? 0) / c.maxMarks) * 100;
  } else if (aggregationMode === 'WEIGHTED_COMPONENTS') {
    const totalWeight = presentComponents.reduce((s, c) => s + (c.weightPercent ?? 0), 0);
    if (totalWeight > 0) {
      const weightedSum = presentComponents.reduce(
        (s, c) => s + ((c.rawScore ?? 0) / c.maxMarks) * (c.weightPercent ?? 0),
        0
      );
      finalScore = (weightedSum / totalWeight) * 100;
    } else {
      const rawSum = presentComponents.reduce((s, c) => s + (c.rawScore ?? 0), 0);
      const maxSum = presentComponents.reduce((s, c) => s + c.maxMarks, 0);
      finalScore = maxSum > 0 ? (rawSum / maxSum) * 100 : 0;
    }
  } else if (aggregationMode === 'BEST_COMPONENTS') {
    const percents = presentComponents
      .map((c) => ((c.rawScore ?? 0) / c.maxMarks) * 100)
      .sort((a, b) => b - a);
    finalScore = percents[0] ?? 0;
  } else {
    // RAW_SUM_TO_100: Official NECTA raw paper sum normalized to 100 (e.g., 100 + 50 = 150 or 100 + 100 + 50 = 250)
    const rawSum = presentComponents.reduce((s, c) => s + (c.rawScore ?? 0), 0);
    const maxSum = presentComponents.reduce((s, c) => s + c.maxMarks, 0);
    finalScore = maxSum > 0 ? (rawSum / maxSum) * 100 : 0;
  }

  const clamped = Math.max(0, Math.min(100, Math.round(finalScore * 100) / 100));
  return {
    finalScore: clamped,
    status: 'PRESENT',
    computedComponents,
    theoryScore,
    practicalScore,
    otherScore,
    hasPractical,
    missingComponentCodes: [],
  };
}

export function resolveGradeBand(score: number, bands: GradeBand[]): GradeBand {
  const rounded = Math.round(score);
  const sorted = [...bands].sort((a, b) => b.minScore - a.minScore);
  for (const band of sorted) {
    if (rounded >= band.minScore && rounded <= Math.ceil(band.maxScore)) {
      return band;
    }
  }
  // Fallback exact match on raw score
  for (const band of sorted) {
    if (score >= band.minScore && score <= band.maxScore) {
      return band;
    }
  }
  return sorted[sorted.length - 1];
}

export function computeSingleSubject(
  input: SubjectMarkInput,
  rules: GradingRuleConfig
): ComputedSubjectResult {
  const componentSummary = input.components && input.components.length > 0
    ? computeSubjectFinalFromComponents(input.components, 'RAW_SUM_TO_100')
    : null;

  const extraMeta = componentSummary
    ? {
        components: componentSummary.computedComponents,
        theoryScore: componentSummary.theoryScore,
        practicalScore: componentSummary.practicalScore,
        otherScore: componentSummary.otherScore,
        hasPractical: componentSummary.hasPractical,
        aggregationLabel: input.aggregationLabel,
      }
    : input.aggregationLabel
      ? { aggregationLabel: input.aggregationLabel }
      : {};

  if (input.isExempted || input.status === 'EXEMPTED') {
    return {
      subjectId: input.subjectId,
      subjectCode: input.subjectCode,
      subjectName: input.subjectName,
      isPrincipal: input.isPrincipal,
      isSubsidiary: input.isSubsidiary,
      score: null,
      status: 'EXEMPTED',
      grade: 'EX',
      nectaPoints: null,
      tcuPoints: null,
      remark: 'Exempted',
      ...extraMeta,
    };
  }
  if (input.status === 'ABSENT') {
    return {
      subjectId: input.subjectId,
      subjectCode: input.subjectCode,
      subjectName: input.subjectName,
      isPrincipal: input.isPrincipal,
      isSubsidiary: input.isSubsidiary,
      score: null,
      status: 'ABSENT',
      grade: 'X',
      nectaPoints: null,
      tcuPoints: null,
      remark: 'Absent',
      ...extraMeta,
    };
  }
  if (input.status === 'INCOMPLETE' || input.score === null || !Number.isFinite(input.score)) {
    const missingHint =
      componentSummary && componentSummary.missingComponentCodes.length > 0
        ? `Incomplete (${componentSummary.missingComponentCodes.join(', ')})`
        : 'Incomplete / Missing Mark';
    return {
      subjectId: input.subjectId,
      subjectCode: input.subjectCode,
      subjectName: input.subjectName,
      isPrincipal: input.isPrincipal,
      isSubsidiary: input.isSubsidiary,
      score: null,
      status: 'INCOMPLETE',
      grade: 'I',
      nectaPoints: null,
      tcuPoints: null,
      remark: missingHint,
      ...extraMeta,
    };
  }

  const band = resolveGradeBand(input.score, rules.gradeBands);
  return {
    subjectId: input.subjectId,
    subjectCode: input.subjectCode,
    subjectName: input.subjectName,
    isPrincipal: input.isPrincipal,
    isSubsidiary: input.isSubsidiary,
    score: input.score,
    status: 'PRESENT',
    grade: band.grade,
    nectaPoints: band.nectaPoints,
    tcuPoints: band.tcuPoints ?? null,
    remark: band.remark,
    ...extraMeta,
  };
}

export interface StudentEvaluationInput {
  studentId: number;
  admissionNumber: string;
  fullName: string;
  gender: Gender;
  classId: number;
  className: string;
  stream: string;
  combinationCode?: string | null;
  level: EducationLevel;
  marks: SubjectMarkInput[];
}

export function evaluateStudentResult(
  student: StudentEvaluationInput,
  rules: GradingRuleConfig
): Omit<ComputedStudentResult, 'positionInClass' | 'totalInClass' | 'positionInStream' | 'totalInStream'> {
  const computedSubjects = student.marks.map((m) => computeSingleSubject(m, rules));
  const activeSubjects = computedSubjects.filter((s) => s.status !== 'EXEMPTED');
  const satSubjects = activeSubjects.filter((s) => s.status === 'PRESENT' && s.score !== null && s.nectaPoints !== null);
  const absentCount = activeSubjects.filter((s) => s.status === 'ABSENT').length;
  const incompleteCount = activeSubjects.filter((s) => s.status === 'INCOMPLETE').length;
  const exemptedCount = computedSubjects.filter((s) => s.status === 'EXEMPTED').length;

  if (rules.level === 'O_LEVEL') {
    const totalMarks = satSubjects.length > 0
      ? Math.round(satSubjects.reduce((sum, s) => sum + (s.score ?? 0), 0) * 100) / 100
      : null;
    const averageMark = satSubjects.length > 0 && totalMarks !== null
      ? Math.round((totalMarks / satSubjects.length) * 100) / 100
      : null;
    const nectaGpa = satSubjects.length > 0
      ? Math.round((satSubjects.reduce((sum, s) => sum + (s.nectaPoints ?? 0), 0) / satSubjects.length) * 100) / 100
      : null;

    // Missing marks are never treated as 0
    if (activeSubjects.length > 0 && absentCount === activeSubjects.length) {
      return {
        studentId: student.studentId,
        admissionNumber: student.admissionNumber,
        fullName: student.fullName,
        gender: student.gender,
        classId: student.classId,
        className: student.className,
        stream: student.stream,
        combinationCode: student.combinationCode,
        level: student.level,
        subjects: computedSubjects,
        satCount: 0,
        registeredCount: activeSubjects.length,
        absentCount,
        incompleteCount,
        exemptedCount,
        totalMarks: null,
        averageMark: null,
        nectaPoints: null,
        tcuPoints: null,
        nectaGpa: null,
        division: 'ABS',
        gsCapApplied: false,
        divisionNote: 'Candidate was absent for all registered subjects.',
      };
    }

    if (
      (rules.treatMissingAsIncomplete && incompleteCount > 0) ||
      satSubjects.length < rules.minSubjectsForDivision
    ) {
      return {
        studentId: student.studentId,
        admissionNumber: student.admissionNumber,
        fullName: student.fullName,
        gender: student.gender,
        classId: student.classId,
        className: student.className,
        stream: student.stream,
        combinationCode: student.combinationCode,
        level: student.level,
        subjects: computedSubjects,
        satCount: satSubjects.length,
        registeredCount: activeSubjects.length,
        absentCount,
        incompleteCount,
        exemptedCount,
        totalMarks,
        averageMark,
        nectaPoints: null,
        tcuPoints: null,
        nectaGpa,
        division: 'INC',
        gsCapApplied: false,
        divisionNote:
          incompleteCount > 0
            ? `Missing or incomplete marks in ${incompleteCount} subject(s).`
            : `Sat ${satSubjects.length} of ${rules.minSubjectsForDivision} minimum required subjects for Division.`,
      };
    }

    // Best N subjects (lowest points = best)
    const bestSubjects = [...satSubjects]
      .sort((a, b) => (a.nectaPoints ?? 99) - (b.nectaPoints ?? 99))
      .slice(0, rules.minSubjectsForDivision);
    const nectaPoints = bestSubjects.reduce((sum, s) => sum + (s.nectaPoints ?? 0), 0);

    const creditOrBetter = satSubjects.filter((s) => ['A', 'B', 'C'].includes(s.grade)).length;
    const dOrBetter = satSubjects.filter((s) => ['A', 'B', 'C', 'D'].includes(s.grade)).length;
    const meetsPassCondition =
      rules.minCreditsOrPassesRule !== 'NECTA_CSEE_1C_OR_2D' ||
      creditOrBetter >= 1 ||
      dOrBetter >= 2;

    let division: 'I' | 'II' | 'III' | 'IV' | '0' = '0';
    let divisionNote = 'Below minimum division pass threshold.';

    if (meetsPassCondition) {
      const matchedBand = rules.divisionBands.find(
        (b) => nectaPoints >= b.minPoints && nectaPoints <= b.maxPoints
      );
      division = matchedBand ? matchedBand.division : '0';
      divisionNote =
        division === '0'
          ? 'Aggregate points exceed Division IV upper limit.'
          : `Awarded Division ${division} from best ${rules.minSubjectsForDivision} subjects (${nectaPoints} pts).`;
    } else {
      division = '0';
      divisionNote = 'Did not satisfy minimum pass condition (at least 1 Grade C or 2 Grade D passes).';
    }

    return {
      studentId: student.studentId,
      admissionNumber: student.admissionNumber,
      fullName: student.fullName,
      gender: student.gender,
      classId: student.classId,
      className: student.className,
      stream: student.stream,
      combinationCode: student.combinationCode,
      level: student.level,
      subjects: computedSubjects,
      satCount: satSubjects.length,
      registeredCount: activeSubjects.length,
      absentCount,
      incompleteCount,
      exemptedCount,
      totalMarks,
      averageMark,
      nectaPoints,
      tcuPoints: null,
      nectaGpa,
      division,
      gsCapApplied: false,
      divisionNote,
    };
  }

  // A-LEVEL EVALUATION
  const principalInputs = student.marks.filter((m) => m.isPrincipal && !m.isExempted);
  const principalComputed = computedSubjects.filter((s) => s.isPrincipal && s.status !== 'EXEMPTED');
  const principalSat = principalComputed.filter((s) => s.status === 'PRESENT' && s.nectaPoints !== null);
  const principalAbsent = principalComputed.filter((s) => s.status === 'ABSENT').length;
  const principalIncomplete = principalComputed.filter((s) => s.status === 'INCOMPLETE').length;

  const totalMarks = satSubjects.length > 0
    ? Math.round(satSubjects.reduce((sum, s) => sum + (s.score ?? 0), 0) * 100) / 100
    : null;
  const averageMark = satSubjects.length > 0 && totalMarks !== null
    ? Math.round((totalMarks / satSubjects.length) * 100) / 100
    : null;

  const principalGpa = principalSat.length > 0
    ? Math.round((principalSat.reduce((sum, s) => sum + (s.nectaPoints ?? 0), 0) / principalSat.length) * 100) / 100
    : null;

  if (principalInputs.length > 0 && principalAbsent === principalInputs.length) {
    return {
      studentId: student.studentId,
      admissionNumber: student.admissionNumber,
      fullName: student.fullName,
      gender: student.gender,
      classId: student.classId,
      className: student.className,
      stream: student.stream,
      combinationCode: student.combinationCode,
      level: student.level,
      subjects: computedSubjects,
      satCount: satSubjects.length,
      registeredCount: activeSubjects.length,
      absentCount,
      incompleteCount,
      exemptedCount,
      totalMarks,
      averageMark,
      nectaPoints: null,
      tcuPoints: null,
      nectaGpa: principalGpa,
      division: 'ABS',
      gsCapApplied: false,
      divisionNote: 'Candidate absent across principal subjects.',
    };
  }

  if (
    (rules.treatMissingAsIncomplete && (incompleteCount > 0 || principalIncomplete > 0)) ||
    principalSat.length < rules.minSubjectsForDivision
  ) {
    return {
      studentId: student.studentId,
      admissionNumber: student.admissionNumber,
      fullName: student.fullName,
      gender: student.gender,
      classId: student.classId,
      className: student.className,
      stream: student.stream,
      combinationCode: student.combinationCode,
      level: student.level,
      subjects: computedSubjects,
      satCount: satSubjects.length,
      registeredCount: activeSubjects.length,
      absentCount,
      incompleteCount,
      exemptedCount,
      totalMarks,
      averageMark,
      nectaPoints: null,
      tcuPoints: null,
      nectaGpa: principalGpa,
      division: 'INC',
      gsCapApplied: false,
      divisionNote: `Incomplete principal or subsidiary marks (${incompleteCount} incomplete).`,
    };
  }

  const bestPrincipals = [...principalSat]
    .sort((a, b) => (a.nectaPoints ?? 99) - (b.nectaPoints ?? 99))
    .slice(0, rules.minSubjectsForDivision);
  const nectaPoints = bestPrincipals.reduce((sum, s) => sum + (s.nectaPoints ?? 0), 0);
  const tcuPoints = bestPrincipals.reduce((sum, s) => sum + (s.tcuPoints ?? 0), 0);

  const principalPassCount = bestPrincipals.filter((s) => ['A', 'B', 'C', 'D', 'E'].includes(s.grade)).length;
  const subsidiaryPassCount = bestPrincipals.filter((s) => s.grade === 'S').length;

  const meetsACSEEPassCondition =
    rules.minCreditsOrPassesRule !== 'NECTA_ACSEE_1E_OR_2S' ||
    principalPassCount >= 1 ||
    subsidiaryPassCount >= 2;

  let division: 'I' | 'II' | 'III' | 'IV' | '0' = '0';
  let gsCapApplied = false;
  let divisionNote = '';

  if (meetsACSEEPassCondition) {
    const matchedBand = rules.divisionBands.find(
      (b) => nectaPoints >= b.minPoints && nectaPoints <= b.maxPoints
    );
    division = matchedBand ? matchedBand.division : '0';
    divisionNote =
      division === '0'
        ? 'Principal points below Division IV threshold.'
        : `Awarded Division ${division} from ${rules.minSubjectsForDivision} principal subjects (${nectaPoints} NECTA pts / ${tcuPoints} TCU pts).`;
  } else {
    division = '0';
    divisionNote = 'Requires at least 1 Principal Pass (E or above) or 2 Subsidiary Passes (S).';
  }

  // General Studies pass check
  if (rules.enforceGeneralStudiesPassCap && (division === 'I' || division === 'II')) {
    const gsSubject = computedSubjects.find(
      (s) =>
        s.subjectCode.toUpperCase() === rules.generalStudiesSubjectCode.toUpperCase() ||
        s.subjectName.toLowerCase().includes('general studies')
    );
    if (gsSubject && gsSubject.status !== 'EXEMPTED') {
      if (gsSubject.status !== 'PRESENT' || gsSubject.grade === 'F') {
        division = 'III';
        gsCapApplied = true;
        divisionNote += ' Capped at Division III because General Studies was not passed.';
      }
    }
  }

  return {
    studentId: student.studentId,
    admissionNumber: student.admissionNumber,
    fullName: student.fullName,
    gender: student.gender,
    classId: student.classId,
    className: student.className,
    stream: student.stream,
    combinationCode: student.combinationCode,
    level: student.level,
    subjects: computedSubjects,
    satCount: satSubjects.length,
    registeredCount: activeSubjects.length,
    absentCount,
    incompleteCount,
    exemptedCount,
    totalMarks,
    averageMark,
    nectaPoints,
    tcuPoints,
    nectaGpa: principalGpa,
    division,
    gsCapApplied,
    divisionNote,
  };
}

const DIVISION_RANK_WEIGHT: Record<ComputedStudentResult['division'], number> = {
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  '0': 5,
  INC: 6,
  ABS: 7,
};

/**
 * Computes class/stream rankings and per-subject rankings using standard competition ranking (1, 2, 2, 4).
 */
export function evaluateCohortResults(
  students: StudentEvaluationInput[],
  rules: GradingRuleConfig
): {
  results: ComputedStudentResult[];
  subjectAnalytics: SubjectAnalytics[];
  summary: ClassAnalyticsSummary;
} {
  const evaluated = students.map((s) => evaluateStudentResult(s, rules));

  // 1. Per-subject positions (grouped by whole Form / className without stream separation)
  const formClassNames = Array.from(new Set(evaluated.map((e) => e.className)));
  for (const cname of formClassNames) {
    const classStudents = evaluated.filter((e) => e.className === cname);
    const subjectIds = Array.from(
      new Set(classStudents.flatMap((cs) => cs.subjects.map((sub) => sub.subjectId)))
    );

    for (const subId of subjectIds) {
      const satEntries = classStudents
        .map((cs) => ({
          student: cs,
          sub: cs.subjects.find((x) => x.subjectId === subId),
        }))
        .filter((x): x is { student: typeof evaluated[number]; sub: ComputedSubjectResult } =>
          Boolean(x.sub && x.sub.status === 'PRESENT' && x.sub.score !== null)
        )
        .sort((a, b) => (b.sub.score ?? 0) - (a.sub.score ?? 0));

      let currentRank = 0;
      let prevScore: number | null = null;
      satEntries.forEach((entry, idx) => {
        if (prevScore === null || entry.sub.score !== prevScore) {
          currentRank = idx + 1;
          prevScore = entry.sub.score;
        }
        entry.sub.subjectPosition = currentRank;
        entry.sub.subjectTotalSat = satEntries.length;
      });
    }
  }

  // 2. Overall student positions (per classId and per form-level/stream)
  const compareStudents = (a: typeof evaluated[number], b: typeof evaluated[number]) => {
    const dw = DIVISION_RANK_WEIGHT[a.division] - DIVISION_RANK_WEIGHT[b.division];
    if (dw !== 0) return dw;
    const ptsA = a.nectaPoints ?? 999;
    const ptsB = b.nectaPoints ?? 999;
    if (ptsA !== ptsB) return ptsA - ptsB;
    const avgA = a.averageMark ?? -1;
    const avgB = b.averageMark ?? -1;
    return avgB - avgA;
  };

  const resultsWithRanks: ComputedStudentResult[] = evaluated.map((e) => ({
    ...e,
    positionInClass: null,
    totalInClass: 0,
    positionInStream: null,
    totalInStream: 0,
  }));

  // Rank within each class+stream (classId)
  const classIds = Array.from(new Set(resultsWithRanks.map((r) => r.classId)));
  for (const cid of classIds) {
    const group = resultsWithRanks.filter((r) => r.classId === cid);
    const rankable = group
      .filter((r) => r.division !== 'INC' && r.division !== 'ABS')
      .sort(compareStudents);

    let rank = 0;
    let prevKey = '';
    rankable.forEach((r, idx) => {
      const key = `${r.division}|${r.nectaPoints ?? 999}|${r.averageMark ?? -1}`;
      if (key !== prevKey) {
        rank = idx + 1;
        prevKey = key;
      }
      r.positionInStream = rank;
    });
    group.forEach((r) => {
      r.totalInStream = rankable.length;
    });
  }

  // Rank across the same className (e.g., all Form IV streams combined)
  const classNames = Array.from(new Set(resultsWithRanks.map((r) => r.className)));
  for (const cname of classNames) {
    const group = resultsWithRanks.filter((r) => r.className === cname);
    const rankable = group
      .filter((r) => r.division !== 'INC' && r.division !== 'ABS')
      .sort(compareStudents);

    let rank = 0;
    let prevKey = '';
    rankable.forEach((r, idx) => {
      const key = `${r.division}|${r.nectaPoints ?? 999}|${r.averageMark ?? -1}`;
      if (key !== prevKey) {
        rank = idx + 1;
        prevKey = key;
      }
      r.positionInClass = rank;
    });
    group.forEach((r) => {
      r.totalInClass = rankable.length;
    });
  }

  // 3. Subject Analytics
  const allSubjectIds = Array.from(
    new Set(resultsWithRanks.flatMap((r) => r.subjects.map((s) => s.subjectId)))
  );
  const subjectAnalytics: SubjectAnalytics[] = allSubjectIds.map((subId) => {
    const entries = resultsWithRanks
      .map((r) => r.subjects.find((s) => s.subjectId === subId))
      .filter((s): s is ComputedSubjectResult => Boolean(s && s.status !== 'EXEMPTED'));

    const sample = entries[0];
    const sat = entries.filter((e) => e.status === 'PRESENT' && e.score !== null);
    const absent = entries.filter((e) => e.status === 'ABSENT').length;
    const incomplete = entries.filter((e) => e.status === 'INCOMPLETE').length;

    const gradeCounts: Record<string, number> = {};
    for (const band of rules.gradeBands) {
      gradeCounts[band.grade] = 0;
    }

    let passCount = 0;
    let failCount = 0;
    for (const e of sat) {
      gradeCounts[e.grade] = (gradeCounts[e.grade] ?? 0) + 1;
      const band = rules.gradeBands.find((b) => b.grade === e.grade);
      if (band?.isPass) passCount++;
      else failCount++;
    }

    const meanScore =
      sat.length > 0
        ? Math.round((sat.reduce((sum, e) => sum + (e.score ?? 0), 0) / sat.length) * 100) / 100
        : null;
    const subjectGpa =
      sat.length > 0
        ? Math.round((sat.reduce((sum, e) => sum + (e.nectaPoints ?? 0), 0) / sat.length) * 100) / 100
        : null;
    const passRate = sat.length > 0 ? Math.round((passCount / sat.length) * 1000) / 10 : null;

    return {
      subjectId: subId,
      subjectCode: sample?.subjectCode ?? '',
      subjectName: sample?.subjectName ?? '',
      registered: entries.length,
      sat: sat.length,
      absent,
      incomplete,
      meanScore,
      passCount,
      failCount,
      passRate,
      subjectGpa,
      gradeCounts,
      rank: null,
    };
  });

  // Rank subjects by GPA ascending (lower NECTA GPA is better), tie-break by meanScore descending
  const rankableSubs = subjectAnalytics
    .filter((s) => s.subjectGpa !== null)
    .sort((a, b) => {
      if ((a.subjectGpa ?? 99) !== (b.subjectGpa ?? 99)) {
        return (a.subjectGpa ?? 99) - (b.subjectGpa ?? 99);
      }
      return (b.meanScore ?? 0) - (a.meanScore ?? 0);
    });
  rankableSubs.forEach((s, idx) => {
    s.rank = idx + 1;
  });

  // 4. Cohort Summary & Gender Breakdown
  const divisionCounts: ClassAnalyticsSummary['divisionCounts'] = {
    I: 0,
    II: 0,
    III: 0,
    IV: 0,
    '0': 0,
    INC: 0,
    ABS: 0,
  };
  for (const r of resultsWithRanks) {
    divisionCounts[r.division]++;
  }

  const gradedStudents = resultsWithRanks.filter((r) => r.division !== 'INC' && r.division !== 'ABS');
  const passedStudents = gradedStudents.filter((r) => ['I', 'II', 'III', 'IV'].includes(r.division));
  const withAverages = resultsWithRanks.filter((r) => r.averageMark !== null);
  const withGpa = resultsWithRanks.filter((r) => r.nectaGpa !== null);

  const buildGenderSummary = (g: Gender) => {
    const sub = resultsWithRanks.filter((r) => r.gender === g);
    const subGraded = sub.filter((r) => r.division !== 'INC' && r.division !== 'ABS');
    const subPassed = subGraded.filter((r) => ['I', 'II', 'III', 'IV'].includes(r.division));
    const subAvgs = sub.filter((r) => r.averageMark !== null);
    return {
      count: sub.length,
      meanAverage:
        subAvgs.length > 0
          ? Math.round((subAvgs.reduce((s, r) => s + (r.averageMark ?? 0), 0) / subAvgs.length) * 100) / 100
          : null,
      passRate: subGraded.length > 0 ? Math.round((subPassed.length / subGraded.length) * 1000) / 10 : null,
      divI: sub.filter((r) => r.division === 'I').length,
      divII: sub.filter((r) => r.division === 'II').length,
      divIII: sub.filter((r) => r.division === 'III').length,
      divIV: sub.filter((r) => r.division === 'IV').length,
      div0: sub.filter((r) => r.division === '0').length,
    };
  };

  const summary: ClassAnalyticsSummary = {
    totalRegistered: resultsWithRanks.length,
    totalSat: gradedStudents.length,
    totalIncomplete: divisionCounts.INC,
    totalAbsent: divisionCounts.ABS,
    divisionCounts,
    passRate: gradedStudents.length > 0 ? Math.round((passedStudents.length / gradedStudents.length) * 1000) / 10 : null,
    meanAverage:
      withAverages.length > 0
        ? Math.round((withAverages.reduce((s, r) => s + (r.averageMark ?? 0), 0) / withAverages.length) * 100) / 100
        : null,
    schoolGpa:
      withGpa.length > 0
        ? Math.round((withGpa.reduce((s, r) => s + (r.nectaGpa ?? 0), 0) / withGpa.length) * 100) / 100
        : null,
    genderBreakdown: {
      M: buildGenderSummary('M'),
      F: buildGenderSummary('F'),
    },
  };

  resultsWithRanks.sort((a, b) => compareStudents(a, b));

  return {
    results: resultsWithRanks,
    subjectAnalytics,
    summary,
  };
}

/**
 * Extracts Top 10 Students Overall, Top 10 Boys, and Top 10 Girls from evaluated cohort results.
 * Incomplete and wholly absent candidates are excluded from merit ranking.
 */
export function computeTop10Rankings(results: ComputedStudentResult[]): TopStudentRankings {
  const rankable = results.filter((r) => r.division !== 'INC' && r.division !== 'ABS');
  return {
    overallTop10: rankable.slice(0, 10),
    boysTop10: rankable.filter((r) => r.gender === 'M').slice(0, 10),
    girlsTop10: rankable.filter((r) => r.gender === 'F').slice(0, 10),
  };
}
