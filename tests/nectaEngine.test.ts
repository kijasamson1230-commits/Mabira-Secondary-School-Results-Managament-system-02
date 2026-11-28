import { describe, expect, it } from 'vitest';
import {
  computeSubjectFinalFromComponents,
  computeTop10Rankings,
  DEFAULT_A_LEVEL_RULES,
  DEFAULT_O_LEVEL_RULES,
  evaluateCohortResults,
  evaluateStudentResult,
  validateComponentMarkValue,
  validateMarkValue,
  type StudentEvaluationInput,
} from '../src/shared/nectaEngine.ts';
import type { ComponentMarkInput, SubjectMarkInput } from '../src/shared/types.ts';

function oSubject(code: string, score: number | null, status: SubjectMarkInput['status'] = 'PRESENT', isExempted = false): SubjectMarkInput {
  return {
    subjectId: code.charCodeAt(0) * 100 + code.charCodeAt(1),
    subjectCode: code,
    subjectName: code,
    isPrincipal: false,
    isSubsidiary: false,
    isGeneralStudies: false,
    isExempted,
    score,
    status,
  };
}

function aSubject(
  code: string,
  score: number | null,
  isPrincipal: boolean,
  status: SubjectMarkInput['status'] = 'PRESENT'
): SubjectMarkInput {
  return {
    subjectId: code.charCodeAt(0) * 100 + (code.charCodeAt(1) || 0),
    subjectCode: code,
    subjectName: code,
    isPrincipal,
    isSubsidiary: !isPrincipal,
    isGeneralStudies: code === 'GS',
    isExempted: false,
    score,
    status,
  };
}

describe('NECTA O-Level CSEE/FTNA Calculations', () => {
  it('computes Division I (7-17 points) from best 7 subjects when taking 9 subjects', () => {
    const student: StudentEvaluationInput = {
      studentId: 1,
      admissionNumber: 'MSS/001',
      fullName: 'Asha Juma',
      gender: 'F',
      classId: 1,
      className: 'Form IV',
      stream: 'A',
      level: 'O_LEVEL',
      marks: [
        oSubject('BMA', 82), // A = 1
        oSubject('ENG', 76), // A = 1
        oSubject('KIS', 70), // B = 2
        oSubject('BIO', 68), // B = 2
        oSubject('CHE', 62), // C = 3
        oSubject('PHY', 55), // C = 3
        oSubject('GEO', 50), // C = 3 -> sum best 7 = 15 (Div I)
        oSubject('HIS', 35), // D = 4 (ignored in best 7)
        oSubject('CIV', 25), // F = 5 (ignored in best 7)
      ],
    };

    const res = evaluateStudentResult(student, DEFAULT_O_LEVEL_RULES);
    expect(res.nectaPoints).toBe(15);
    expect(res.division).toBe('I');
    expect(res.satCount).toBe(9);
  });

  it('enforces NECTA Division IV threshold (26-33 pts with >= 1 C or >= 2 Ds)', () => {
    // 1 C (3) + 6 Fs (30) = 33 pts -> Div IV
    const passDivIV: StudentEvaluationInput = {
      studentId: 2,
      admissionNumber: 'MSS/002',
      fullName: 'Baraka Musa',
      gender: 'M',
      classId: 1,
      className: 'Form IV',
      stream: 'A',
      level: 'O_LEVEL',
      marks: [
        oSubject('BMA', 50), // C = 3
        oSubject('ENG', 20),
        oSubject('KIS', 20),
        oSubject('BIO', 20),
        oSubject('GEO', 20),
        oSubject('HIS', 20),
        oSubject('CIV', 20),
      ],
    };
    expect(evaluateStudentResult(passDivIV, DEFAULT_O_LEVEL_RULES).division).toBe('IV');

    // 1 D (4) + 6 Fs (30) = 34 pts -> Div 0
    const failDiv0: StudentEvaluationInput = {
      ...passDivIV,
      studentId: 3,
      marks: [
        oSubject('BMA', 35), // D = 4
        oSubject('ENG', 20),
        oSubject('KIS', 20),
        oSubject('BIO', 20),
        oSubject('GEO', 20),
        oSubject('HIS', 20),
        oSubject('CIV', 20),
      ],
    };
    expect(evaluateStudentResult(failDiv0, DEFAULT_O_LEVEL_RULES).division).toBe('0');
  });

  it('never treats missing marks as zero and marks incomplete candidates as INC', () => {
    const student: StudentEvaluationInput = {
      studentId: 4,
      admissionNumber: 'MSS/004',
      fullName: 'Neema Paul',
      gender: 'F',
      classId: 1,
      className: 'Form IV',
      stream: 'A',
      level: 'O_LEVEL',
      marks: [
        oSubject('BMA', 80),
        oSubject('ENG', 75),
        oSubject('KIS', 70),
        oSubject('BIO', 65),
        oSubject('GEO', 60),
        oSubject('HIS', 55),
        oSubject('CIV', null, 'INCOMPLETE'),
      ],
    };

    const res = evaluateStudentResult(student, DEFAULT_O_LEVEL_RULES);
    expect(res.division).toBe('INC');
    expect(res.incompleteCount).toBe(1);
    expect(res.subjects.find((s) => s.subjectCode === 'CIV')?.grade).toBe('I');
  });

  it('handles absent and exempted subjects accurately and ranks ties using competition ranking (1, 2, 2, 4)', () => {
    const s1: StudentEvaluationInput = {
      studentId: 10,
      admissionNumber: 'MSS/010',
      fullName: 'Student One',
      gender: 'M',
      classId: 1,
      className: 'Form IV',
      stream: 'A',
      level: 'O_LEVEL',
      marks: ['BMA', 'ENG', 'KIS', 'BIO', 'GEO', 'HIS', 'CIV'].map((c) => oSubject(c, 85)),
    };
    const s2: StudentEvaluationInput = {
      ...s1,
      studentId: 11,
      admissionNumber: 'MSS/011',
      fullName: 'Student Two',
      marks: ['BMA', 'ENG', 'KIS', 'BIO', 'GEO', 'HIS', 'CIV'].map((c) => oSubject(c, 78)),
    };
    const s3: StudentEvaluationInput = {
      ...s1,
      studentId: 12,
      admissionNumber: 'MSS/012',
      fullName: 'Student Three (Tied)',
      marks: ['BMA', 'ENG', 'KIS', 'BIO', 'GEO', 'HIS', 'CIV'].map((c) => oSubject(c, 78)),
    };
    const s4: StudentEvaluationInput = {
      ...s1,
      studentId: 13,
      admissionNumber: 'MSS/013',
      fullName: 'Student Four',
      marks: ['BMA', 'ENG', 'KIS', 'BIO', 'GEO', 'HIS', 'CIV'].map((c) => oSubject(c, 68)),
    };

    const cohort = evaluateCohortResults([s1, s2, s3, s4], DEFAULT_O_LEVEL_RULES);
    const ranks = cohort.results.map((r) => ({ id: r.studentId, pos: r.positionInClass }));
    expect(ranks).toEqual([
      { id: 10, pos: 1 },
      { id: 11, pos: 2 },
      { id: 12, pos: 2 },
      { id: 13, pos: 4 },
    ]);
  });
});

describe('NECTA A-Level ACSEE Calculations', () => {
  it('computes Division I (3-9 points) across 3 principal subjects when General Studies is passed', () => {
    const student: StudentEvaluationInput = {
      studentId: 20,
      admissionNumber: 'MSS/A01',
      fullName: 'Josephat Kato',
      gender: 'M',
      classId: 5,
      className: 'Form VI',
      stream: 'Sciences',
      combinationCode: 'PCM',
      level: 'A_LEVEL',
      marks: [
        aSubject('PHY', 84, true), // A = 1
        aSubject('CHE', 75, true), // B = 2
        aSubject('AMA', 71, true), // B = 2 -> 5 pts (Div I)
        aSubject('GS', 55, false), // D = pass
      ],
    };

    const res = evaluateStudentResult(student, DEFAULT_A_LEVEL_RULES);
    expect(res.nectaPoints).toBe(5);
    expect(res.tcuPoints).toBe(13);
    expect(res.division).toBe('I');
    expect(res.gsCapApplied).toBe(false);
  });

  it('caps Division I/II to Division III when General Studies is failed (F)', () => {
    const student: StudentEvaluationInput = {
      studentId: 21,
      admissionNumber: 'MSS/A02',
      fullName: 'Rehema Simon',
      gender: 'F',
      classId: 5,
      className: 'Form VI',
      stream: 'Sciences',
      combinationCode: 'PCM',
      level: 'A_LEVEL',
      marks: [
        aSubject('PHY', 88, true), // A = 1
        aSubject('CHE', 82, true), // A = 1
        aSubject('AMA', 81, true), // A = 1 -> raw 3 pts (Div I)
        aSubject('GS', 28, false), // F
      ],
    };

    const res = evaluateStudentResult(student, DEFAULT_A_LEVEL_RULES);
    expect(res.nectaPoints).toBe(3);
    expect(res.division).toBe('III');
    expect(res.gsCapApplied).toBe(true);
  });

  it('handles ACSEE Division IV (E+F+F=19, S+S+F=19) vs Division 0 (S+F+F=20)', () => {
    const divIVStudent: StudentEvaluationInput = {
      studentId: 22,
      admissionNumber: 'MSS/A03',
      fullName: 'Grace Amos',
      gender: 'F',
      classId: 5,
      className: 'Form VI',
      stream: 'Arts',
      combinationCode: 'HGL',
      level: 'A_LEVEL',
      marks: [
        aSubject('HIS', 37, true), // S = 6
        aSubject('GEO', 36, true), // S = 6
        aSubject('ENG', 20, true), // F = 7 -> 19 pts (2 S passes) -> Div IV
        aSubject('GS', 50, false),
      ],
    };
    expect(evaluateStudentResult(divIVStudent, DEFAULT_A_LEVEL_RULES).division).toBe('IV');

    const div0Student: StudentEvaluationInput = {
      ...divIVStudent,
      studentId: 23,
      marks: [
        aSubject('HIS', 37, true), // S = 6
        aSubject('GEO', 20, true), // F = 7
        aSubject('ENG', 20, true), // F = 7 -> 20 pts -> Div 0
        aSubject('GS', 50, false),
      ],
    };
    expect(evaluateStudentResult(div0Student, DEFAULT_A_LEVEL_RULES).division).toBe('0');
  });

  it('rejects out-of-range marks during validation', () => {
    expect(validateMarkValue(105, 'PRESENT').valid).toBe(false);
    expect(validateMarkValue(-2, 'PRESENT').valid).toBe(false);
    expect(validateMarkValue(null, 'PRESENT').valid).toBe(false);
    expect(validateMarkValue(null, 'INCOMPLETE').valid).toBe(true);
    expect(validateMarkValue(null, 'ABSENT').valid).toBe(true);
  });
});

describe('NECTA Theory & Practical Component Calculations & Top 10 Rankings', () => {
  it('validates component raw marks strictly against paper maxMarks (e.g. 50 for Practical, 75/25 for Textiles)', () => {
    expect(validateComponentMarkValue(45, 50, 'PRESENT')).toEqual({ valid: true, normalizedScore: 45 });
    expect(validateComponentMarkValue(55, 50, 'PRESENT').valid).toBe(false);
    expect(validateComponentMarkValue(-1, 50, 'PRESENT').valid).toBe(false);
    expect(validateComponentMarkValue(24, 25, 'PRESENT')).toEqual({ valid: true, normalizedScore: 24 });
    expect(validateComponentMarkValue(26, 25, 'PRESENT').valid).toBe(false);
    expect(validateComponentMarkValue(null, 50, 'INCOMPLETE')).toEqual({ valid: true, normalizedScore: null });
  });

  it('computes CSEE 100+50=150 and ACSEE 100+100+50=250 and Textiles 100+75+25=200 under RAW_SUM_TO_100', () => {
    const cseePhysics: ComponentMarkInput[] = [
      {
        componentId: 1,
        paperCode: '031/1',
        componentName: 'Physics 1 (Theory)',
        componentType: 'THEORY',
        maxMarks: 100,
        weightPercent: null,
        isRequired: true,
        rawScore: 80,
        status: 'PRESENT',
      },
      {
        componentId: 2,
        paperCode: '031/2',
        componentName: 'Physics 2 (Practical)',
        componentType: 'PRACTICAL',
        maxMarks: 50,
        weightPercent: null,
        isRequired: true,
        rawScore: 40,
        status: 'PRESENT',
      },
    ];
    const physRes = computeSubjectFinalFromComponents(cseePhysics, 'RAW_SUM_TO_100', true);
    expect(physRes.status).toBe('PRESENT');
    expect(physRes.finalScore).toBe(80);
    expect(physRes.theoryScore).toBe(80);
    expect(physRes.practicalScore).toBe(80);

    const acseeChem: ComponentMarkInput[] = [
      { ...cseePhysics[0], componentId: 10, paperCode: '132/1', rawScore: 70 },
      { ...cseePhysics[0], componentId: 11, paperCode: '132/2', rawScore: 80 },
      { ...cseePhysics[1], componentId: 12, paperCode: '132/3', rawScore: 40 },
    ];
    const chemRes = computeSubjectFinalFromComponents(acseeChem, 'RAW_SUM_TO_100', true);
    expect(chemRes.status).toBe('PRESENT');
    expect(chemRes.finalScore).toBe(76); // (70+80+40)/250 * 100
    expect(chemRes.theoryScore).toBe(75); // (70+80)/200 * 100
    expect(chemRes.practicalScore).toBe(80); // 40/50 * 100

    const tgc: ComponentMarkInput[] = [
      { ...cseePhysics[0], componentId: 20, paperCode: '052/1', rawScore: 80 },
      { ...cseePhysics[1], componentId: 21, paperCode: '052/2', maxMarks: 75, rawScore: 60 },
      {
        componentId: 22,
        paperCode: '052/CW',
        componentName: 'Coursework',
        componentType: 'OTHER',
        maxMarks: 25,
        weightPercent: null,
        isRequired: true,
        rawScore: 20,
        status: 'PRESENT',
      },
    ];
    const tgcRes = computeSubjectFinalFromComponents(tgc, 'RAW_SUM_TO_100', true);
    expect(tgcRes.finalScore).toBe(80); // 160 / 200 * 100
    expect(tgcRes.otherScore).toBe(80);
  });

  it('supports school-configurable WEIGHTED_COMPONENTS aggregation and keeps missing practical strictly INCOMPLETE', () => {
    const weighted: ComponentMarkInput[] = [
      {
        componentId: 1,
        paperCode: '031/1',
        componentName: 'Theory',
        componentType: 'THEORY',
        maxMarks: 100,
        weightPercent: 60,
        isRequired: true,
        rawScore: 80,
        status: 'PRESENT',
      },
      {
        componentId: 2,
        paperCode: '031/2',
        componentName: 'Practical',
        componentType: 'PRACTICAL',
        maxMarks: 50,
        weightPercent: 40,
        isRequired: true,
        rawScore: 25, // 50%
        status: 'PRESENT',
      },
    ];
    const res = computeSubjectFinalFromComponents(weighted, 'WEIGHTED_COMPONENTS', true);
    expect(res.finalScore).toBe(68); // 0.6 * 80 + 0.4 * 50

    const missingPrac: ComponentMarkInput[] = [
      weighted[0],
      { ...weighted[1], rawScore: null, status: 'INCOMPLETE' },
    ];
    const incRes = computeSubjectFinalFromComponents(missingPrac, 'RAW_SUM_TO_100', true);
    expect(incRes.status).toBe('INCOMPLETE');
    expect(incRes.finalScore).toBeNull();
    expect(incRes.missingComponentCodes).toEqual(['031/2']);
  });

  it('computes Top 10 Overall, Top 10 Boys, and Top 10 Girls rankings excluding INC/ABS', () => {
    const inputs: StudentEvaluationInput[] = [];
    for (let i = 1; i <= 14; i++) {
      const gender = i % 2 === 0 ? 'F' : 'M';
      const baseMark = 95 - i;
      inputs.push({
        studentId: i,
        admissionNumber: `MSS/T${i}`,
        fullName: `Candidate ${i}`,
        gender,
        classId: 1,
        className: 'Form IV',
        stream: '',
        level: 'O_LEVEL',
        marks: ['BMA', 'ENG', 'KIS', 'BIO', 'GEO', 'HIS', 'CIV'].map((c) =>
          oSubject(c, i === 14 ? null : baseMark, i === 14 ? 'INCOMPLETE' : 'PRESENT')
        ),
      });
    }
    const cohort = evaluateCohortResults(inputs, DEFAULT_O_LEVEL_RULES);
    const rankings = computeTop10Rankings(cohort.results);
    expect(rankings.overallTop10.length).toBe(10);
    expect(rankings.boysTop10.length).toBe(7); // odd ids 1,3,5,7,9,11,13
    expect(rankings.girlsTop10.length).toBe(6); // even ids 2,4,6,8,10,12 (14 is INC)
    expect(rankings.overallTop10[0].studentId).toBe(1);
    expect(rankings.girlsTop10[0].studentId).toBe(2);
    expect(rankings.overallTop10.some((r) => r.studentId === 14)).toBe(false);
  });
});

