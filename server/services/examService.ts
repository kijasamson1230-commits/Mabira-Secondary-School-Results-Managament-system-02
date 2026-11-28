import type Database from 'better-sqlite3';
import {
  computeSubjectFinalFromComponents,
  computeTop10Rankings,
  DEFAULT_A_LEVEL_RULES,
  DEFAULT_O_LEVEL_RULES,
  evaluateCohortResults,
  type StudentEvaluationInput,
} from '../../src/shared/nectaEngine.ts';
import type {
  AggregationMode,
  AssessmentComponentDef,
  AssessmentComponentType,
  ComponentMarkInput,
  EducationLevel,
  FormatAuthority,
  Gender,
  GradingRuleConfig,
  MarkStatus,
  SubjectAssessmentFormat,
  SubjectMarkInput,
} from '../../src/shared/types.ts';

export interface ExamRow {
  id: number;
  name: string;
  exam_type: string;
  is_official_necta: number;
  level: EducationLevel;
  academic_year_id: number;
  academic_year_name: string;
  grading_profile_id: number;
  rules_json: string;
  start_date: string;
  end_date: string;
  marks_entry_open: number;
  status: string;
  headmaster_comment: string | null;
  approved_by: number | null;
  approved_at: string | null;
  published_at: string | null;
}

export function getExamWithRules(
  db: Database.Database,
  examinationId: number
): {
  exam: ExamRow;
  rules: GradingRuleConfig;
} | null {
  const exam = db
    .prepare(`
      SELECT e.*, ay.name AS academic_year_name, gp.rules_json
      FROM examinations e
      JOIN academic_years ay ON ay.id = e.academic_year_id
      JOIN grading_profiles gp ON gp.id = e.grading_profile_id
      WHERE e.id = ?
    `)
    .get(examinationId) as ExamRow | undefined;

  if (!exam) return null;

  let rules: GradingRuleConfig;
  try {
    rules = JSON.parse(exam.rules_json) as GradingRuleConfig;
  } catch {
    rules = exam.level === 'A_LEVEL' ? DEFAULT_A_LEVEL_RULES : DEFAULT_O_LEVEL_RULES;
  }

  return { exam, rules };
}

export function listAssessmentFormatsWithComponents(
  db: Database.Database,
  filters?: { level?: EducationLevel; subjectId?: number }
): SubjectAssessmentFormat[] {
  const where: string[] = ['saf.is_active = 1'];
  const params: Array<string | number> = [];
  if (filters?.level) {
    where.push('saf.level = ?');
    params.push(filters.level);
  }
  if (filters?.subjectId) {
    where.push('saf.subject_id = ?');
    params.push(filters.subjectId);
  }

  const formats = db
    .prepare(`
      SELECT saf.*, sub.code AS subject_code, sub.name AS subject_name
      FROM subject_assessment_formats saf
      JOIN subjects sub ON sub.id = saf.subject_id
      WHERE ${where.join(' AND ')}
      ORDER BY sub.name ASC, saf.is_default DESC, saf.id ASC
    `)
    .all(...params) as Array<{
    id: number;
    subject_id: number;
    subject_code: string;
    subject_name: string;
    level: EducationLevel;
    exam_category: string;
    format_name: string;
    source_authority: FormatAuthority;
    official_doc_ref: string;
    official_doc_url: string;
    aggregation_mode: AggregationMode;
    total_raw_marks: number;
    requires_all_required_components: number;
    notes: string;
    is_default: number;
    is_active: number;
  }>;

  const compRows = db
    .prepare(`
      SELECT *
      FROM subject_assessment_components
      ORDER BY sort_order ASC, id ASC
    `)
    .all() as Array<{
    id: number;
    format_id: number;
    paper_code: string;
    component_name: string;
    component_type: AssessmentComponentType;
    max_marks: number;
    weight_percent: number | null;
    duration_minutes: number | null;
    is_required: number;
    rubric_summary: string;
    sort_order: number;
  }>;

  const compByFormat = new Map<number, AssessmentComponentDef[]>();
  for (const c of compRows) {
    const list = compByFormat.get(c.format_id) ?? [];
    list.push({
      id: c.id,
      formatId: c.format_id,
      paperCode: c.paper_code,
      componentName: c.component_name,
      componentType: c.component_type,
      maxMarks: c.max_marks,
      weightPercent: c.weight_percent,
      durationMinutes: c.duration_minutes,
      isRequired: Boolean(c.is_required),
      rubricSummary: c.rubric_summary,
      sortOrder: c.sort_order,
    });
    compByFormat.set(c.format_id, list);
  }

  return formats.map((f) => ({
    id: f.id,
    subjectId: f.subject_id,
    subjectCode: f.subject_code,
    subjectName: f.subject_name,
    level: f.level,
    examCategory: f.exam_category,
    formatName: f.format_name,
    sourceAuthority: f.source_authority,
    officialDocRef: f.official_doc_ref,
    officialDocUrl: f.official_doc_url,
    aggregationMode: f.aggregation_mode,
    totalRawMarks: f.total_raw_marks,
    requiresAllRequiredComponents: Boolean(f.requires_all_required_components),
    notes: f.notes,
    isDefault: Boolean(f.is_default),
    isActive: Boolean(f.is_active),
    components: compByFormat.get(f.id) ?? [],
  }));
}

export function resolveExamSubjectFormat(
  db: Database.Database,
  exam: Pick<ExamRow, 'id' | 'exam_type' | 'level'>,
  subjectId: number
): SubjectAssessmentFormat | null {
  const override = db
    .prepare(`
      SELECT assessment_format_id, aggregation_mode_override, weights_override_json
      FROM examination_subject_formats
      WHERE examination_id = ? AND subject_id = ?
    `)
    .get(exam.id, subjectId) as
    | {
        assessment_format_id: number;
        aggregation_mode_override: AggregationMode | null;
        weights_override_json: string | null;
      }
    | undefined;

  const candidates = listAssessmentFormatsWithComponents(db, {
    level: exam.level,
    subjectId,
  });

  if (candidates.length === 0) return null;

  let chosen: SubjectAssessmentFormat | undefined;
  if (override) {
    chosen = candidates.find((c) => c.id === override.assessment_format_id);
  }
  if (!chosen) {
    const preferredCat =
      exam.exam_type === 'NECTA_FTNA'
        ? 'FTNA'
        : exam.level === 'A_LEVEL'
          ? 'ACSEE'
          : 'CSEE';
    chosen =
      candidates.find((c) => c.examCategory === preferredCat && c.isDefault) ||
      candidates.find((c) => c.examCategory === preferredCat) ||
      candidates.find((c) => c.isDefault) ||
      candidates[0];
  }

  if (override && chosen) {
    let weightsMap: Record<string, number> = {};
    if (override.weights_override_json) {
      try {
        weightsMap = JSON.parse(override.weights_override_json) as Record<string, number>;
      } catch {
        weightsMap = {};
      }
    }
    return {
      ...chosen,
      aggregationMode: override.aggregation_mode_override ?? chosen.aggregationMode,
      components: chosen.components.map((comp) => ({
        ...comp,
        weightPercent:
          weightsMap[String(comp.id)] !== undefined
            ? Number(weightsMap[String(comp.id)])
            : comp.weightPercent,
      })),
    };
  }

  return chosen;
}

export function recomputeAndPersistSubjectFinalMark(
  db: Database.Database,
  params: {
    examinationId: number;
    studentId: number;
    subjectId: number;
    format: SubjectAssessmentFormat | null;
    actorUserId: number;
    reason: string;
  }
): { finalScore: number | null; finalStatus: MarkStatus } {
  const { examinationId, studentId, subjectId, format, actorUserId, reason } = params;

  const enrollment = db
    .prepare(
      'SELECT is_exempted FROM student_subjects WHERE student_id = ? AND subject_id = ? AND academic_year_id = (SELECT academic_year_id FROM examinations WHERE id = ?)'
    )
    .get(studentId, subjectId, examinationId) as { is_exempted: number } | undefined;

  if (enrollment?.is_exempted) {
    db.prepare(`
      INSERT INTO marks (examination_id, student_id, subject_id, score, status, entered_by, entered_at)
      VALUES (?, ?, ?, NULL, 'EXEMPTED', ?, datetime('now'))
      ON CONFLICT(examination_id, student_id, subject_id) DO UPDATE SET
        score = NULL, status = 'EXEMPTED', modified_by = ?, modified_at = datetime('now')
    `).run(examinationId, studentId, subjectId, actorUserId, actorUserId);
    return { finalScore: null, finalStatus: 'EXEMPTED' };
  }

  const compRows = db
    .prepare(`
      SELECT component_id, raw_score, status
      FROM mark_components
      WHERE examination_id = ? AND student_id = ? AND subject_id = ?
    `)
    .all(examinationId, studentId, subjectId) as Array<{
    component_id: number;
    raw_score: number | null;
    status: MarkStatus;
  }>;
  const compMap = new Map(compRows.map((r) => [r.component_id, r]));

  if (!format || format.components.length === 0) {
    return { finalScore: null, finalStatus: 'INCOMPLETE' };
  }

  const inputs: ComponentMarkInput[] = format.components.map((def) => {
    const saved = compMap.get(def.id);
    return {
      componentId: def.id,
      paperCode: def.paperCode,
      componentName: def.componentName,
      componentType: def.componentType,
      maxMarks: def.maxMarks,
      weightPercent: def.weightPercent,
      isRequired: def.isRequired,
      rawScore: saved ? saved.raw_score : null,
      status: saved ? saved.status : 'INCOMPLETE',
    };
  });

  const computed = computeSubjectFinalFromComponents(
    inputs,
    format.aggregationMode,
    format.requiresAllRequiredComponents
  );

  const prev = db
    .prepare('SELECT id, score, status FROM marks WHERE examination_id = ? AND student_id = ? AND subject_id = ?')
    .get(examinationId, studentId, subjectId) as
    | { id: number; score: number | null; status: string }
    | undefined;

  if (!prev) {
    const ins = db
      .prepare(`
        INSERT INTO marks (examination_id, student_id, subject_id, score, status, entered_by, entered_at)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
      `)
      .run(examinationId, studentId, subjectId, computed.finalScore, computed.status, actorUserId);
    db.prepare(`
      INSERT INTO marks_audit_history (
        mark_id, examination_id, student_id, subject_id,
        previous_score, new_score, previous_status, new_status, changed_by, reason,
        component_id, paper_code, component_name
      ) VALUES (?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, NULL, 'FINAL', 'Consolidated Final Subject Mark')
    `).run(
      Number(ins.lastInsertRowid),
      examinationId,
      studentId,
      subjectId,
      computed.finalScore,
      computed.status,
      actorUserId,
      reason
    );
  } else if (prev.score !== computed.finalScore || prev.status !== computed.status) {
    db.prepare(`
      UPDATE marks
      SET score = ?, status = ?, modified_by = ?, modified_at = datetime('now')
      WHERE id = ?
    `).run(computed.finalScore, computed.status, actorUserId, prev.id);
    db.prepare(`
      INSERT INTO marks_audit_history (
        mark_id, examination_id, student_id, subject_id,
        previous_score, new_score, previous_status, new_status, changed_by, reason,
        component_id, paper_code, component_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'FINAL', 'Consolidated Final Subject Mark')
    `).run(
      prev.id,
      examinationId,
      studentId,
      subjectId,
      prev.score,
      computed.finalScore,
      prev.status,
      computed.status,
      actorUserId,
      reason
    );
  }

  return { finalScore: computed.finalScore, finalStatus: computed.status };
}

export function buildExamEvaluation(
  db: Database.Database,
  examinationId: number,
  filters?: {
    classId?: number;
    formLevel?: number;
    gender?: Gender;
  }
) {
  const data = getExamWithRules(db, examinationId);
  if (!data) return null;
  const { exam, rules } = data;

  // Fetch students in this level and academic year
  const whereClauses = ['s.academic_year_id = ?', 'c.level = ?', "s.status = 'ACTIVE'"];
  const params: Array<string | number> = [exam.academic_year_id, exam.level];

  if (filters?.classId) {
    whereClauses.push('s.class_id = ?');
    params.push(filters.classId);
  }
  if (filters?.formLevel) {
    whereClauses.push('c.form_level = ?');
    params.push(filters.formLevel);
  }
  if (filters?.gender) {
    whereClauses.push('s.gender = ?');
    params.push(filters.gender);
  }

  const students = db
    .prepare(`
      SELECT
        s.id,
        s.admission_number,
        s.full_name,
        s.gender,
        s.class_id,
        c.name AS class_name,
        c.stream,
        c.form_level,
        s.combination_id,
        comb.code AS combination_code,
        comb.principal_subject_ids_json,
        comb.subsidiary_subject_ids_json
      FROM students s
      JOIN classes c ON c.id = s.class_id
      LEFT JOIN combinations comb ON comb.id = s.combination_id
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY c.form_level ASC, c.stream ASC, s.full_name ASC
    `)
    .all(...params) as Array<{
    id: number;
    admission_number: string;
    full_name: string;
    gender: Gender;
    class_id: number;
    class_name: string;
    stream: string;
    form_level: number;
    combination_id: number | null;
    combination_code: string | null;
    principal_subject_ids_json: string | null;
    subsidiary_subject_ids_json: string | null;
  }>;

  // Subjects registered for this exam
  const examSubjects = db
    .prepare(`
      SELECT sub.id, sub.code, sub.name, sub.category, sub.is_compulsory
      FROM examination_subjects es
      JOIN subjects sub ON sub.id = es.subject_id
      WHERE es.examination_id = ?
      ORDER BY sub.is_compulsory DESC, sub.name ASC
    `)
    .all(examinationId) as Array<{
    id: number;
    code: string;
    name: string;
    category: string;
    is_compulsory: number;
  }>;

  const examSubjectMap = new Map(examSubjects.map((s) => [s.id, s]));

  // All subjects lookup
  const allSubjects = db
    .prepare('SELECT id, code, name, category, is_compulsory FROM subjects')
    .all() as Array<{
    id: number;
    code: string;
    name: string;
    category: string;
    is_compulsory: number;
  }>;
  const allSubjectMap = new Map(allSubjects.map((s) => [s.id, s]));

  // Student-subject enrollments
  const enrollments = db
    .prepare(`
      SELECT student_id, subject_id, is_exempted
      FROM student_subjects
      WHERE academic_year_id = ?
    `)
    .all(exam.academic_year_id) as Array<{
    student_id: number;
    subject_id: number;
    is_exempted: number;
  }>;

  const enrollmentByStudent = new Map<number, Array<{ subject_id: number; is_exempted: number }>>();
  for (const en of enrollments) {
    const arr = enrollmentByStudent.get(en.student_id) ?? [];
    arr.push(en);
    enrollmentByStudent.set(en.student_id, arr);
  }

  // Consolidated marks for this examination
  const markRows = db
    .prepare(`
      SELECT student_id, subject_id, score, status
      FROM marks
      WHERE examination_id = ?
    `)
    .all(examinationId) as Array<{
    student_id: number;
    subject_id: number;
    score: number | null;
    status: MarkStatus;
  }>;

  const markMap = new Map<string, { score: number | null; status: MarkStatus }>();
  for (const mr of markRows) {
    markMap.set(`${mr.student_id}:${mr.subject_id}`, {
      score: mr.score,
      status: mr.status,
    });
  }

  // Component marks for this examination
  const compMarkRows = db
    .prepare(`
      SELECT student_id, subject_id, component_id, raw_score, status
      FROM mark_components
      WHERE examination_id = ?
    `)
    .all(examinationId) as Array<{
    student_id: number;
    subject_id: number;
    component_id: number;
    raw_score: number | null;
    status: MarkStatus;
  }>;

  const compMarksByStudentSub = new Map<string, Map<number, { rawScore: number | null; status: MarkStatus }>>();
  const subjectsUsingComponents = new Set<number>();
  for (const cmr of compMarkRows) {
    subjectsUsingComponents.add(cmr.subject_id);
    const key = `${cmr.student_id}:${cmr.subject_id}`;
    const map = compMarksByStudentSub.get(key) ?? new Map<number, { rawScore: number | null; status: MarkStatus }>();
    map.set(cmr.component_id, { rawScore: cmr.raw_score, status: cmr.status });
    compMarksByStudentSub.set(key, map);
  }

  const formatCache = new Map<number, SubjectAssessmentFormat | null>();
  const getFormatForSubject = (subId: number) => {
    if (!formatCache.has(subId)) {
      formatCache.set(subId, resolveExamSubjectFormat(db, exam, subId));
    }
    return formatCache.get(subId) ?? null;
  };

  function buildSubjectInput(
    studentId: number,
    sub: { id: number; code: string; name: string; category: string },
    flags: { isPrincipal: boolean; isSubsidiary: boolean; isExempted: boolean }
  ): SubjectMarkInput {
    const mk = markMap.get(`${studentId}:${sub.id}`);
    const fmt = getFormatForSubject(sub.id);
    const savedComps = compMarksByStudentSub.get(`${studentId}:${sub.id}`);

    let components: ComponentMarkInput[] | undefined;
    let effectiveScore = mk ? mk.score : null;
    let effectiveStatus: MarkStatus = flags.isExempted ? 'EXEMPTED' : mk ? mk.status : 'INCOMPLETE';

    if (fmt && fmt.components.length > 0 && (savedComps || subjectsUsingComponents.has(sub.id))) {
      components = fmt.components.map((def) => {
        const entry = savedComps?.get(def.id);
        return {
          componentId: def.id,
          paperCode: def.paperCode,
          componentName: def.componentName,
          componentType: def.componentType,
          maxMarks: def.maxMarks,
          weightPercent: def.weightPercent,
          isRequired: def.isRequired,
          rawScore: entry ? entry.rawScore : null,
          status: flags.isExempted ? 'EXEMPTED' : entry ? entry.status : 'INCOMPLETE',
        };
      });

      if (!flags.isExempted && savedComps && savedComps.size > 0) {
        const agg = computeSubjectFinalFromComponents(
          components,
          fmt.aggregationMode,
          fmt.requiresAllRequiredComponents
        );
        effectiveScore = agg.finalScore;
        effectiveStatus = agg.status;
      }
    }

    const aggregationLabel = fmt
      ? fmt.aggregationMode === 'WEIGHTED_COMPONENTS'
        ? 'Weighted (%)'
        : fmt.aggregationMode === 'SINGLE_PAPER'
          ? 'Single Paper'
          : `Raw Sum / ${fmt.totalRawMarks} → 100`
      : undefined;

    return {
      subjectId: sub.id,
      subjectCode: sub.code,
      subjectName: sub.name,
      isPrincipal: flags.isPrincipal,
      isSubsidiary: flags.isSubsidiary,
      isGeneralStudies: sub.code.toUpperCase() === 'GS',
      isExempted: flags.isExempted,
      score: effectiveScore,
      status: effectiveStatus,
      components,
      aggregationLabel,
    };
  }

  const evalInputs: StudentEvaluationInput[] = students.map((st) => {
    const studentEnrollments = enrollmentByStudent.get(st.id) ?? [];
    const principalIds = new Set<number>();
    const subsidiaryIds = new Set<number>();

    if (exam.level === 'A_LEVEL' && st.principal_subject_ids_json) {
      try {
        for (const id of JSON.parse(st.principal_subject_ids_json) as number[]) principalIds.add(id);
      } catch {
        // ignore
      }
      if (st.subsidiary_subject_ids_json) {
        try {
          for (const id of JSON.parse(st.subsidiary_subject_ids_json) as number[]) subsidiaryIds.add(id);
        } catch {
          // ignore
        }
      }
    }

    const subjectItems: SubjectMarkInput[] = [];
    const seenSubIds = new Set<number>();

    if (exam.level === 'A_LEVEL' && principalIds.size > 0) {
      for (const pid of principalIds) {
        if (examSubjectMap.size > 0 && !examSubjectMap.has(pid)) continue;
        const sub = allSubjectMap.get(pid);
        if (!sub) continue;
        seenSubIds.add(pid);
        const ex = studentEnrollments.find((e) => e.subject_id === pid);
        subjectItems.push(
          buildSubjectInput(st.id, sub, {
            isPrincipal: true,
            isSubsidiary: false,
            isExempted: Boolean(ex?.is_exempted),
          })
        );
      }
      for (const sid of subsidiaryIds) {
        if (seenSubIds.has(sid)) continue;
        if (examSubjectMap.size > 0 && !examSubjectMap.has(sid)) continue;
        const sub = allSubjectMap.get(sid);
        if (!sub) continue;
        seenSubIds.add(sid);
        const ex = studentEnrollments.find((e) => e.subject_id === sid);
        subjectItems.push(
          buildSubjectInput(st.id, sub, {
            isPrincipal: false,
            isSubsidiary: true,
            isExempted: Boolean(ex?.is_exempted),
          })
        );
      }
    } else if (studentEnrollments.length > 0) {
      for (const en of studentEnrollments) {
        if (examSubjectMap.size > 0 && !examSubjectMap.has(en.subject_id)) continue;
        const sub = allSubjectMap.get(en.subject_id);
        if (!sub) continue;
        seenSubIds.add(sub.id);
        subjectItems.push(
          buildSubjectInput(st.id, sub, {
            isPrincipal: exam.level === 'A_LEVEL' && sub.category !== 'SUBSIDIARY',
            isSubsidiary: sub.category === 'SUBSIDIARY',
            isExempted: Boolean(en.is_exempted),
          })
        );
      }
    } else {
      for (const sub of examSubjects) {
        seenSubIds.add(sub.id);
        subjectItems.push(
          buildSubjectInput(st.id, sub, {
            isPrincipal: exam.level === 'A_LEVEL' && sub.category !== 'SUBSIDIARY',
            isSubsidiary: sub.category === 'SUBSIDIARY',
            isExempted: false,
          })
        );
      }
    }

    return {
      studentId: st.id,
      admissionNumber: st.admission_number,
      fullName: st.full_name,
      gender: st.gender,
      classId: st.class_id,
      className: st.class_name,
      stream: st.stream,
      combinationCode: st.combination_code,
      level: exam.level,
      marks: subjectItems,
    };
  });

  const cohort = evaluateCohortResults(evalInputs, rules);
  const topRankings = computeTop10Rankings(cohort.results);
  return {
    exam,
    rules,
    ...cohort,
    topRankings,
  };
}
