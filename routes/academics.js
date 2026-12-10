const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const AcademicTest = require('../models/AcademicTest');
const MarksEntry = require('../models/MarksEntry');
const Student = require('../models/Student');
const School = require('../models/School');
const { MONTHS, normalizeMonth } = require('../utils/http');
const { evaluateMarks, applyRanks, summarizeResults, round, gradeFor } = require('../utils/academicGrades');
const {
  buildExcelXml,
  renderAcademicPrint,
  renderMarksheetPrint,
  buildAcademicPdf,
  academicFileName,
} = require('../utils/academicExport');

const denySuperadmin = (req, res) => {
  if (req.user.role === 'superadmin') {
    res.status(403).json({ message: 'Not authorized' });
    return true;
  }
  return false;
};

const clean = (value) => String(value ?? '').trim();
const isDuplicateError = (error) => Boolean(error && error.code === 11000);
const monthIndexFor = (month) => {
  const byName = MONTHS.indexOf(month);
  return byName >= 0 ? byName : Number(month) - 1;
};

const sendHtml = (res, html, filename) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.send(html);
};

const sendExcel = (res, xml, filename) => {
  res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(xml);
};

const sendPdf = async (res, payload, filename) => {
  const pdf = await buildAcademicPdf(payload);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(pdf);
};

async function ownedTest(req, res) {
  const test = await AcademicTest.findOne({ _id: req.params.id, school: req.user._id, isDeleted: false });
  if (!test) {
    res.status(404).json({ message: 'Test not found' });
    return null;
  }
  return test;
}

function parseTestInput(body) {
  const source = body || {};
  const name = clean(source.name);
  const subject = clean(source.subject);
  const className = clean(source.className || source.class);
  const totalMarks = Number(source.totalMarks);
  const passingMarks = Number(source.passingMarks);
  const testDate = new Date(source.testDate);
  if (!name || !subject || !className) return { error: 'Test name, subject and class are required' };
  if (!Number.isFinite(totalMarks) || totalMarks <= 0) return { error: 'Total marks must be greater than zero' };
  if (!Number.isFinite(passingMarks) || passingMarks < 0 || passingMarks > totalMarks) return { error: 'Passing marks must be between zero and total marks' };
  if (Number.isNaN(testDate.getTime())) return { error: 'Invalid test date' };
  const month = MONTHS[testDate.getMonth()];
  return {
    value: {
      name,
      subject,
      className,
      section: clean(source.section),
      academicYear: clean(source.academicYear) || String(testDate.getFullYear()),
      term: clean(source.term),
      totalMarks,
      passingMarks,
      testDate,
      month,
      monthIndex: monthIndexFor(month),
      year: testDate.getFullYear(),
      rankingEnabled: Boolean(source.rankingEnabled),
      isPublished: source.isPublished === undefined ? true : Boolean(source.isPublished),
      notes: clean(source.notes),
    },
  };
}

function parseMarksInput(body, test) {
  const source = body || {};
  const isAbsent = Boolean(source.isAbsent);
  const raw = Number(source.marksObtained ?? 0);
  if (!Number.isFinite(raw) || raw < 0) return { error: 'Marks must be a positive number' };
  if (raw > test.totalMarks) return { error: `Marks cannot exceed ${test.totalMarks}` };
  const result = evaluateMarks({ marksObtained: isAbsent ? 0 : raw, totalMarks: test.totalMarks, passingMarks: test.passingMarks, isAbsent });
  return {
    value: {
      marksObtained: result.marksObtained,
      isAbsent,
      percentage: result.percentage,
      grade: result.grade,
      status: result.status,
      remarks: clean(source.remarks),
      idempotencyKey: clean(source.idempotencyKey) || crypto.randomUUID(),
    },
  };
}

async function refreshMarksForTest(test) {
  const entries = await MarksEntry.find({ school: test.school, test: test._id });
  entries.forEach((entry) => {
    const result = evaluateMarks({ marksObtained: entry.marksObtained, totalMarks: test.totalMarks, passingMarks: test.passingMarks, isAbsent: entry.isAbsent });
    entry.marksObtained = result.marksObtained;
    entry.percentage = result.percentage;
    entry.grade = result.grade;
    entry.status = result.status;
    entry.subject = test.subject;
    entry.className = test.className;
    entry.section = test.section;
    entry.month = test.month;
    entry.monthIndex = test.monthIndex;
    entry.year = test.year;
  });
  applyRanks(entries, test.rankingEnabled);
  await Promise.all(entries.map((entry) => entry.save()));
}

async function upsertMarks(test, student, payload, enteredBy) {
  const filter = { school: test.school, test: test._id, student: student._id };
  const duplicate = await MarksEntry.findOne({
    school: test.school,
    idempotencyKey: payload.idempotencyKey,
    _id: { $ne: (await MarksEntry.findOne(filter))?._id || null },
  });
  if (duplicate) return { duplicate: true, record: duplicate };
  const entry = await MarksEntry.findOneAndUpdate(filter, {
    $set: {
      school: test.school,
      test: test._id,
      student: student._id,
      subject: test.subject,
      className: test.className,
      section: test.section,
      month: test.month,
      monthIndex: test.monthIndex,
      year: test.year,
      marksObtained: payload.marksObtained,
      isAbsent: payload.isAbsent,
      percentage: payload.percentage,
      grade: payload.grade,
      status: payload.status,
      remarks: payload.remarks,
      idempotencyKey: payload.idempotencyKey,
      enteredBy,
    },
    $setOnInsert: { createdAt: new Date() },
  }, { new: true, upsert: true, setDefaultsOnInsert: true });
  return { entry };
}

function testFilters(query) {
  const filter = { school: query.school, isDeleted: false };
  if (query.month) filter.month = normalizeMonth(query.month);
  if (query.year) filter.year = Number(query.year);
  if (query.class) filter.className = query.class;
  if (query.section) filter.section = query.section;
  if (query.subject) filter.subject = query.subject;
  return filter;
}

function marksFilters(query, testIds) {
  const filter = { school: query.school, test: { $in: testIds } };
  if (query.class) filter.className = query.class;
  if (query.section) filter.section = query.section;
  if (query.subject) filter.subject = query.subject;
  return filter;
}

async function buildResultsData(req) {
  const tests = await AcademicTest.find(testFilters({ ...req.query, school: req.user._id })).sort({ testDate: -1 });
  const ids = tests.map((test) => test._id);
  const entries = ids.length
    ? await MarksEntry.find(marksFilters({ ...req.query, school: req.user._id }, ids))
      .populate('student', 'name studentId rollNumber class section')
      .populate('test', 'name subject className section testDate')
    : [];
  const term = clean(req.query.search).toLowerCase();
  const rows = entries.filter((entry) => {
    if (!term) return true;
    return `${entry.student?.name || ''} ${entry.student?.studentId || ''} ${entry.test?.name || ''} ${entry.subject || ''}`.toLowerCase().includes(term);
  }).map((entry) => ({
    studentId: entry.student?._id,
    studentName: entry.student?.name || '—',
    rollNumber: entry.student?.rollNumber || '—',
    studentCode: entry.student?.studentId || '—',
    className: entry.className,
    section: entry.section,
    testName: entry.test?.name || '',
    subject: entry.subject,
    testDate: entry.test?.testDate,
    marksObtained: entry.marksObtained,
    totalMarks: entry.test?.totalMarks || 0,
    percentage: entry.percentage,
    grade: entry.grade,
    status: entry.status,
    rank: entry.rank ?? '—',
    remarks: entry.remarks,
  })).sort((a, b) => String(a.className).localeCompare(String(b.className)) || Number(a.rollNumber || 0) - Number(b.rollNumber || 0) || String(a.studentName).localeCompare(String(b.studentName)));
  return { tests, rows, summary: summarizeResults(rows) };
}

async function buildMonthlyData(req) {
  const { rows } = await buildResultsData(req);
  const groups = new Map();
  rows.forEach((row) => {
    const key = `${row.className}|${row.section}|${row.subject}|${row.testName}`;
    if (!groups.has(key)) {
      groups.set(key, { month: normalizeMonth(req.query.month, MONTHS[new Date().getMonth()]), year: Number(req.query.year) || new Date().getFullYear(), className: row.className, section: row.section, subject: row.subject, testName: row.testName, totalStudents: 0, passed: 0, failed: 0, absent: 0, percentageSum: 0 });
    }
    const group = groups.get(key);
    group.totalStudents += 1;
    group.percentageSum += Number(row.percentage) || 0;
    if (row.status === 'Pass') group.passed += 1;
    else if (row.status === 'Absent') group.absent += 1;
    else group.failed += 1;
  });
  const monthly = Array.from(groups.values()).map((group) => ({
    ...group,
    averagePercentage: group.totalStudents ? round(group.percentageSum / group.totalStudents) : 0,
    passPercentage: group.totalStudents ? round((group.passed / group.totalStudents) * 100) : 0,
  })).sort((a, b) => String(a.className).localeCompare(String(b.className)) || String(a.subject).localeCompare(String(b.subject)));
  return monthly;
}

async function buildStudentMarksheet(req, res) {
  const student = await Student.findOne({ _id: req.params.studentId, school: req.user._id, isDeleted: false });
  if (!student) {
    res.status(404).json({ message: 'Student not found' });
    return null;
  }
  const testFilter = testFilters({ ...req.query, school: req.user._id, class: student.class });
  const tests = await AcademicTest.find(testFilter).sort({ testDate: 1 });
  const ids = tests.map((test) => test._id);
  const entries = ids.length
    ? await MarksEntry.find({ school: req.user._id, student: student._id, test: { $in: ids } }).populate('test', 'name subject testDate totalMarks')
    : [];
  const rows = entries.map((entry) => ({
    testName: entry.test?.name || '',
    subject: entry.subject,
    testDate: entry.test?.testDate,
    marksObtained: entry.marksObtained,
    totalMarks: entry.test?.totalMarks || 0,
    percentage: entry.percentage,
    grade: entry.grade,
    status: entry.status,
    rank: entry.rank ?? '—',
    remarks: entry.remarks,
  }));
  const obtainedMarks = rows.reduce((acc, row) => acc + Number(row.marksObtained || 0), 0);
  const totalMarks = rows.reduce((acc, row) => acc + Number(row.totalMarks || 0), 0);
  const percentage = totalMarks ? round((obtainedMarks / totalMarks) * 100) : 0;
  const ranks = rows.filter((row) => Number.isFinite(Number(row.rank))).map((row) => Number(row.rank));
  const summary = summarizeResults(rows);
  return {
    student,
    tests,
    rows,
    summary: {
      ...summary,
      obtainedMarks,
      totalMarks,
      percentage,
      grade: gradeFor(percentage),
      averageRank: ranks.length ? round(ranks.reduce((acc, rank) => acc + rank, 0) / ranks.length) : '—',
    },
  };
}

async function buildConsolidatedData(req) {
  const filter = {
    school: req.user._id,
    isDeleted: false,
    className: req.query.class,
  };
  if (req.query.section) filter.section = req.query.section;
  if (req.query.month) filter.month = normalizeMonth(req.query.month);
  if (req.query.year) filter.year = Number(req.query.year);
  const tests = await AcademicTest.find(filter).sort({ testDate: 1, subject: 1 });
  const ids = tests.map((test) => test._id);
  const students = await Student.find({
    school: req.user._id,
    isDeleted: false,
    status: 'Active',
    ...(req.query.class ? { class: req.query.class } : {}),
    ...(req.query.section ? { section: req.query.section } : {}),
  }).sort({ rollNumber: 1, name: 1 });
  const entries = ids.length
    ? await MarksEntry.find({ school: req.user._id, test: { $in: ids } })
    : [];
  const map = new Map(entries.map((entry) => [`${entry.student}|${entry.test}`, entry]));
  const rows = students.map((student) => {
    const cells = tests.map((test) => {
      const entry = map.get(`${student._id}|${test._id}`);
      return {
        testId: test._id,
        subject: test.subject,
        testName: test.name,
        marksObtained: entry?.marksObtained ?? null,
        totalMarks: test.totalMarks,
        grade: entry?.grade || '',
        status: entry?.status || '',
        rank: entry?.rank ?? null,
      };
    });
    const obtained = cells.reduce((acc, cell) => acc + Number(cell.marksObtained || 0), 0);
    const total = cells.reduce((acc, cell) => acc + Number(cell.totalMarks || 0), 0);
    return {
      student: {
        _id: student._id,
        name: student.name,
        studentId: student.studentId,
        rollNumber: student.rollNumber,
        class: student.class,
        section: student.section,
      },
      studentName: student.name,
      studentCode: student.studentId || '—',
      rollNumber: student.rollNumber || '—',
      className: student.class,
      section: student.section,
      cells,
      obtainedMarks: obtained,
      totalMarks: total,
      percentage: total ? round((obtained / total) * 100) : 0,
    };
  });
  return { tests, rows, summary: { students: rows.length, tests: tests.length, month: req.query.month || '—', year: Number(req.query.year) || new Date().getFullYear() } };
}

const resultColumns = [
  { header: 'Student', key: 'studentName', width: 1.6 },
  { header: 'Roll', key: 'rollNumber', width: 0.7 },
  { header: 'Class', key: 'className', width: 0.8 },
  { header: 'Test', key: 'testName', width: 1.4 },
  { header: 'Subject', key: 'subject', width: 1.1 },
  { header: 'Marks', key: 'marksObtained', width: 0.7 },
  { header: 'Total', key: 'totalMarks', width: 0.7 },
  { header: '%', key: 'percentage', width: 0.6 },
  { header: 'Grade', key: 'grade', width: 0.6 },
  { header: 'Status', key: 'status', width: 0.8 },
  { header: 'Rank', key: 'rank', width: 0.6 },
];

const marksheetColumns = [
  { header: 'Test', key: 'testName', width: 1.6 },
  { header: 'Subject', key: 'subject', width: 1.2 },
  { header: 'Date', key: 'testDate', width: 1.2, get: (row) => (row.testDate ? new Date(row.testDate).toLocaleDateString() : '—') },
  { header: 'Marks', key: 'marksObtained', width: 0.7 },
  { header: 'Total', key: 'totalMarks', width: 0.7 },
  { header: '%', key: 'percentage', width: 0.6 },
  { header: 'Grade', key: 'grade', width: 0.6 },
  { header: 'Status', key: 'status', width: 0.8 },
  { header: 'Rank', key: 'rank', width: 0.6 },
];

const monthlyColumns = [
  { header: 'Class', key: 'className', width: 1 },
  { header: 'Section', key: 'section', width: 0.8 },
  { header: 'Subject', key: 'subject', width: 1.2 },
  { header: 'Test', key: 'testName', width: 1.5 },
  { header: 'Students', key: 'totalStudents', width: 0.8 },
  { header: 'Passed', key: 'passed', width: 0.7 },
  { header: 'Failed', key: 'failed', width: 0.7 },
  { header: 'Absent', key: 'absent', width: 0.7 },
  { header: 'Average %', key: 'averagePercentage', width: 0.9 },
  { header: 'Pass %', key: 'passPercentage', width: 0.8 },
];

router.get('/tests', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const filter = testFilters({ ...req.query, school: req.user._id });
    const tests = await AcademicTest.find(filter).sort({ testDate: -1 });
    res.json(tests);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/tests', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const parsed = parseTestInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    const test = await AcademicTest.create({ ...parsed.value, school: req.user._id, createdBy: req.user._id, idempotencyKey: clean(req.body?.idempotencyKey) || crypto.randomUUID() });
    res.status(201).json(test);
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate test prevented', duplicate: true });
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/tests/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    res.json(test);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/tests/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    const parsed = parseTestInput({
      ...req.body,
      testDate: req.body?.testDate || test.testDate,
      academicYear: req.body?.academicYear || test.academicYear,
      rankingEnabled: req.body?.rankingEnabled ?? test.rankingEnabled,
      isPublished: req.body?.isPublished ?? test.isPublished,
    });
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    Object.assign(test, parsed.value);
    await test.save();
    await refreshMarksForTest(test);
    res.json(test);
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate test prevented', duplicate: true });
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/tests/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    test.isDeleted = true;
    test.deletedAt = new Date();
    await test.save();
    res.json({ message: 'Test archived' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/tests/:id/marks', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    const students = await Student.find({
      school: req.user._id,
      isDeleted: false,
      status: 'Active',
      class: test.className,
      ...(test.section ? { section: test.section } : {}),
    }).sort({ rollNumber: 1, name: 1 });
    const entries = await MarksEntry.find({ school: req.user._id, test: test._id });
    const byStudent = new Map(entries.map((entry) => [String(entry.student), entry]));
    const rows = students.map((student) => {
      const entry = byStudent.get(String(student._id));
      return {
        student: {
          _id: student._id,
          name: student.name,
          studentId: student.studentId,
          rollNumber: student.rollNumber,
          class: student.class,
          section: student.section,
        },
        marksEntryId: entry?._id || null,
        marksObtained: entry?.marksObtained ?? 0,
        isAbsent: entry?.isAbsent ?? false,
        remarks: entry?.remarks || '',
        percentage: entry?.percentage ?? 0,
        grade: entry?.grade || '',
        status: entry?.status || 'Fail',
        rank: entry?.rank ?? null,
      };
    });
    res.json({ test, rows });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/tests/:id/marks', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    const parsedMarks = parseMarksInput(req.body, test);
    if (parsedMarks.error) return res.status(400).json({ message: parsedMarks.error });
    const student = await Student.findOne({ _id: req.body?.student, school: req.user._id, isDeleted: false });
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const result = await upsertMarks(test, student, parsedMarks.value, req.user._id);
    if (result.duplicate) return res.status(409).json({ message: 'Duplicate marks submission prevented', duplicate: true, record: result.record });
    await refreshMarksForTest(test);
    res.status(201).json(result.entry);
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate marks submission prevented', duplicate: true });
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/tests/:id/marks/bulk', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (!rows.length || rows.length > 500) return res.status(400).json({ message: 'Provide between 1 and 500 marks rows' });
    const ids = rows.map((row) => row.student);
    const students = await Student.find({ _id: { $in: ids }, school: req.user._id, isDeleted: false });
    const byId = new Map(students.map((student) => [String(student._id), student]));
    let saved = 0;
    for (const row of rows) {
      const student = byId.get(String(row.student));
      if (!student) continue;
      const parsed = parseMarksInput(row, test);
      if (parsed.error) continue;
      const result = await upsertMarks(test, student, parsed.value, req.user._id);
      if (!result.duplicate) saved += 1;
    }
    await refreshMarksForTest(test);
    res.status(201).json({ saved, total: rows.length });
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate marks submission prevented', duplicate: true });
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/marks/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const entry = await MarksEntry.findOne({ _id: req.params.id, school: req.user._id });
    if (!entry) return res.status(404).json({ message: 'Marks entry not found' });
    const test = await AcademicTest.findOne({ _id: entry.test, school: req.user._id, isDeleted: false });
    if (!test) return res.status(404).json({ message: 'Test not found' });
    const parsed = parseMarksInput({ ...req.body, idempotencyKey: req.body?.idempotencyKey || entry.idempotencyKey }, test);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    Object.assign(entry, parsed.value, { enteredBy: req.user._id });
    await entry.save();
    await refreshMarksForTest(test);
    res.json(entry);
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate marks submission prevented', duplicate: true });
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/results', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    res.json(await buildResultsData(req));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/monthly', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    res.json(await buildMonthlyData(req));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/marksheet/student/:studentId', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const data = await buildStudentMarksheet(req, res);
    if (!data) return;
    res.json(data);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/marksheet/consolidated', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    res.json(await buildConsolidatedData(req));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/results/xls', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const { rows, summary } = await buildResultsData(req);
    const sheetRows = [resultColumns.map((column) => column.header), ...rows.map((row) => resultColumns.map((column) => (column.get ? column.get(row) : row[column.key])))];
    sendExcel(res, buildExcelXml([{ name: 'Results', rows: sheetRows }, { name: 'Summary', rows: [['Metric', 'Value'], ...Object.entries(summary).map(([key, value]) => [key, value])] }]), academicFileName('test-results', 'xls', req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/results/pdf', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const { rows, summary } = await buildResultsData(req);
    await sendPdf(res, { school, title: 'Test Result Report', subtitle: `${req.query.month || 'All months'} ${req.query.year || ''}`, columns: resultColumns, rows, summary }, academicFileName('test-results', 'pdf', req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/results/print', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const { rows, summary } = await buildResultsData(req);
    sendHtml(res, renderAcademicPrint({ school, title: 'Test Result Report', subtitle: `${req.query.month || 'All months'} ${req.query.year || ''}`, columns: resultColumns, rows, summary }), academicFileName('test-results', 'html', req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/monthly/xls', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const rows = await buildMonthlyData(req);
    const sheetRows = [monthlyColumns.map((column) => column.header), ...rows.map((row) => monthlyColumns.map((column) => row[column.key]))];
    sendExcel(res, buildExcelXml([{ name: 'Monthly Report', rows: sheetRows }]), academicFileName('monthly-academic-report', 'xls', req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/monthly/pdf', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const rows = await buildMonthlyData(req);
    await sendPdf(res, { school, title: 'Monthly Academic Report', subtitle: `${req.query.month || 'All months'} ${req.query.year || ''}`, columns: monthlyColumns, rows, summary: null }, academicFileName('monthly-academic-report', 'pdf', req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/monthly/print', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const rows = await buildMonthlyData(req);
    sendHtml(res, renderAcademicPrint({ school, title: 'Monthly Academic Report', subtitle: `${req.query.month || 'All months'} ${req.query.year || ''}`, columns: monthlyColumns, rows, summary: null }), academicFileName('monthly-academic-report', 'html', req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/marksheet/student/:studentId/xls', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const data = await buildStudentMarksheet(req, res);
    if (!data) return;
    const sheetRows = [marksheetColumns.map((column) => column.header), ...data.rows.map((row) => marksheetColumns.map((column) => (column.get ? column.get(row) : row[column.key])))];
    sendExcel(res, buildExcelXml([{ name: 'Marksheet', rows: [['Student', data.student.name], ['Class', data.student.class], ['Section', data.student.section || ''], []], ...sheetRows }, { name: 'Summary', rows: [['Metric', 'Value'], ...Object.entries(data.summary).map(([key, value]) => [key, value])] }]), academicFileName('student-marksheet', 'xls', data.student.studentId, req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/marksheet/student/:studentId/pdf', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const data = await buildStudentMarksheet(req, res);
    if (!data) return;
    await sendPdf(res, { school, title: 'Student Marksheet', subtitle: `${data.student.name} · ${req.query.month || 'All months'} ${req.query.year || ''}`, columns: marksheetColumns, rows: data.rows, summary: data.summary }, academicFileName('student-marksheet', 'pdf', data.student.studentId, req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/marksheet/student/:studentId/print', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const data = await buildStudentMarksheet(req, res);
    if (!data) return;
    sendHtml(res, renderMarksheetPrint({ school, student: data.student, title: 'Student Marksheet', subtitle: `${req.query.month || 'All months'} ${req.query.year || ''}`, columns: marksheetColumns, rows: data.rows, summary: data.summary }), academicFileName('student-marksheet', 'html', data.student.studentId, req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/marksheet/consolidated/xls', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const { tests, rows } = await buildConsolidatedData(req);
    const columns = [{ header: 'Student', key: 'studentName' }, { header: 'Roll', key: 'rollNumber' }, { header: 'Class', key: 'className' }, { header: 'Section', key: 'section' }, ...tests.map((test) => ({ header: `${test.subject} - ${test.name}`, key: test._id.toString() })), { header: 'Obtained', key: 'obtainedMarks' }, { header: 'Total', key: 'totalMarks' }, { header: '%', key: 'percentage' }];
    const sheetRows = [columns.map((column) => column.header), ...rows.map((row) => columns.map((column) => {
      const cell = row.cells?.find((item) => String(item.testId) === column.key);
      if (cell) return cell.marksObtained === null ? '—' : `${cell.marksObtained}/${cell.totalMarks} (${cell.grade})`;
      return row[column.key] ?? '';
    }))];
    sendExcel(res, buildExcelXml([{ name: 'Consolidated Marksheet', rows: sheetRows }]), academicFileName('consolidated-marksheet', 'xls', req.query.class, req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/marksheet/consolidated/pdf', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const { tests, rows, summary } = await buildConsolidatedData(req);
    const columns = [{ header: 'Student', key: 'studentName', width: 1.5 }, { header: 'Roll', key: 'rollNumber', width: 0.6 }, ...tests.map((test) => ({ header: `${test.subject} ${test.name}`, width: 1, get: (row) => {
      const cell = row.cells?.find((item) => String(item.testId) === String(test._id));
      return cell && cell.marksObtained !== null ? `${cell.marksObtained}/${cell.totalMarks}` : '—';
    } })), { header: 'Total', key: 'obtainedMarks', width: 0.8 }, { header: '%', key: 'percentage', width: 0.6 }];
    await sendPdf(res, { school, title: 'Consolidated Marksheet', subtitle: `${req.query.class || 'All classes'} · ${req.query.month || 'All months'} ${req.query.year || ''}`, columns, rows, summary }, academicFileName('consolidated-marksheet', 'pdf', req.query.class, req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/marksheet/consolidated/print', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const { tests, rows, summary } = await buildConsolidatedData(req);
    const columns = [{ header: 'Student', key: 'studentName' }, { header: 'Roll', key: 'rollNumber' }, ...tests.map((test) => ({ header: `${test.subject} - ${test.name}`, get: (row) => {
      const cell = row.cells?.find((item) => String(item.testId) === String(test._id));
      return cell && cell.marksObtained !== null ? `${cell.marksObtained}/${cell.totalMarks} (${cell.grade})` : '—';
    } })), { header: 'Obtained', key: 'obtainedMarks' }, { header: 'Total', key: 'totalMarks' }, { header: '%', key: 'percentage' }];
    sendHtml(res, renderAcademicPrint({ school, title: 'Consolidated Marksheet', subtitle: `${req.query.class || 'All classes'} · ${req.query.month || 'All months'} ${req.query.year || ''}`, columns, rows, summary }), academicFileName('consolidated-marksheet', 'html', req.query.class, req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
