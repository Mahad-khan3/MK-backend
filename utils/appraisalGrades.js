const DEFAULT_TEACHER_PARAMETERS = [
  'Teaching Quality',
  'Subject Knowledge',
  'Punctuality',
  'Student Performance',
  'Classroom Management',
  'Discipline',
  'Communication',
  'Responsibilities',
];

const DEFAULT_EMPLOYEE_PARAMETERS = [
  'Job Knowledge',
  'Work Quality',
  'Productivity',
  'Communication',
  'Teamwork',
  'Attendance & Punctuality',
  'Initiative',
  'Responsibilities',
];

const DEFAULT_GRADE_RULES = [
  { minPercentage: 90, grade: 'A' },
  { minPercentage: 80, grade: 'B' },
  { minPercentage: 70, grade: 'C' },
  { minPercentage: 60, grade: 'D' },
  { minPercentage: 0, grade: 'Needs Improvement' },
];

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

const normalizeGradeRules = (rules) => {
  const rows = Array.isArray(rules) ? rules
    .map((item) => ({ minPercentage: Number(item?.minPercentage), grade: String(item?.grade || '').trim() }))
    .filter((item) => Number.isFinite(item.minPercentage) && item.minPercentage >= 0 && item.minPercentage <= 100 && item.grade)
    .sort((a, b) => b.minPercentage - a.minPercentage) : [];
  return rows.length ? rows : DEFAULT_GRADE_RULES;
};

function gradeForAppraisal(percentage, rules) {
  const value = Number(percentage) || 0;
  const rows = normalizeGradeRules(rules);
  const match = rows.find((rule) => value >= rule.minPercentage);
  return match?.grade || rows[rows.length - 1].grade;
}

function calculateAppraisal(parameters = [], rules) {
  const rows = parameters.filter((item) => item && String(item.name || '').trim());
  let weightedScore = 0;
  let totalWeight = 0;
  rows.forEach((item) => {
    const rating = Math.min(5, Math.max(1, Number(item.rating) || 1));
    const weight = Math.max(0, Number(item.weight) || 0);
    weightedScore += rating * weight;
    totalWeight += weight;
  });
  const score = totalWeight ? round(weightedScore / totalWeight) : 0;
  const percentage = round((score / 5) * 100);
  return { score, percentage, grade: gradeForAppraisal(percentage, rules), parameterCount: rows.length };
}

const normalizeCriteria = (criteria, fallback) => {
  const rows = Array.isArray(criteria) ? criteria
    .map((item) => typeof item === 'string'
      ? { name: item.trim(), weight: 1 }
      : { name: String(item?.name || '').trim(), weight: Number(item?.weight) })
    .filter((item) => item.name && Number.isFinite(item.weight) && item.weight > 0) : [];
  return rows.length ? rows : fallback.map((name) => ({ name, weight: 1 }));
};

module.exports = {
  DEFAULT_TEACHER_PARAMETERS,
  DEFAULT_EMPLOYEE_PARAMETERS,
  DEFAULT_GRADE_RULES,
  normalizeGradeRules,
  normalizeCriteria,
  gradeForAppraisal,
  calculateAppraisal,
  round,
};
