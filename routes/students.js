const express = require('express');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const Student = require('../models/Student');
const FeeHistory = require('../models/FeeHistory');
const School = require('../models/School');
const ClassConfig = require('../models/ClassConfig');
const StudentDiary = require('../models/StudentDiary');
const { pickFields } = require('../utils/http');
const {
  DEFAULT_CLASSES,
  DEFAULT_SECTIONS,
  generateStudentId,
  generateAdmissionNumber,
  previewStudentId,
  previewAdmissionNumber,
  nextRollNumber,
  previewRollNumber,
  nextClass,
  previousClass,
} = require('../utils/studentIds');
const { generateStudentCodes } = require('../utils/studentCodes');
const { renderAdmissionForm, formFileName } = require('../utils/studentPrint');
const { createMonthlyInvoice, postPayment, serializeFeeHistory } = require('../services/invoiceService');

const editableFields = [
  'name', 'fatherName', 'studentPhone', 'parentPhone', 'admissionDate',
  'address', 'class', 'section', 'gender', 'monthlyFee', 'dateOfBirth',
  'previousSchool', 'academicYear', 'rollNumber', 'admissionNumber', 'photo',
  'feeConcession', 'feeDueDay', 'feeNotes', 'notes',
];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const isAdmin = (req) => req.user.role !== 'superadmin';

const schoolIdOf = (doc) => doc?.school?._id || doc?.school;

const owns = (doc, req) => req.user.role === 'superadmin' || String(schoolIdOf(doc)) === String(req.user._id);

const canAccessStudent = (doc, req) => {
  if (isAdmin(req)) return owns(doc, req);
  return req.accountType === 'user'
    && req.role === 'parent'
    && req.user.linkedModel === 'Student'
    && String(req.user.linkedId) === String(doc._id);
};

const denySuperadmin = (req, res) => {
  if (req.user.role === 'superadmin') {
    res.status(403).json({ message: 'Not authorized' });
    return true;
  }
  return false;
};

const asArray = (value) => {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(',').map((item) => item.trim()).filter(Boolean);
  return [];
};

const buildSectionsByClass = (configs = []) => {
  const sectionsByClass = {};
  DEFAULT_CLASSES.forEach((name) => { sectionsByClass[name] = [...DEFAULT_SECTIONS]; });
  configs.forEach((config) => {
    const configSections = (config.sections || [])
      .map((section) => String(section.name || '').trim())
      .filter(Boolean);
    sectionsByClass[config.name] = Array.from(new Set([...(sectionsByClass[config.name] || []), ...configSections]));
  });
  return sectionsByClass;
};

const normalizeFeeMonth = (value) => MONTHS.find((month) => month.toLowerCase() === String(value || '').trim().toLowerCase())
  || MONTHS[new Date().getMonth()];

const academicFromBody = (body) => ({
  academicYear: String(body.academicYear ?? body.academicInfo?.academicYear ?? '').trim(),
  previousClass: String(body.previousClass ?? body.academicInfo?.previousClass ?? '').trim(),
  previousResult: String(body.previousResult ?? body.academicInfo?.previousResult ?? '').trim(),
  subjects: asArray(body.subjects ?? body.academicInfo?.subjects),
  notes: String(body.academicNotes ?? body.academicInfo?.notes ?? '').trim(),
});

const validPhoto = (photo) => {
  if (!photo) return true;
  return typeof photo === 'string' && (/^data:image\//.test(photo) || /^https?:\/\//.test(photo));
};

const escapeRegex = (value) => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

const sendHtml = (res, html, filename) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.send(html);
};

async function findOrCreateClassConfig(schoolId, name) {
  let config = await ClassConfig.findOne({ school: schoolId, name });
  if (!config) {
    config = await ClassConfig.create({
      school: schoolId,
      name,
      displayName: name,
      sections: DEFAULT_SECTIONS.map((section) => ({ name: section })),
      academicYear: String(new Date().getFullYear()),
    });
  }
  return config;
}

async function createAdmissionFees(req, student, body) {
  const month = normalizeFeeMonth(body.feeMonth);
  const year = Number(body.feeYear) || new Date().getFullYear();
  const feeAmount = Number(body.monthlyFee);
  const notes = String(body.feeNotes || '').trim();
  const current = await createMonthlyInvoice({
    schoolId: req.user._id,
    studentId: student._id,
    month,
    year,
    monthlyFee: feeAmount,
    notes,
    createdBy: req.user._id,
    includePreviousDues: false,
  });

  if (!current.skipped && body.paidCurrentMonth) {
    const balance = Number(current.invoice?.payableAmount ?? current.invoice?.basePayableAmount ?? feeAmount) || 0;
    if (balance > 0) {
      await postPayment({
        schoolId: req.user._id,
        invoiceId: current.invoice.id,
        amount: balance,
        paymentMethod: 'Admission',
        recordedBy: req.user._id,
        notes: notes || 'Current month fee paid at admission',
      });
    }
  }

  if (!body.paidCurrentMonth && body.hasPreviousDue) {
    const totalDue = Number(body.pendingAmount) || 0;
    if (totalDue > 0) {
      const count = Math.max(parseInt(body.pendingMonths, 10) || 1, 1);
      const perMonth = Math.round((totalDue / count) * 100) / 100;
      const dueNotes = [notes, String(body.pendingDescription || '').trim()].filter(Boolean).join(' · ');
      for (let index = 0; index < count; index += 1) {
        const monthIndex = MONTHS.indexOf(month) - (index + 1);
        const dueMonth = monthIndex >= 0 ? MONTHS[monthIndex] : MONTHS[12 + monthIndex];
        const dueYear = monthIndex >= 0 ? year : year - 1;
        await createMonthlyInvoice({
          schoolId: req.user._id,
          studentId: student._id,
          month: dueMonth,
          year: dueYear,
          monthlyFee: perMonth,
          notes: dueNotes,
          createdBy: req.user._id,
          includePreviousDues: false,
        });
      }
    }
  }
}

async function createUniqueStudent(req, data) {
  const year = String(data.academicYear);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const studentId = await generateStudentId(req.user._id, year);
    const admissionNumber = await generateAdmissionNumber(req.user._id, year);
    const rollNumber = await nextRollNumber(Student, req.user._id, data.class, data.section, year);
    const duplicate = await Student.findOne({
      school: req.user._id,
      $or: [
        { studentId },
        { admissionNumber },
        { academicYear: year, class: data.class, section: data.section, rollNumber },
      ],
    }).select('_id');
    if (duplicate) continue;
    try {
      return await Student.create({
        ...data,
        school: req.user._id,
        studentId,
        admissionNumber,
        rollNumber,
        status: 'Active',
      });
    } catch (error) {
      if (error && error.code === 11000 && attempt < 4) continue;
      throw error;
    }
  }
  throw new Error('Unable to allocate unique student identifiers');
}

async function backfillIdentifiers(students) {
  for (const student of students) {
    const year = new Date(student.admissionDate || student.createdAt || Date.now()).getFullYear();
    let changed = false;
    if (!student.academicYear) {
      student.academicYear = student.academicInfo?.academicYear || String(year);
      changed = true;
    }
    if (!student.studentId) {
      student.studentId = await generateStudentId(student.school, year);
      changed = true;
    }
    if (!student.admissionNumber) {
      student.admissionNumber = await generateAdmissionNumber(student.school, year);
      changed = true;
    }
    if (!student.rollNumber) {
      student.rollNumber = await nextRollNumber(Student, student.school, student.class, student.section, student.academicYear || year);
      changed = true;
    }
    if (changed) await student.save({ validateBeforeSave: false });
  }
}

router.get('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    const { archived, status, class: className, section, gender, search } = req.query;
    const query = { isDeleted: archived === 'true' };
    if (req.user.role !== 'superadmin') query.school = req.user._id;
    if (status) query.status = status;
    if (className) query.class = className;
    if (section) query.section = section;
    if (gender) query.gender = gender;
    if (search) {
      const term = String(search).trim();
      query.$or = ['name', 'fatherName', 'studentPhone', 'parentPhone', 'studentId', 'rollNumber', 'admissionNumber']
        .map((field) => ({ [field]: { $regex: term, $options: 'i' } }));
    }

    const { page, limit, skip } = paginationFrom(req.query);
    const [total, students] = await Promise.all([
      Student.countDocuments(query),
      paginateQuery(
        Student.find(query)
          .populate('school', 'schoolName')
          .sort({ createdAt: -1 }),
        skip,
        limit,
      ),
    ]);
    if (req.user.role !== 'superadmin' && archived !== 'true') {
      await backfillIdentifiers(students);
    }
    setPaginationHeaders(res, total, page, limit);
    res.json(students);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/stats', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);
    const [summary, archivedCount] = await Promise.all([
      Student.aggregate([
        { $match: { school: req.user._id, isDeleted: false } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            active: { $sum: { $cond: [{ $eq: ['$status', 'Active'] }, 1, 0] } },
            dropped: { $sum: { $cond: [{ $eq: ['$status', 'Dropped'] }, 1, 0] } },
            newThisMonth: { $sum: { $cond: [{ $gte: ['$admissionDate', startOfMonth] }, 1, 0] } },
          },
        },
      ]),
      Student.countDocuments({ school: req.user._id, isDeleted: true }),
    ]);
    const row = summary[0] || {};
    res.json({
      total: row.total || 0,
      active: row.active || 0,
      dropped: row.dropped || 0,
      newThisMonth: row.newThisMonth || 0,
      archived: archivedCount,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/meta', protect, requireSchoolAccess, async (req, res) => {
  try {
    const year = Number(req.query.year) || new Date().getFullYear();
    if (denySuperadmin(req, res)) return;
    const configs = await ClassConfig.find({ school: req.user._id }).sort({ createdAt: 1 });
    const sectionsByClass = buildSectionsByClass(configs);
    const classes = Object.keys(sectionsByClass);
    const sections = Array.from(new Set(Object.values(sectionsByClass).flat()));
    const selectedClass = String(req.query.class || '').trim();
    const selectedSection = String(req.query.section || '').trim();
    res.json({
      classes,
      sections,
      sectionsByClass,
      nextStudentId: await previewStudentId(req.user._id, year),
      nextAdmissionNumber: await previewAdmissionNumber(req.user._id, year),
      nextRollNumber: selectedClass && selectedSection
        ? await previewRollNumber(Student, req.user._id, selectedClass, selectedSection, String(year))
        : null,
      currentYear: new Date().getFullYear(),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/admission-form/blank', protect, requireSchoolAccess, async (req, res) => {
  try {
    const school = req.user.role === 'superadmin' ? null : await School.findById(req.user._id);
    const html = renderAdmissionForm({ student: null, school, filled: false, codes: null });
    sendHtml(res, html, 'blank-admission-form.html');
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/classes', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const configs = await ClassConfig.find({ school: req.user._id }).sort({ createdAt: 1 });
    res.json(configs);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/classes', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ message: 'Class name is required' });
    const exists = await ClassConfig.findOne({ school: req.user._id, name });
    if (exists) return res.status(400).json({ message: 'This class already exists' });
    const config = await ClassConfig.create({
      school: req.user._id,
      name,
      displayName: String(req.body.displayName || name).trim(),
      academicYear: String(req.body.academicYear || new Date().getFullYear()).trim(),
      classTeacher: String(req.body.classTeacher || '').trim(),
      sections: (Array.isArray(req.body.sections) ? req.body.sections : DEFAULT_SECTIONS.map((item) => ({ name: item })))
        .map((section) => ({
          name: String(section.name || '').trim(),
          capacity: Number(section.capacity) || 0,
          classTeacher: String(section.classTeacher || '').trim(),
          room: String(section.room || '').trim(),
        }))
        .filter((section) => section.name),
    });
    res.status(201).json(config);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/classes/regenerate-rolls', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const className = String(req.body.class || '').trim();
    const section = String(req.body.section || '').trim();
    const academicYear = String(req.body.academicYear || new Date().getFullYear()).trim();
    if (!className || !section) return res.status(400).json({ message: 'Class and section are required' });
    const students = await Student.find({
      school: req.user._id,
      class: className,
      section,
      isDeleted: false,
      $or: [{ academicYear }, { 'academicInfo.academicYear': academicYear }],
    }).sort({ admissionDate: 1, createdAt: 1 });
    await Promise.all(students.map((student, index) => {
      student.academicYear = academicYear;
      student.rollNumber = String(index + 1).padStart(2, '0');
      return student.save({ validateBeforeSave: false });
    }));
    res.json({ message: `Roll numbers regenerated for ${students.length} student(s)`, count: students.length });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/classes/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const config = await ClassConfig.findOne({ _id: req.params.id, school: req.user._id });
    if (!config) return res.status(404).json({ message: 'Class not found' });
    ['displayName', 'academicYear', 'classTeacher', 'isActive'].forEach((field) => {
      if (Object.prototype.hasOwnProperty.call(req.body, field)) config[field] = req.body[field];
    });
    await config.save();
    res.json(config);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/classes/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    await ClassConfig.deleteOne({ _id: req.params.id, school: req.user._id });
    res.json({ message: 'Class configuration removed. Student records were not affected.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/classes/:id/sections', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const config = await ClassConfig.findOne({ _id: req.params.id, school: req.user._id });
    if (!config) return res.status(404).json({ message: 'Class not found' });
    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ message: 'Section name is required' });
    if (config.sections.some((section) => section.name.toLowerCase() === name.toLowerCase())) {
      return res.status(400).json({ message: 'This section already exists' });
    }
    config.sections.push({
      name,
      capacity: Number(req.body.capacity) || 0,
      classTeacher: String(req.body.classTeacher || '').trim(),
      room: String(req.body.room || '').trim(),
    });
    await config.save();
    res.status(201).json(config);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/classes/:id/sections/:sectionName', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const config = await ClassConfig.findOne({ _id: req.params.id, school: req.user._id });
    if (!config) return res.status(404).json({ message: 'Class not found' });
    config.sections = config.sections.filter((section) => section.name !== req.params.sectionName);
    await config.save();
    res.json(config);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/syllabus', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const configs = await ClassConfig.find({ school: req.user._id }).sort({ createdAt: 1 });
    res.json(configs.map((config) => ({ className: config.name, entries: config.syllabus })));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/syllabus/:className', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const config = await ClassConfig.findOne({ school: req.user._id, name: req.params.className });
    res.json({ className: req.params.className, entries: config?.syllabus || [] });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/syllabus/:className', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const subject = String(req.body.subject || '').trim();
    const title = String(req.body.title || '').trim();
    if (!subject || !title) return res.status(400).json({ message: 'Subject and title are required' });
    const config = await findOrCreateClassConfig(req.user._id, req.params.className);
    config.syllabus.push({
      subject,
      title,
      description: String(req.body.description || '').trim(),
      term: String(req.body.term || 'Annual').trim(),
      materialUrl: String(req.body.materialUrl || '').trim(),
    });
    await config.save();
    res.status(201).json(config.syllabus);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/syllabus/:className/:entryId', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const config = await ClassConfig.findOne({ school: req.user._id, name: req.params.className });
    if (!config) return res.status(404).json({ message: 'Syllabus not found' });
    config.syllabus = config.syllabus.filter((entry) => String(entry.entryId) !== req.params.entryId);
    await config.save();
    res.json(config.syllabus);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const body = req.body || {};
    const requiredFields = ['name', 'fatherName', 'parentPhone', 'admissionDate', 'address', 'class', 'section', 'gender', 'monthlyFee', 'academicYear'];
    if (requiredFields.some((field) => String(body[field] ?? '').trim() === '')) {
      return res.status(400).json({ message: 'Please fill all required student fields' });
    }
    if (!Number.isFinite(Number(body.monthlyFee)) || Number(body.monthlyFee) < 0) {
      return res.status(400).json({ message: 'Monthly fee must be a valid amount' });
    }
    if (!validPhoto(body.photo)) return res.status(400).json({ message: 'Invalid profile photo format' });

    const className = String(body.class).trim();
    const section = String(body.section).trim();
    const academicYear = String(body.academicYear).trim();
    const configs = await ClassConfig.find({ school: req.user._id }).select('name sections');
    const sectionsByClass = buildSectionsByClass(configs);
    if (!sectionsByClass[className]) {
      return res.status(400).json({ message: 'Invalid class selected' });
    }
    if (!sectionsByClass[className].includes(section)) {
      return res.status(400).json({ message: 'Invalid section for the selected class' });
    }

    const cleanName = String(body.name).trim();
    const cleanFatherName = String(body.fatherName).trim();
    const cleanParentPhone = String(body.parentPhone).trim();
    const duplicate = await Student.findOne({
      school: req.user._id,
      isDeleted: false,
      $or: [{
        name: new RegExp(`^${escapeRegex(cleanName)}$`, 'i'),
        fatherName: new RegExp(`^${escapeRegex(cleanFatherName)}$`, 'i'),
        parentPhone: cleanParentPhone,
      }],
    }).select('_id studentId');
    if (duplicate) {
      return res.status(409).json({ message: `This student already exists with ID ${duplicate.studentId || duplicate._id}` });
    }

    const student = await createUniqueStudent(req, {
      ...pickFields(body, editableFields),
      class: className,
      section,
      academicYear,
      dateOfBirth: body.dateOfBirth || undefined,
      academicInfo: { ...academicFromBody(body), academicYear },
      monthlyFee: Number(body.monthlyFee),
      feeConcession: Number(body.feeConcession) || 0,
    });

    let feeWarning = '';
    try {
      await createAdmissionFees(req, student, body);
    } catch (error) {
      console.error('Admission fee setup warning:', error);
      feeWarning = 'Student admitted, but fee setup needs review.';
    }

    const payload = student.toObject ? student.toObject() : { ...student };
    if (feeWarning) payload.feeWarning = feeWarning;
    res.status(201).json(payload);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/:id/restore', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const student = await Student.findById(req.params.id);
    if (!student || !owns(student, req)) return res.status(404).json({ message: 'Student not found' });
    student.isDeleted = false;
    student.deletedAt = undefined;
    student.status = 'Active';
    student.statusHistory.push({ action: 'Restored', reason: String(req.body?.reason || '').trim() });
    await student.save();
    res.json(student);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id/promote', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const student = await Student.findById(req.params.id);
    if (!student || !owns(student, req)) return res.status(404).json({ message: 'Student not found' });
    const mode = ['Promote', 'Jump', 'Transfer', 'Demote'].includes(req.body.mode) ? req.body.mode : 'Promote';
    const fromClass = student.class;
    const fromSection = student.section;
    let targetClass = String(req.body.class || '').trim();
    if (!targetClass) {
      targetClass = mode === 'Demote' ? previousClass(fromClass) : nextClass(fromClass);
    }
    if (!targetClass) return res.status(400).json({ message: 'No target class available' });

    student.class = targetClass;
    student.section = String(req.body.section || fromSection).trim() || fromSection;
    if (req.body.academicYear) student.academicInfo.academicYear = String(req.body.academicYear).trim();
    student.classHistory.push({
      action: mode,
      fromClass,
      toClass: targetClass,
      fromSection,
      toSection: student.section,
      academicYear: String(req.body.academicYear || student.academicInfo.academicYear || '').trim(),
      note: String(req.body.note || '').trim(),
    });
    await student.save();
    res.json(student);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id/drop', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const student = await Student.findById(req.params.id);
    if (!student || !owns(student, req)) return res.status(404).json({ message: 'Student not found' });
    if (student.status === 'Dropped') return res.status(400).json({ message: 'Student is already dropped' });
    student.status = 'Dropped';
    student.dropDate = req.body.date ? new Date(req.body.date) : new Date();
    student.dropReason = String(req.body.reason || '').trim();
    student.statusHistory.push({ action: 'Dropped', reason: student.dropReason, date: student.dropDate });
    await student.save();
    res.json(student);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id/rejoin', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const student = await Student.findById(req.params.id);
    if (!student || !owns(student, req)) return res.status(404).json({ message: 'Student not found' });
    if (student.status !== 'Dropped') return res.status(400).json({ message: 'Only dropped students can rejoin' });
    student.status = 'Active';
    student.rejoinDate = new Date();
    student.statusHistory.push({ action: 'Rejoined', reason: String(req.body?.reason || '').trim() });
    await student.save();
    res.json(student);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id/diary', protect, requireSchoolAccess, async (req, res) => {
  try {
    const student = await Student.findById(req.params.id);
    if (!student || !owns(student, req)) return res.status(404).json({ message: 'Student not found' });
    const entries = await StudentDiary.find({ school: req.schoolId, student: student._id }).sort({ date: -1, createdAt: -1 });
    res.json(entries);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/:id/diary', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const student = await Student.findById(req.params.id);
    if (!student || !owns(student, req)) return res.status(404).json({ message: 'Student not found' });
    const title = String(req.body.title || '').trim();
    if (!title) return res.status(400).json({ message: 'Diary title is required' });
    const entry = await StudentDiary.create({
      school: req.user._id,
      student: student._id,
      title,
      description: String(req.body.description || '').trim(),
      category: req.body.category || 'General',
      date: req.body.date ? new Date(req.body.date) : new Date(),
      createdBy: req.user.adminName || req.user.username || '',
    });
    res.status(201).json(entry);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id/diary/:entryId', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const entry = await StudentDiary.findOne({ _id: req.params.entryId, student: req.params.id, school: req.user._id });
    if (!entry) return res.status(404).json({ message: 'Diary entry not found' });
    ['title', 'description', 'category'].forEach((field) => {
      if (Object.prototype.hasOwnProperty.call(req.body, field)) entry[field] = req.body[field];
    });
    if (req.body.date) entry.date = new Date(req.body.date);
    await entry.save();
    res.json(entry);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/:id/diary/:entryId', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    await StudentDiary.deleteOne({ _id: req.params.entryId, student: req.params.id, school: req.user._id });
    res.json({ message: 'Diary entry removed' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id/admission-form', protect, requireSchoolAccess, async (req, res) => {
  try {
    const student = await Student.findById(req.params.id);
    if (!student || !owns(student, req)) return res.status(404).json({ message: 'Student not found' });
    const school = await School.findById(student.school);
    const html = renderAdmissionForm({ student, school, filled: true, codes: generateStudentCodes(student) });
    sendHtml(res, html, formFileName(student, true));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id/codes', protect, async (req, res) => {
  try {
    const student = await Student.findById(req.params.id);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (!canAccessStudent(student, req)) return res.status(403).json({ message: 'Not authorized' });
    res.json(generateStudentCodes(student));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const student = await Student.findById(req.params.id);
    if (!student || !owns(student, req)) return res.status(404).json({ message: 'Student not found' });
    const body = req.body || {};
    if (Object.prototype.hasOwnProperty.call(body, 'photo') && !validPhoto(body.photo)) {
      return res.status(400).json({ message: 'Invalid profile photo format' });
    }
    const updates = pickFields(body, editableFields);
    if (updates.monthlyFee !== undefined && (!Number.isFinite(Number(updates.monthlyFee)) || Number(updates.monthlyFee) < 0)) {
      return res.status(400).json({ message: 'Invalid monthly fee' });
    }
    if (updates.feeConcession !== undefined && (!Number.isFinite(Number(updates.feeConcession)) || Number(updates.feeConcession) < 0)) {
      return res.status(400).json({ message: 'Invalid fee concession' });
    }
    if (updates.feeDueDay !== undefined && updates.feeDueDay !== null && updates.feeDueDay !== ''
      && (!Number.isInteger(Number(updates.feeDueDay)) || Number(updates.feeDueDay) < 1 || Number(updates.feeDueDay) > 28)) {
      return res.status(400).json({ message: 'Fee due day must be between 1 and 28' });
    }
    if (body.dateOfBirth !== undefined) updates.dateOfBirth = body.dateOfBirth || undefined;
    if (body.academicInfo || body.subjects || body.academicYear || body.previousClass || body.previousResult || body.academicNotes !== undefined) {
      const academic = academicFromBody({ ...(student.academicInfo?.toObject?.() || {}), ...body });
      if (!updates.academicYear && academic.academicYear) updates.academicYear = academic.academicYear;
      updates.academicInfo = academic;
    }
    Object.assign(student, updates);
    await student.save();
    res.json(student);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const student = await Student.findById(req.params.id);
    if (!student || !owns(student, req)) return res.status(404).json({ message: 'Student not found' });
    if (student.isDeleted) return res.status(400).json({ message: 'Student is already archived' });

    student.isDeleted = true;
    student.deletedAt = new Date();
    student.status = 'Archived';
    student.statusHistory.push({ action: 'Archived', reason: String(req.body?.reason || '').trim() });
    await student.save();
    res.json({ message: 'Student archived. Fee, receipt and diary history have been preserved.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id', protect, async (req, res) => {
  try {
    const student = await Student.findById(req.params.id).populate('school', 'schoolName');
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (!canAccessStudent(student, req)) return res.status(403).json({ message: 'Not authorized' });
    const now = new Date();
    const currentMonth = MONTHS[now.getMonth()];
    const currentYear = now.getFullYear();
    const feeHistory = (await FeeHistory.find({ school: req.schoolId, student: req.params.id }).sort({ year: -1, monthIndex: -1 })).map((fee) => serializeFeeHistory(fee));
    const currentFee = feeHistory.find((fee) => fee.month === currentMonth && fee.year === currentYear);
    const totalDue = feeHistory.reduce((sum, fee) => sum + (fee.remainingAmount || 0), 0);
    const totalPaid = feeHistory.reduce((sum, fee) => sum + (fee.paidAmount || 0), 0);
    const school = await School.findById(student.school);
    const diary = await StudentDiary.find({ school: req.schoolId, student: student._id }).sort({ date: -1, createdAt: -1 });
    res.json({
      student,
      school: school ? { schoolName: school.schoolName, address: school.address, phone: school.phone, logo: school.logo } : null,
      feeHistory,
      diary,
      codes: generateStudentCodes(student),
      currentMonthStatus: currentFee || { month: currentMonth, year: currentYear, monthlyFee: student.monthlyFee, paidAmount: 0, remainingAmount: student.monthlyFee, paymentStatus: 'Pending' },
      totalDue,
      totalPaid,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
