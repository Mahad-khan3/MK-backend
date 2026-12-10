const GRADE_SCALE = [
  { min: 90, grade: 'A+' },
  { min: 80, grade: 'A' },
  { min: 70, grade: 'B+' },
  { min: 60, grade: 'B' },
  { min: 50, grade: 'C+' },
  { min: 40, grade: 'C' },
  { min: 33, grade: 'D' },
  { min: 0, grade: 'F' },
];

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

function gradeFor(percentage) {
  return (GRADE_SCALE.find((entry) => percentage >= entry.min) || GRADE_SCALE[GRADE_SCALE.length - 1]).grade;
}

function evaluateMarks({ marksObtained, totalMarks, passingMarks, isAbsent }) {
  const total = Number(totalMarks) || 0;
  const marks = Math.max(Number(marksObtained) || 0, 0);
  if (isAbsent || total <= 0) {
    return { marksObtained: isAbsent ? 0 : marks, percentage: 0, grade: isAbsent ? 'AB' : 'F', status: isAbsent ? 'Absent' : 'Fail' };
  }
  const percentage = round((marks / total) * 100);
  const status = marks >= Number(passingMarks || 0) ? 'Pass' : 'Fail';
  return { marksObtained: marks, percentage, grade: gradeFor(percentage), status };
}

function applyRanks(rows, enabled) {
  if (!enabled) {
    rows.forEach((row) => { row.rank = null; });
    return rows;
  }
  const ordered = [...rows].sort((a, b) => {
    const aPercent = Number(a.percentage) || 0;
    const bPercent = Number(b.percentage) || 0;
    if (bPercent !== aPercent) return bPercent - aPercent;
    return (Number(b.marksObtained) || 0) - (Number(a.marksObtained) || 0);
  });
  let previousPercent = null;
  let previousRank = 0;
  ordered.forEach((row, index) => {
    const percent = Number(row.percentage) || 0;
    if (previousPercent === null || percent !== previousPercent) {
      previousRank = index + 1;
      previousPercent = percent;
    }
    row.rank = previousRank;
  });
  return rows;
}

function summarizeResults(rows) {
  const total = rows.length;
  const passed = rows.filter((row) => row.status === 'Pass').length;
  const failed = rows.filter((row) => row.status === 'Fail').length;
  const absent = rows.filter((row) => row.status === 'Absent').length;
  const percentageSum = rows.reduce((acc, row) => acc + (Number(row.percentage) || 0), 0);
  return {
    totalStudents: total,
    passed,
    failed,
    absent,
    passPercentage: total ? round((passed / total) * 100) : 0,
    averagePercentage: total ? round(percentageSum / total) : 0,
  };
}

module.exports = { GRADE_SCALE, gradeFor, evaluateMarks, applyRanks, summarizeResults, round };
