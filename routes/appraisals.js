const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const Employee = require('../models/Employee');
const Teacher = require('../models/Teacher');
const Appraisal = require('../models/Appraisal');
const School = require('../models/School');
const { generateEmployeeId } = require('../utils/employeeIds');
const {
  DEFAULT_TEACHER_PARAMETERS,
  DEFAULT_EMPLOYEE_PARAMETERS,
  DEFAULT_GRADE_RULES,
  normalizeCriteria,
  normalizeGradeRules,
} = require('../utils/appraisalGrades');
const { normalizeMonth } = require('../utils/http');
const { buildExcelXml, renderAcademicPrint, buildAcademicPdf, academicFileName } = require('../utils/academicExport');

const denySuperadmin = (req, res) => {
  if (req.user.role === 'superadmin') {
    res.status(403).json({ message: 'Not authorized' });
    return true;
  }
  return false;
};
const clean = (value) => String(value ?? '').trim();
const isDuplicateError = (error) => Boolean(error && error.code === 11000);

const getAppraisalConfig = async (schoolId) => {
  const school = await School.findById(schoolId).select('appraisalConfig');
  const config = school?.appraisalConfig || {};
  return {
    teacherCriteria: normalizeCriteria(config.teacherCriteria, DEFAULT_TEACHER_PARAMETERS),
    employeeCriteria: normalizeCriteria(config.employeeCriteria, DEFAULT_EMPLOYEE_PARAMETERS),
    gradeRules: normalizeGradeRules(config.gradeRules),
  };
};

const parseConfigInput = (body) => {
  const teacherCriteria = normalizeCriteria(body?.teacherCriteria, DEFAULT_TEACHER_PARAMETERS);
  const employeeCriteria = normalizeCriteria(body?.employeeCriteria, DEFAULT_EMPLOYEE_PARAMETERS);
  const gradeRules = normalizeGradeRules(body?.gradeRules);
  return {
    teacherCriteria,
    employeeCriteria,
    gradeRules,
    templates: {
      Teacher: teacherCriteria.map((item) => item.name),
      Employee: employeeCriteria.map((item) => item.name),
    },
  };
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

async function ownedEmployee(req, res) {
  const employee = await Employee.findOne({ _id: req.params.id, school: req.user._id });
  if (!employee) {
    res.status(404).json({ message: 'Employee not found' });
    return null;
  }
  return employee;
}

async function ownedAppraisal(req, res) {
  const appraisal = await Appraisal.findOne({ _id: req.params.id, school: req.user._id, isDeleted: false });
  if (!appraisal) {
    res.status(404).json({ message: 'Appraisal not found' });
    return null;
  }
  return appraisal;
}

function parseEmployeeInput(body) {
  const source = body || {};
  const name = clean(source.name);
  const designation = clean(source.designation);
  const phone = clean(source.phone);
  if (!name || !designation || !phone) return { error: 'Name, designation and phone are required' };
  return {
    value: {
      name,
      designation,
      department: clean(source.department),
      phone,
      email: clean(source.email),
      dateOfBirth: source.dateOfBirth ? new Date(source.dateOfBirth) : null,
      joiningDate: source.joiningDate ? new Date(source.joiningDate) : new Date(),
      salary: Number(source.salary) || 0,
      address: clean(source.address),
      emergencyContact: clean(source.emergencyContact),
      qualifications: Array.isArray(source.qualifications) ? source.qualifications.map((item) => ({
        degree: clean(item?.degree),
        institute: clean(item?.institute),
        year: clean(item?.year),
        notes: clean(item?.notes),
      })).filter((item) => item.degree || item.institute) : [],
      notes: clean(source.notes),
    },
  };
}

function parseAppraisalInput(body) {
  const source = body || {};
  const personType = source.personType === 'Teacher' ? 'Teacher' : 'Employee';
  const parameters = Array.isArray(source.parameters) ? source.parameters.map((item) => ({
    name: clean(item?.name),
    rating: Number(item?.rating),
    weight: Number(item?.weight ?? 1),
    remarks: clean(item?.remarks),
  })).filter((item) => item.name) : [];
  if (!parameters.length) return { error: 'Add at least one evaluation parameter' };
  if (parameters.some((item) => !Number.isFinite(item.rating) || item.rating < 1 || item.rating > 5)) return { error: 'Ratings must be between 1 and 5' };
  if (parameters.some((item) => !Number.isFinite(item.weight) || item.weight <= 0)) return { error: 'Weights must be greater than zero' };
  const evaluationDate = source.evaluationDate ? new Date(source.evaluationDate) : new Date();
  if (Number.isNaN(evaluationDate.getTime())) return { error: 'Invalid evaluation date' };
  return {
    value: {
      personType,
      personModel: personType,
      evaluationType: personType === 'Teacher' ? 'Teacher Performance' : 'Employee Performance',
      period: clean(source.period) || 'Quarterly',
      evaluationDate,
      evaluatorName: clean(source.evaluatorName),
      evaluatorRole: clean(source.evaluatorRole) || 'Management',
      parameters,
      remarks: clean(source.remarks),
      strengths: clean(source.strengths),
      improvements: clean(source.improvements),
      goals: clean(source.goals),
      status: source.status === 'Draft' ? 'Draft' : 'Final',
    },
  };
}

async function personDetails(req, personType, personId) {
  const id = clean(personId);
  if (!id) return { error: 'Person is required' };
  const Model = personType === 'Teacher' ? Teacher : Employee;
  const doc = await Model.findOne({ _id: id, school: req.user._id });
  if (!doc) return { error: `${personType} not found` };
  return { doc };
}

function personSnapshot(personType, doc) {
  if (personType === 'Teacher') {
    return {
      personName: doc.name || '',
      personCode: doc.teacherId || '',
      designation: 'Teacher',
      department: (doc.assignedSubjects?.length ? doc.assignedSubjects : doc.subjects || []).join(', '),
    };
  }
  return {
    personName: doc.name || '',
    personCode: doc.employeeId || '',
    designation: doc.designation || '',
    department: doc.department || '',
  };
}

function appraisalFilter(query) {
  const filter = { school: query.school, isDeleted: false };
  if (query.personType) filter.personType = query.personType;
  if (query.personId) filter.person = query.personId;
  if (query.evaluationType) filter.evaluationType = query.evaluationType;
  if (query.status) filter.status = query.status;
  if (query.year) filter.year = Number(query.year);
  if (query.month) filter.month = normalizeMonth(query.month);
  return filter;
}

const reportColumns = [
  { header: 'Date', key: 'evaluationDate', width: 0.9, get: (row) => (row.evaluationDate ? new Date(row.evaluationDate).toLocaleDateString() : '—') },
  { header: 'Period', key: 'period', width: 0.8 },
  { header: 'Score', key: 'score', width: 0.6 },
  { header: '%', key: 'percentage', width: 0.5 },
  { header: 'Grade', key: 'grade', width: 0.9 },
  { header: 'Status', key: 'status', width: 0.7 },
  { header: 'Evaluator', key: 'evaluatorName', width: 1.1 },
  { header: 'Remarks', key: 'remarks', width: 2 },
];

async function buildAppraisalReport(req) {
  const personType = req.params.personType === 'Teacher' ? 'Teacher' : 'Employee';
  const person = await personDetails(req, personType, req.params.personId);
  if (person.error) return { error: person.error };
  const appraisals = await Appraisal.find({ school: req.user._id, personType, person: person.doc._id, isDeleted: false }).sort({ evaluationDate: -1 });
  const rows = appraisals.map((item) => ({
    appraisalId: item._id,
    evaluationDate: item.evaluationDate,
    period: item.period,
    score: item.score,
    percentage: item.percentage,
    grade: item.grade,
    status: item.status,
    evaluatorName: item.evaluatorName,
    remarks: item.remarks,
    evaluationType: item.evaluationType,
  }));
  const averagePercentage = rows.length ? Math.round(rows.reduce((sum, row) => sum + Number(row.percentage || 0), 0) / rows.length * 100) / 100 : 0;
  const summary = {
    evaluations: rows.length,
    latestGrade: rows[0]?.grade || '—',
    latestScore: rows[0]?.score || 0,
    averagePercentage,
    draft: rows.filter((row) => row.status === 'Draft').length,
  };
  return {
    person: person.doc,
    personType,
    snapshot: personSnapshot(personType, person.doc),
    appraisals,
    rows,
    summary,
  };
}

router.get('/config', protect, requireSchoolAccess, async (req, res) => {
  try {
    res.json(await getAppraisalConfig(req.user._id));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/config', protect, requireSchoolAccess, async (req, res) => {
  try {
    const config = parseConfigInput(req.body);
    const school = await School.findById(req.user._id);
    if (!school) return res.status(404).json({ message: 'School not found' });
    school.appraisalConfig = {
      teacherCriteria: config.teacherCriteria,
      employeeCriteria: config.employeeCriteria,
      gradeRules: config.gradeRules,
    };
    await school.save();
    res.json(config);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/templates', protect, requireSchoolAccess, async (req, res) => {
  try {
    const config = await getAppraisalConfig(req.user._id);
    res.json({
      Teacher: config.teacherCriteria.map((item) => item.name),
      Employee: config.employeeCriteria.map((item) => item.name),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/employees', protect, requireSchoolAccess, async (req, res) => {
  try {
    const filter = { school: req.user._id, isDeleted: req.query.archived === 'true' };
    if (req.query.department) filter.department = req.query.department;
    const term = clean(req.query.search).toLowerCase();
    const employees = await Employee.find(filter).sort({ createdAt: -1 });
    res.json(term ? employees.filter((employee) => `${employee.name} ${employee.employeeId} ${employee.designation} ${employee.department}`.toLowerCase().includes(term)) : employees);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

const findDuplicateTeacher = async (schoolId, value, body = {}) => {
  const clauses = [];
  if (value.phone) clauses.push({ phone: value.phone });
  if (value.email) clauses.push({ email: value.email });
  if (value.name && /teacher/i.test(value.designation)) clauses.push({ name: value.name });
  if (clean(body.linkedTeacherId)) clauses.push({ _id: clean(body.linkedTeacherId) });
  if (!clauses.length) return null;
  return Teacher.findOne({ school: schoolId, isDeleted: false, $or: clauses }).select('name teacherId phone email');
};

router.post('/employees', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const parsed = parseEmployeeInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    const duplicateTeacher = await findDuplicateTeacher(req.user._id, parsed.value, req.body);
    if (duplicateTeacher) {
      return res.status(409).json({
        message: `${duplicateTeacher.name} (${duplicateTeacher.teacherId}) is already a teacher. Evaluate the existing teacher record instead.`,
        duplicateTeacher: true,
      });
    }
    const employee = await Employee.create({
      ...parsed.value,
      employeeId: clean(req.body?.employeeId) || await generateEmployeeId(req.user._id),
      school: req.user._id,
      idempotencyKey: clean(req.body?.idempotencyKey) || crypto.randomUUID(),
      statusHistory: [{ action: 'Joined', reason: 'Employee record created', date: new Date() }],
    });
    res.status(201).json(employee);
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate employee prevented', duplicate: true });
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/employees/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    const employee = await ownedEmployee(req, res);
    if (!employee) return;
    res.json(employee);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/employees/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const employee = await ownedEmployee(req, res);
    if (!employee) return;
    const parsed = parseEmployeeInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    const duplicateTeacher = await findDuplicateTeacher(req.user._id, parsed.value, req.body);
    if (duplicateTeacher && String(duplicateTeacher._id) !== String(employee._id)) {
      return res.status(409).json({
        message: `${duplicateTeacher.name} (${duplicateTeacher.teacherId}) is already a teacher. Evaluate the existing teacher record instead.`,
        duplicateTeacher: true,
      });
    }
    Object.assign(employee, parsed.value);
    employee.statusHistory.push({ action: 'Updated', reason: clean(req.body?.changeReason) || 'Employee record updated', date: new Date() });
    await employee.save();
    res.json(employee);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/employees/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const employee = await ownedEmployee(req, res);
    if (!employee) return;
    employee.isDeleted = true;
    employee.deletedAt = new Date();
    employee.status = 'Archived';
    employee.statusHistory.push({ action: 'Archived', reason: clean(req.body?.reason) || 'Employee archived', date: new Date() });
    await employee.save();
    res.json({ message: 'Employee archived' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/employees/:id/restore', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const employee = await ownedEmployee(req, res);
    if (!employee) return;
    employee.isDeleted = false;
    employee.deletedAt = null;
    employee.status = 'Active';
    employee.statusHistory.push({ action: 'Restored', reason: clean(req.body?.reason) || 'Employee restored', date: new Date() });
    await employee.save();
    res.json(employee);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/appraisals', protect, requireSchoolAccess, async (req, res) => {
  try {
    const term = clean(req.query.search).toLowerCase();
    const appraisals = await Appraisal.find(appraisalFilter({ ...req.query, school: req.user._id })).sort({ evaluationDate: -1 });
    res.json(term ? appraisals.filter((item) => `${item.personName} ${item.personCode} ${item.designation} ${item.remarks}`.toLowerCase().includes(term)) : appraisals);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/appraisals', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const parsed = parseAppraisalInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    const personId = clean(req.body?.personId || req.body?.person);
    const person = await personDetails(req, parsed.value.personType, personId);
    if (person.error) return res.status(404).json({ message: person.error });
    const config = await getAppraisalConfig(req.user._id);
    const appraisal = await Appraisal.create({
      ...parsed.value,
      person: person.doc._id,
      ...personSnapshot(parsed.value.personType, person.doc),
      school: req.user._id,
      gradeRules: config.gradeRules,
      evaluatedBy: String(req.account._id || ''),
      evaluatorName: clean(parsed.value.evaluatorName) || clean(req.account.adminName) || 'School Admin',
      idempotencyKey: clean(req.body?.idempotencyKey) || crypto.randomUUID(),
    });
    res.status(201).json(appraisal);
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate appraisal prevented', duplicate: true });
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/appraisals/history/:personType/:personId', protect, requireSchoolAccess, async (req, res) => {
  try {
    const personType = req.params.personType === 'Teacher' ? 'Teacher' : 'Employee';
    const appraisals = await Appraisal.find({ school: req.user._id, personType, person: req.params.personId, isDeleted: false }).sort({ evaluationDate: -1 });
    res.json(appraisals);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/appraisals/report/:personType/:personId', protect, requireSchoolAccess, async (req, res) => {
  try {
    const report = await buildAppraisalReport(req);
    if (report.error) return res.status(404).json({ message: report.error });
    res.json(report);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/appraisals/report/:personType/:personId/xls', protect, requireSchoolAccess, async (req, res) => {
  try {
    const report = await buildAppraisalReport(req);
    if (report.error) return res.status(404).json({ message: report.error });
    const rows = [reportColumns.map((column) => column.header), ...report.rows.map((row) => reportColumns.map((column) => (column.get ? column.get(row) : row[column.key])))];
    const details = [
      ['Employee', report.snapshot.personName],
      ['Code', report.snapshot.personCode],
      ['Designation', report.snapshot.designation],
      ['Department', report.snapshot.department],
      ['Evaluations', report.summary.evaluations],
      ['Average %', report.summary.averagePercentage],
    ];
    sendExcel(res, buildExcelXml([{ name: 'Summary', rows: details }, { name: 'Evaluation History', rows }]), academicFileName('appraisal-report', 'xls', report.snapshot.personCode));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/appraisals/report/:personType/:personId/pdf', protect, requireSchoolAccess, async (req, res) => {
  try {
    const report = await buildAppraisalReport(req);
    if (report.error) return res.status(404).json({ message: report.error });
    const school = await School.findById(req.user._id).select('schoolName');
    await sendPdf(res, {
      school,
      title: `${report.personType} Appraisal Report`,
      subtitle: `${report.snapshot.personName} · ${report.snapshot.personCode} · ${report.snapshot.designation}`,
      columns: reportColumns,
      rows: report.rows,
      summary: report.summary,
    }, academicFileName('appraisal-report', 'pdf', report.snapshot.personCode));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/appraisals/report/:personType/:personId/print', protect, requireSchoolAccess, async (req, res) => {
  try {
    const report = await buildAppraisalReport(req);
    if (report.error) return res.status(404).json({ message: report.error });
    const school = await School.findById(req.user._id).select('schoolName');
    sendHtml(res, renderAcademicPrint({
      school,
      title: `${report.personType} Appraisal Report`,
      subtitle: `${report.snapshot.personName} · ${report.snapshot.personCode} · ${report.snapshot.designation}`,
      columns: reportColumns,
      rows: report.rows,
      summary: report.summary,
    }), academicFileName('appraisal-report', 'html', report.snapshot.personCode));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/appraisals/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    const appraisal = await ownedAppraisal(req, res);
    if (!appraisal) return;
    res.json(appraisal);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/appraisals/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const appraisal = await ownedAppraisal(req, res);
    if (!appraisal) return;
    const parsed = parseAppraisalInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    const personId = clean(req.body?.personId || req.body?.person || appraisal.person);
    const person = await personDetails(req, parsed.value.personType, personId);
    if (person.error) return res.status(404).json({ message: person.error });
    const config = await getAppraisalConfig(req.user._id);
    Object.assign(appraisal, parsed.value, { person: person.doc._id }, personSnapshot(parsed.value.personType, person.doc), {
      gradeRules: config.gradeRules,
      evaluatedBy: String(req.account._id || ''),
    });
    await appraisal.save();
    res.json(appraisal);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/appraisals/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const appraisal = await ownedAppraisal(req, res);
    if (!appraisal) return;
    appraisal.isDeleted = true;
    appraisal.deletedAt = new Date();
    await appraisal.save();
    res.json({ message: 'Appraisal archived' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
