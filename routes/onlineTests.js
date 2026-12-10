const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const OnlineTest = require('../models/OnlineTest');
const OnlineAttempt = require('../models/OnlineAttempt');
const Student = require('../models/Student');
const School = require('../models/School');
const { normalizeMonth } = require('../utils/http');
const { evaluateOnlineAttempt, sanitizeQuestions } = require('../utils/onlineGrading');
const {
  buildExcelXml,
  renderAcademicPrint,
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
  const test = await OnlineTest.findOne({ _id: req.params.id, school: req.user._id, isDeleted: false });
  if (!test) {
    res.status(404).json({ message: 'Online test not found' });
    return null;
  }
  return test;
}

function parseTestInput(body) {
  const source = body || {};
  const title = clean(source.title);
  const subject = clean(source.subject);
  const className = clean(source.className || source.class);
  const durationMinutes = Number(source.durationMinutes);
  const passingMarks = Number(source.passingMarks);
  if (!title || !subject || !className) return { error: 'Title, subject and class are required' };
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) return { error: 'Duration must be greater than zero' };
  if (!Number.isFinite(passingMarks) || passingMarks < 0) return { error: 'Passing marks must be zero or more' };
  return {
    value: {
      title,
      subject,
      className,
      section: clean(source.section),
      academicYear: clean(source.academicYear) || String(new Date().getFullYear()),
      description: clean(source.description),
      durationMinutes,
      passingMarks,
      allowRetake: Boolean(source.allowRetake),
      isPublished: source.isPublished === undefined ? false : Boolean(source.isPublished),
      startsAt: source.startsAt ? new Date(source.startsAt) : null,
      endsAt: source.endsAt ? new Date(source.endsAt) : null,
    },
  };
}

function parseQuestionInput(body) {
  const source = body || {};
  const type = source.type === 'manual' ? 'manual' : 'mcq';
  const prompt = clean(source.prompt);
  const marks = Number(source.marks);
  if (!prompt) return { error: 'Question prompt is required' };
  if (!Number.isFinite(marks) || marks < 0) return { error: 'Marks must be zero or more' };
  if (type === 'manual') {
    return { value: { type, prompt, options: [], correctOption: -1, marks, explanation: clean(source.explanation), note: clean(source.note) } };
  }
  const options = Array.isArray(source.options) ? source.options.map(clean).filter(Boolean) : [];
  if (options.length < 2) return { error: 'MCQ questions need at least two options' };
  const correctOption = Number(source.correctOption);
  if (!Number.isInteger(correctOption) || correctOption < 0 || correctOption >= options.length) return { error: 'Select a valid correct option' };
  return { value: { type, prompt, options, correctOption, marks, explanation: clean(source.explanation), note: '' } };
}

function attemptFilters(query) {
  const filter = { school: query.school };
  if (query.test) filter.test = query.test;
  if (query.class) filter['student.class'] = query.class;
  if (query.section) filter['student.section'] = query.section;
  if (query.month) filter.month = normalizeMonth(query.month);
  if (query.year) filter.year = Number(query.year);
  return filter;
}

function buildCharts(rows) {
  const statuses = ['Pass', 'Fail'].map((label) => ({ label, value: rows.filter((row) => row.status === label).length }));
  const gradeMap = new Map();
  rows.forEach((row) => gradeMap.set(row.grade, (gradeMap.get(row.grade) || 0) + 1));
  const grades = Array.from(gradeMap.entries()).map(([label, value]) => ({ label, value })).sort((a, b) => String(a.label).localeCompare(String(b.label)));
  return { donut: statuses, pie: grades };
}

async function buildResultData(req) {
  const attempts = await OnlineAttempt.find(attemptFilters({ ...req.query, school: req.user._id }))
    .populate('student', 'name studentId rollNumber class section')
    .populate('test', 'title subject className section')
    .sort({ submittedAt: -1 });
  const term = clean(req.query.search).toLowerCase();
  const rows = attempts.filter((attempt) => {
    if (!term) return true;
    return `${attempt.student?.name || ''} ${attempt.student?.studentId || ''} ${attempt.test?.title || ''} ${attempt.test?.subject || ''}`.toLowerCase().includes(term);
  }).map((attempt) => ({
    studentId: attempt.student?._id,
    studentName: attempt.student?.name || '—',
    studentCode: attempt.student?.studentId || '—',
    rollNumber: attempt.student?.rollNumber || '—',
    className: attempt.student?.class || attempt.test?.className || '—',
    section: attempt.student?.section || attempt.test?.section || '',
    testTitle: attempt.test?.title || '—',
    subject: attempt.test?.subject || '—',
    attemptNumber: attempt.attemptNumber,
    correctAnswers: attempt.correctAnswers,
    attemptedQuestions: attempt.attemptedQuestions,
    manualExcluded: attempt.manualExcluded,
    obtainedMarks: attempt.obtainedMarks,
    totalMarks: attempt.totalMarks,
    percentage: attempt.percentage,
    grade: attempt.grade,
    status: attempt.status,
    submittedAt: attempt.submittedAt,
    durationSeconds: attempt.durationSeconds,
  }));
  const passed = rows.filter((row) => row.status === 'Pass').length;
  const summary = {
    attempts: rows.length,
    students: new Set(rows.map((row) => row.studentId)).size,
    passed,
    failed: rows.filter((row) => row.status === 'Fail').length,
    averagePercentage: rows.length ? Math.round(rows.reduce((acc, row) => acc + Number(row.percentage || 0), 0) / rows.length * 100) / 100 : 0,
  };
  return { rows, summary, charts: buildCharts(rows) };
}

const resultColumns = [
  { header: 'Student', key: 'studentName', width: 1.5 },
  { header: 'Roll', key: 'rollNumber', width: 0.6 },
  { header: 'Class', key: 'className', width: 0.8 },
  { header: 'Test', key: 'testTitle', width: 1.4 },
  { header: 'Subject', key: 'subject', width: 1 },
  { header: 'Obtained', key: 'obtainedMarks', width: 0.8 },
  { header: 'Total', key: 'totalMarks', width: 0.7 },
  { header: '%', key: 'percentage', width: 0.6 },
  { header: 'Grade', key: 'grade', width: 0.6 },
  { header: 'Status', key: 'status', width: 0.8 },
  { header: 'Date', key: 'submittedAt', width: 1.1, get: (row) => (row.submittedAt ? new Date(row.submittedAt).toLocaleDateString() : '—') },
];

router.get('/tests', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const filter = { school: req.user._id, isDeleted: false };
    if (req.query.class) filter.className = req.query.class;
    if (req.query.section) filter.section = req.query.section;
    if (req.query.subject) filter.subject = req.query.subject;
    const term = clean(req.query.search).toLowerCase();
    const tests = await OnlineTest.find(filter).sort({ createdAt: -1 });
    res.json(term ? tests.filter((test) => `${test.title} ${test.subject} ${test.className}`.toLowerCase().includes(term)) : tests);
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
    const questions = Array.isArray(req.body?.questions) ? req.body.questions : [];
    const parsedQuestions = [];
    for (const question of questions) {
      const result = parseQuestionInput(question);
      if (result.error) return res.status(400).json({ message: result.error });
      parsedQuestions.push(result.value);
    }
    const test = await OnlineTest.create({
      ...parsed.value,
      questions: parsedQuestions,
      school: req.user._id,
      createdBy: req.user._id,
      idempotencyKey: clean(req.body?.idempotencyKey) || crypto.randomUUID(),
    });
    res.status(201).json(test);
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate online test prevented', duplicate: true });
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
    const parsed = parseTestInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    Object.assign(test, parsed.value);
    await test.save();
    res.json(test);
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate online test prevented', duplicate: true });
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
    res.json({ message: 'Online test archived' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/tests/:id/questions', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    res.json(test.questions);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/tests/:id/questions', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    const parsed = parseQuestionInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    test.questions.push(parsed.value);
    await test.save();
    res.status(201).json(test.questions[test.questions.length - 1]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/tests/:id/questions/:questionId', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    const question = test.questions.id(req.params.questionId);
    if (!question) return res.status(404).json({ message: 'Question not found' });
    const parsed = parseQuestionInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    Object.assign(question, parsed.value);
    await test.save();
    res.json(question);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/tests/:id/questions/:questionId', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    const question = test.questions.id(req.params.questionId);
    if (!question) return res.status(404).json({ message: 'Question not found' });
    question.deleteOne();
    await test.save();
    res.json({ message: 'Question removed' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/tests/:id/take', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    res.json({
      test: {
        _id: test._id,
        title: test.title,
        subject: test.subject,
        className: test.className,
        section: test.section,
        durationMinutes: test.durationMinutes,
        totalMarks: test.totalMarks,
        passingMarks: test.passingMarks,
        allowRetake: test.allowRetake,
      },
      questions: sanitizeQuestions(test),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

async function enrollmentPayload(test) {
  const students = await Student.find({ _id: { $in: test.enrolledStudents }, school: test.school, isDeleted: false }).sort({ rollNumber: 1, name: 1 });
  const attempts = await OnlineAttempt.find({ school: test.school, test: test._id }).sort({ attemptNumber: -1 });
  const latest = new Map();
  attempts.forEach((attempt) => {
    const key = String(attempt.student);
    if (!latest.has(key)) latest.set(key, attempt);
  });
  return students.map((student) => ({
    ...student.toObject({ versionKey: false }),
    attempt: latest.get(String(student._id)) || null,
  }));
}

router.get('/tests/:id/enrollments', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    res.json(await enrollmentPayload(test));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/tests/:id/enrollments', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    const ids = new Set((Array.isArray(req.body?.students) ? req.body.students : []).map(String));
    if (req.body?.enrollClass) {
      const classStudents = await Student.find({
        school: req.user._id,
        isDeleted: false,
        status: 'Active',
        class: test.className,
        ...(test.section ? { section: test.section } : {}),
      }).select('_id');
      classStudents.forEach((student) => ids.add(String(student._id)));
    }
    if (ids.size) {
      const valid = await Student.find({ _id: { $in: Array.from(ids) }, school: req.user._id, isDeleted: false }).select('_id');
      test.enrolledStudents = Array.from(new Set([...test.enrolledStudents.map(String), ...valid.map((student) => String(student._id))]));
      await test.save();
    }
    res.json(await enrollmentPayload(test));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/tests/:id/enrollments/:studentId', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    test.enrolledStudents = test.enrolledStudents.filter((id) => String(id) !== req.params.studentId);
    await test.save();
    res.json(await enrollmentPayload(test));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/tests/:id/attempts', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    const attempts = await OnlineAttempt.find({ school: req.user._id, test: test._id })
      .populate('student', 'name studentId rollNumber class section')
      .sort({ submittedAt: -1 });
    res.json(attempts);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/attempts/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const attempt = await OnlineAttempt.findOne({ _id: req.params.id, school: req.user._id })
      .populate('student', 'name studentId rollNumber class section')
      .populate('test', 'title subject className section');
    if (!attempt) return res.status(404).json({ message: 'Attempt not found' });
    res.json(attempt);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/tests/:id/attempts', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const test = await ownedTest(req, res);
    if (!test) return;
    const studentId = clean(req.body?.student);
    if (!test.enrolledStudents.some((id) => String(id) === studentId)) {
      return res.status(400).json({ message: 'Student is not enrolled in this test' });
    }
    const student = await Student.findOne({ _id: studentId, school: req.user._id, isDeleted: false });
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
    if (!answers.length) return res.status(400).json({ message: 'Submit at least one answer' });
    const idempotencyKey = clean(req.body?.idempotencyKey) || crypto.randomUUID();
    const duplicate = await OnlineAttempt.findOne({ school: req.user._id, idempotencyKey });
    if (duplicate) return res.status(409).json({ message: 'Duplicate attempt prevented', duplicate: true, record: duplicate });
    const existing = await OnlineAttempt.find({ school: req.user._id, test: test._id, student: student._id });
    if (existing.length && !test.allowRetake) {
      return res.status(409).json({ message: 'Student has already attempted this test', duplicate: true, record: existing[0] });
    }
    const result = evaluateOnlineAttempt(test, answers);
    const attemptNumber = existing.length ? Math.max(...existing.map((item) => item.attemptNumber || 1)) + 1 : 1;
    const attempt = await OnlineAttempt.create({
      school: req.user._id,
      test: test._id,
      student: student._id,
      attemptNumber,
      answers: result.answers,
      obtainedMarks: result.obtainedMarks,
      totalMarks: result.totalMarks,
      percentage: result.percentage,
      grade: result.grade,
      status: result.status,
      correctAnswers: result.correctAnswers,
      attemptedQuestions: result.attemptedQuestions,
      manualExcluded: result.manualExcluded,
      startedAt: req.body?.startedAt ? new Date(req.body.startedAt) : new Date(),
      submittedAt: new Date(),
      durationSeconds: Number(req.body?.durationSeconds) || 0,
      idempotencyKey,
    });
    res.status(201).json(attempt);
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate attempt prevented', duplicate: true });
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/results', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    res.json(await buildResultData(req));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/results/charts', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const data = await buildResultData(req);
    res.json(data.charts);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/results/xls', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const { rows, summary } = await buildResultData(req);
    const sheetRows = [resultColumns.map((column) => column.header), ...rows.map((row) => resultColumns.map((column) => (column.get ? column.get(row) : row[column.key])))];
    sendExcel(res, buildExcelXml([{ name: 'Online Test Results', rows: sheetRows }, { name: 'Summary', rows: [['Metric', 'Value'], ...Object.entries(summary).map(([key, value]) => [key, value])] }]), academicFileName('online-test-results', 'xls', req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/results/pdf', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const { rows, summary } = await buildResultData(req);
    await sendPdf(res, { school, title: 'Online Test Result Report', subtitle: `${req.query.month || 'All months'} ${req.query.year || ''}`, columns: resultColumns, rows, summary }, academicFileName('online-test-results', 'pdf', req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/results/print', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const school = await School.findById(req.user._id).select('schoolName');
    const { rows, summary } = await buildResultData(req);
    sendHtml(res, renderAcademicPrint({ school, title: 'Online Test Result Report', subtitle: `${req.query.month || 'All months'} ${req.query.year || ''}`, columns: resultColumns, rows, summary }), academicFileName('online-test-results', 'html', req.query.month, req.query.year));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
