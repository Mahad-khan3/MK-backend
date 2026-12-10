const express = require('express');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const Teacher = require('../models/Teacher');
const SalaryHistory = require('../models/SalaryHistory');
const School = require('../models/School');
const ClassConfig = require('../models/ClassConfig');
const Appraisal = require('../models/Appraisal');
const TimetableAssignment = require('../models/TimetableAssignment');
const { periodOrder } = require('../utils/timetable');
const { pickFields, MONTHS, normalizeMonth } = require('../utils/http');

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const paginationFrom = (query) => {
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 25, 1), 100);
  return { page, limit, skip: (page - 1) * limit };
};

const setPaginationHeaders = (res, total, page, limit) => {
  res.setHeader('X-Total-Count', String(total));
  res.setHeader('X-Page', String(page));
  res.setHeader('X-Limit', String(limit));
  res.setHeader('X-Total-Pages', String(Math.max(Math.ceil(total / limit), 1)));
};

const paginateQuery = (query, skip, limit) => {
  if (skip > 0 && typeof query.skip === 'function') query = query.skip(skip);
  if (typeof query.limit === 'function') query = query.limit(limit);
  return query;
};
const { DEFAULT_CLASSES, DEFAULT_SUBJECTS, generateTeacherId, previewTeacherId } = require('../utils/teacherIds');
const { renderTeacherProfile, renderMonthlyReport, teacherFileName, schoolView } = require('../utils/teacherPrint');

const editableFields = [
  'name', 'fatherName', 'phone', 'gender', 'salary', 'joiningDate',
  'email', 'address', 'emergencyContact', 'photo', 'experience', 'notes',
];

const denySuperadmin = (req, res) => {
  if (req.user.role === 'superadmin') {
    res.status(403).json({ message: 'Not authorized' });
    return true;
  }
  return false;
};

const schoolIdOf = (doc) => String(doc?.school?._id || doc?.school || '');

const owns = (doc, req) => req.user.role === 'superadmin' || schoolIdOf(doc) === String(req.user._id);

const isAdmin = (req) => req.accountType === 'school' && req.user.role === 'school_admin';

const canAccessTeacher = (doc, req) => isAdmin(req) && owns(doc, req);

const asArray = (value) => {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(',').map((item) => item.trim()).filter(Boolean);
  return [];
};

const validPhoto = (photo) => {
  if (!photo) return true;
  return typeof photo === 'string' && (/^data:image\//.test(photo) || /^https?:\/\//.test(photo));
};

const normalizeQualifications = (value) => {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({
      degree: String(row.degree ?? '').trim(),
      institute: String(row.institute ?? '').trim(),
      year: String(row.year ?? '').trim(),
      result: String(row.result ?? '').trim(),
      notes: String(row.notes ?? '').trim(),
    }))
    .filter((row) => Object.values(row).some(Boolean));
};

const normalizeSalaryDetails = (value) => {
  const source = value && typeof value === 'object' ? value : {};
  return {
    bankName: String(source.bankName ?? '').trim(),
    accountNumber: String(source.accountNumber ?? '').trim(),
    ifsc: String(source.ifsc ?? '').trim(),
    branchCode: String(source.branchCode ?? '').trim(),
    paymentMethod: String(source.paymentMethod ?? '').trim(),
    allowances: Number(source.allowances) || 0,
    deductions: Number(source.deductions) || 0,
    notes: String(source.notes ?? '').trim(),
  };
};

const sendHtml = (res, html, filename) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.send(html);
};

async function backfillIdentifiers(teachers) {
  const changed = [];
  for (const teacher of teachers) {
    const schoolId = schoolIdOf(teacher) || String(teacher.school);
    let dirty = false;
    if (!teacher.teacherId && schoolId) {
      teacher.teacherId = await generateTeacherId(schoolId, teacher.joiningDate ? new Date(teacher.joiningDate).getFullYear() : new Date().getFullYear());
      dirty = true;
    }
    const subjects = asArray(teacher.subjects);
    if (subjects.length && !(teacher.assignedSubjects || []).length) {
      teacher.assignedSubjects = subjects;
      dirty = true;
    }
    if (dirty) changed.push(teacher);
  }
  if (changed.length) await Promise.all(changed.map((teacher) => teacher.save({ validateBeforeSave: false })));
}

function buildReport(teacher, salaryHistory, monthInput, yearInput) {
  const selectedMonth = normalizeMonth(monthInput, MONTHS[new Date().getMonth()]);
  const selectedYear = Number(yearInput) || new Date().getFullYear();
  const rows = [...salaryHistory].sort((a, b) => (b.year - a.year) || ((b.monthIndex || MONTHS.indexOf(b.month)) - (a.monthIndex || MONTHS.indexOf(a.month))));
  const totals = rows.reduce((acc, row) => ({
    totalMonthlySalary: acc.totalMonthlySalary + (Number(row.monthlySalary) || 0),
    totalPaid: acc.totalPaid + (Number(row.paidAmount) || 0),
    totalDue: acc.totalDue + (Number(row.remainingAmount) || 0),
  }), { totalMonthlySalary: 0, totalPaid: 0, totalDue: 0 });
  const current = rows.find((row) => row.month === selectedMonth && row.year === selectedYear);
  const currentMonthStatus = current || {
    month: selectedMonth,
    year: selectedYear,
    monthlySalary: teacher.salary,
    paidAmount: 0,
    remainingAmount: teacher.salary,
    paymentStatus: 'Unpaid',
  };
  return { rows, totals, selectedMonth, selectedYear, currentMonthStatus };
}

router.get('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    const { archived, status, class: className, subject, gender, search } = req.query;
    const query = { isDeleted: archived === 'true' };
    if (req.user.role !== 'superadmin') query.school = req.user._id;
    if (status) query.status = status;
    if (gender) query.gender = gender;
    if (className) query.assignedClasses = className;
    if (subject) query.assignedSubjects = subject;
    if (search) {
      const term = String(search).trim();
      query.$or = ['name', 'fatherName', 'phone', 'email', 'teacherId', 'subjects', 'assignedSubjects', 'assignedClasses']
        .map((field) => ({ [field]: { $regex: term, $options: 'i' } }));
    }

    const { page, limit, skip } = paginationFrom(req.query);
    const [total, teachers] = await Promise.all([
      Teacher.countDocuments(query),
      paginateQuery(
        Teacher.find(query)
          .populate('school', 'schoolName')
          .sort({ createdAt: -1 }),
        skip,
        limit,
      ),
    ]);
    await backfillIdentifiers(teachers);
    setPaginationHeaders(res, total, page, limit);
    res.json(teachers);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/stats', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const [summary, archivedCount] = await Promise.all([
      Teacher.aggregate([
        { $match: { school: req.user._id, isDeleted: false } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            active: { $sum: { $cond: [{ $eq: ['$status', 'Active'] }, 1, 0] } },
          },
        },
      ]),
      Teacher.countDocuments({ school: req.user._id, isDeleted: true }),
    ]);
    const row = summary[0] || {};
    res.json({ total: row.total || 0, active: row.active || 0, archived: archivedCount });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/meta', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const year = Number(req.query.year) || new Date().getFullYear();
    const [configs, teachers] = await Promise.all([
      ClassConfig.find({ school: req.user._id, isActive: true }).sort({ createdAt: 1 }),
      Teacher.find({ school: req.user._id }).select('subjects assignedSubjects assignedClasses'),
    ]);
    const configClasses = configs.map((config) => config.name);
    const existingClasses = teachers.flatMap((teacher) => asArray(teacher.assignedClasses));
    const existingSubjects = teachers.flatMap((teacher) => [...asArray(teacher.subjects), ...asArray(teacher.assignedSubjects)]);
    res.json({
      classes: Array.from(new Set([...DEFAULT_CLASSES, ...configClasses, ...existingClasses])),
      subjects: Array.from(new Set([...DEFAULT_SUBJECTS, ...existingSubjects])),
      nextTeacherId: await previewTeacherId(req.user._id, year),
      currentYear: new Date().getFullYear(),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const body = req.body || {};
    if (!validPhoto(body.photo)) return res.status(400).json({ message: 'Invalid profile photo format' });

    const cleanName = String(body.name || '').trim();
    const cleanFatherName = String(body.fatherName || '').trim();
    const cleanPhone = String(body.phone || '').trim();
    const cleanEmail = String(body.email || '').toLowerCase().trim();
    if (!cleanName || !cleanFatherName || !cleanPhone) {
      return res.status(400).json({ message: 'Teacher name, father name and contact number are required' });
    }
    if (!Number.isFinite(Number(body.salary)) || Number(body.salary) < 0) {
      return res.status(400).json({ message: 'Monthly salary must be a valid amount' });
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ message: 'Enter a valid email address' });
    }

    const duplicate = await Teacher.findOne({
      school: req.user._id,
      isDeleted: false,
      $or: [{
        name: new RegExp(`^${escapeRegex(cleanName)}$`, 'i'),
        fatherName: new RegExp(`^${escapeRegex(cleanFatherName)}$`, 'i'),
        phone: cleanPhone,
      }],
    }).select('_id teacherId');
    if (duplicate) {
      return res.status(409).json({ message: `This teacher already exists with ID ${duplicate.teacherId || duplicate._id}` });
    }

    const joiningDate = body.joiningDate || new Date();
    const joiningYear = new Date(joiningDate).getFullYear() || new Date().getFullYear();
    const teacherId = await generateTeacherId(req.user._id, joiningYear);

    const subjects = asArray(body.assignedSubjects ?? body.subjects);
    const teacher = await Teacher.create({
      ...pickFields(body, editableFields),
      name: cleanName,
      fatherName: cleanFatherName,
      phone: cleanPhone,
      email: cleanEmail,
      school: req.user._id,
      subjects,
      assignedSubjects: subjects,
      assignedClasses: asArray(body.assignedClasses),
      qualifications: normalizeQualifications(body.qualifications),
      salaryDetails: normalizeSalaryDetails(body.salaryDetails),
      joiningDate,
      teacherId,
      status: 'Active',
      isDeleted: false,
      statusHistory: [{ action: 'Joined', reason: 'Created from teacher management' }],
    });

    res.status(201).json(teacher);
  } catch (error) {
    console.error(error);
    if (error?.code === 11000) return res.status(409).json({ message: 'A teacher or login with these details already exists' });
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/:id/restore', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const teacher = await Teacher.findById(req.params.id);
    if (!teacher || !owns(teacher, req)) return res.status(404).json({ message: 'Teacher not found' });
    teacher.isDeleted = false;
    teacher.deletedAt = undefined;
    teacher.status = 'Active';
    teacher.statusHistory.push({ action: 'Restored', reason: String(req.body?.reason || 'Restored from archived teachers') });
    await teacher.save();
    res.json(teacher);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id/assignments', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const teacher = await Teacher.findById(req.params.id);
    if (!teacher || !owns(teacher, req)) return res.status(404).json({ message: 'Teacher not found' });
    const subjects = asArray(req.body?.assignedSubjects ?? req.body?.subjects);
    const classes = asArray(req.body?.assignedClasses);
    teacher.subjects = subjects;
    teacher.assignedSubjects = subjects;
    teacher.assignedClasses = classes;
    teacher.assignmentHistory.push({ subjects, classes, note: String(req.body?.note || '') });
    await teacher.save();
    res.json(teacher);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id/monthly-report', protect, async (req, res) => {
  try {
    const teacher = await Teacher.findById(req.params.id).populate('school', 'schoolName');
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    if (!canAccessTeacher(teacher, req)) return res.status(403).json({ message: 'Not authorized' });
    if (teacher.isDeleted) return res.status(404).json({ message: 'Teacher is archived' });
    const salaryHistory = await SalaryHistory.find({ school: req.schoolId, teacher: teacher._id }).sort({ year: 1, monthIndex: 1 });
    const report = buildReport(teacher, salaryHistory, req.query.month, req.query.year);
    res.json({ teacher, school: schoolView(teacher), ...report });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id/report', protect, async (req, res) => {
  try {
    const teacher = await Teacher.findById(req.params.id);
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    if (!canAccessTeacher(teacher, req)) return res.status(403).json({ message: 'Not authorized' });
    if (teacher.isDeleted) return res.status(404).json({ message: 'Teacher is archived' });
    const school = await School.findById(schoolIdOf(teacher));
    const salaryHistory = await SalaryHistory.find({ school: req.schoolId, teacher: teacher._id }).sort({ year: 1, monthIndex: 1 });
    const report = buildReport(teacher, salaryHistory, req.query.month, req.query.year);
    sendHtml(res, renderMonthlyReport({ teacher, school, rows: report.rows, month: report.selectedMonth, year: report.selectedYear, totals: report.totals }), teacherFileName(teacher, 'monthly-report'));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id/profile-print', protect, async (req, res) => {
  try {
    const teacher = await Teacher.findById(req.params.id);
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    if (!canAccessTeacher(teacher, req)) return res.status(403).json({ message: 'Not authorized' });
    const school = await School.findById(schoolIdOf(teacher));
    const salaryHistory = await SalaryHistory.find({ school: req.schoolId, teacher: teacher._id });
    const report = buildReport(teacher, salaryHistory);
    sendHtml(res, renderTeacherProfile({ teacher, school, salaryHistory, totals: report.totals, currentMonthStatus: report.currentMonthStatus }), teacherFileName(teacher, 'profile'));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const teacher = await Teacher.findById(req.params.id);
    if (!teacher || !owns(teacher, req)) return res.status(404).json({ message: 'Teacher not found' });
    const body = req.body || {};
    if (!validPhoto(body.photo)) return res.status(400).json({ message: 'Invalid profile photo format' });
    const nextName = String(body.name ?? teacher.name).trim();
    const nextFatherName = String(body.fatherName ?? teacher.fatherName ?? '').trim();
    const nextPhone = String(body.phone ?? teacher.phone).trim();
    const nextEmail = String(body.email ?? teacher.email ?? '').toLowerCase().trim();
    if (!nextName || !nextFatherName || !nextPhone) {
      return res.status(400).json({ message: 'Teacher name, father name and contact number are required' });
    }
    if (nextEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
      return res.status(400).json({ message: 'Enter a valid email address' });
    }
    const duplicate = await Teacher.findOne({
      school: req.user._id,
      isDeleted: false,
      _id: { $ne: teacher._id },
      $or: [{
        name: new RegExp(`^${escapeRegex(nextName)}$`, 'i'),
        fatherName: new RegExp(`^${escapeRegex(nextFatherName)}$`, 'i'),
        phone: nextPhone,
      }],
    }).select('_id teacherId');
    if (duplicate) {
      return res.status(409).json({ message: `This teacher already exists with ID ${duplicate.teacherId || duplicate._id}` });
    }
    Object.assign(teacher, pickFields(body, editableFields), {
      name: nextName,
      fatherName: nextFatherName,
      phone: nextPhone,
      email: nextEmail,
    });
    if (body.assignedSubjects !== undefined || body.subjects !== undefined) {
      teacher.subjects = asArray(body.assignedSubjects ?? body.subjects);
      teacher.assignedSubjects = [...teacher.subjects];
    }
    if (body.assignedClasses !== undefined) teacher.assignedClasses = asArray(body.assignedClasses);
    if (body.qualifications !== undefined) teacher.qualifications = normalizeQualifications(body.qualifications);
    if (body.salaryDetails !== undefined) teacher.salaryDetails = normalizeSalaryDetails(body.salaryDetails);
    await teacher.save();
    res.json(teacher);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const teacher = await Teacher.findById(req.params.id);
    if (!teacher || !owns(teacher, req)) return res.status(404).json({ message: 'Teacher not found' });
    teacher.isDeleted = true;
    teacher.deletedAt = new Date();
    teacher.status = 'Archived';
    teacher.statusHistory.push({ action: 'Archived', reason: String(req.body?.reason || 'Archived from teacher management') });
    await teacher.save();
    res.json({ message: 'Teacher archived safely. Salary history has been preserved.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id', protect, async (req, res) => {
  try {
    const teacher = await Teacher.findById(req.params.id).populate('school', 'schoolName');
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    if (!canAccessTeacher(teacher, req)) return res.status(403).json({ message: 'Not authorized' });
    const schoolId = schoolIdOf(teacher);
    const school = await School.findById(schoolId);
    const [salaryHistory, appraisals, teachingAssignments] = await Promise.all([
      SalaryHistory.find({ school: schoolId, teacher: teacher._id }).sort({ year: -1, monthIndex: -1 }),
      Appraisal.find({ school: schoolId, personModel: 'Teacher', person: teacher._id, isDeleted: false }).sort({ evaluationDate: -1 }).limit(20),
      TimetableAssignment.find({ school: schoolId, teacher: teacher._id }).populate('teacher', 'name teacherId photo'),
    ]);
    const report = buildReport(teacher, salaryHistory);
    const assignments = [...teachingAssignments]
      .sort((a, b) => periodOrder(a.period) - periodOrder(b.period) || String(a.className).localeCompare(String(b.className)) || String(a.section).localeCompare(String(b.section)))
      .map((row) => {
        const raw = row.toObject ? row.toObject() : { ...row };
        const teacherDoc = row.teacher && typeof row.teacher === 'object' ? row.teacher : null;
        return { ...raw, class: raw.className, teacherName: teacherDoc?.name || raw.teacherName || '' };
      });
    res.json({
      teacher,
      school: school ? { schoolName: school.schoolName, address: school.address, phone: school.phone, logo: school.logo } : null,
      salaryHistory: report.rows,
      monthlyReport: report,
      currentMonthStatus: report.currentMonthStatus,
      totalDue: report.totals.totalDue,
      totalPaid: report.totals.totalPaid,
      teachingAssignments: assignments,
      appraisals,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
