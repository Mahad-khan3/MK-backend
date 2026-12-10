const express = require('express');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const Teacher = require('../models/Teacher');
const ClassConfig = require('../models/ClassConfig');
const TimetableAssignment = require('../models/TimetableAssignment');
const { DEFAULT_CLASSES, DEFAULT_SECTIONS } = require('../utils/studentIds');
const { DEFAULT_SUBJECTS } = require('../utils/teacherIds');
const { PERIODS, normalizePeriod, periodOrder } = require('../utils/timetable');

const clean = (value) => String(value ?? '').trim();
const asArray = (value) => {
  if (Array.isArray(value)) return value.map(clean).filter(Boolean);
  if (typeof value === 'string') return value.split(',').map(clean).filter(Boolean);
  return [];
};

const denySuperadmin = (req, res) => {
  if (req.user.role === 'superadmin') {
    res.status(403).json({ message: 'Not authorized' });
    return true;
  }
  return false;
};

const schoolIdOf = (doc) => String(doc?.school?._id || doc?.school || '');

const buildSectionsByClass = (configs = []) => {
  const sectionsByClass = {};
  DEFAULT_CLASSES.forEach((name) => { sectionsByClass[name] = [...DEFAULT_SECTIONS]; });
  configs.forEach((config) => {
    const name = clean(config.name);
    if (!name) return;
    sectionsByClass[name] = Array.from(new Set([
      ...(sectionsByClass[name] || []),
      ...asArray((config.sections || []).map((section) => section.name)),
    ]));
  });
  return sectionsByClass;
};

const serializeAssignment = (row) => {
  const raw = row.toObject ? row.toObject() : { ...row };
  const teacherDoc = row.teacher && typeof row.teacher === 'object' ? row.teacher : null;
  return {
    ...raw,
    class: raw.className,
    teacher: teacherDoc
      ? { _id: teacherDoc._id, name: teacherDoc.name, teacherId: teacherDoc.teacherId, photo: teacherDoc.photo }
      : raw.teacher,
    teacherName: teacherDoc?.name || raw.teacherName || '',
    teacherCode: teacherDoc?.teacherId || '',
  };
};

const sortAssignments = (rows) => [...rows].sort((a, b) => (
  clean(a.className).localeCompare(clean(b.className))
  || clean(a.section).localeCompare(clean(b.section))
  || periodOrder(a.period) - periodOrder(b.period)
));

async function ownedTeacher(req, teacherId) {
  const id = clean(teacherId);
  if (!id) return null;
  const teacher = await Teacher.findOne({ _id: id, school: req.user._id, isDeleted: false });
  if (!teacher || schoolIdOf(teacher) !== String(req.user._id)) return null;
  return teacher;
}

async function loadSections(schoolId) {
  const configs = await ClassConfig.find({ school: schoolId }).sort({ createdAt: 1 });
  return { configs, sectionsByClass: buildSectionsByClass(configs) };
}

function normalizeAssignment(input, sectionsByClass, defaults = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const teacher = clean(source.teacher ?? defaults.teacherId);
  const className = clean(source.className ?? source.class ?? defaults.className);
  const section = clean(source.section ?? defaults.section);
  const subject = clean(source.subject);
  const period = normalizePeriod(source.period ?? defaults.period);
  const academicYear = clean(source.academicYear ?? defaults.academicYear ?? new Date().getFullYear());
  if (!teacher || !className || !section || !subject || !period || !academicYear) {
    return { error: 'Class, section, subject, period, teacher and academic year are required' };
  }
  if (!(sectionsByClass[className] || []).includes(section)) {
    return { error: `${section} is not a configured section for ${className}` };
  }
  return {
    value: {
      teacher,
      className,
      section,
      subject,
      period,
      academicYear,
      ...(source._id ? { _id: source._id } : {}),
    },
  };
}

async function findPeriodConflict(schoolId, value, excludeId) {
  const query = {
    school: schoolId,
    teacher: value.teacher,
    period: value.period,
    academicYear: value.academicYear,
  };
  if (excludeId) query._id = { $ne: excludeId };
  return TimetableAssignment.findOne(query);
}

async function syncTeacherLegacy(teacherId, schoolId, note) {
  const teacher = await Teacher.findOne({ _id: teacherId, school: schoolId });
  if (!teacher) return;
  const assignments = await TimetableAssignment.find({ school: schoolId, teacher: teacherId });
  const subjects = Array.from(new Set(assignments.map((row) => clean(row.subject)).filter(Boolean)));
  const classes = Array.from(new Set(assignments.map((row) => clean(row.className)).filter(Boolean)));
  teacher.subjects = subjects;
  teacher.assignedSubjects = subjects;
  teacher.assignedClasses = classes;
  if (!Array.isArray(teacher.assignmentHistory)) teacher.assignmentHistory = [];
  teacher.assignmentHistory.push({ subjects, classes, note: note || 'Teaching timetable updated' });
  await teacher.save();
}

router.get('/meta', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const { configs, sectionsByClass } = await loadSections(req.user._id);
    const [teachers, assignments] = await Promise.all([
      Teacher.find({ school: req.user._id, isDeleted: false }).select('name teacherId photo').sort({ name: 1 }),
      TimetableAssignment.find({ school: req.user._id }),
    ]);
    const subjects = new Set(DEFAULT_SUBJECTS);
    teachers.forEach((teacher) => {
      asArray(teacher.subjects).forEach((subject) => subjects.add(subject));
      asArray(teacher.assignedSubjects).forEach((subject) => subjects.add(subject));
    });
    configs.forEach((config) => asArray((config.syllabus || []).map((entry) => entry.subject)).forEach((subject) => subjects.add(subject)));
    assignments.forEach((row) => { if (clean(row.subject)) subjects.add(clean(row.subject)); });
    res.json({
      periods: PERIODS,
      classes: Object.keys(sectionsByClass),
      sections: Array.from(new Set(Object.values(sectionsByClass).flat())),
      sectionsByClass,
      subjects: Array.from(subjects),
      teachers: teachers.map((teacher) => ({
        _id: teacher._id,
        name: teacher.name,
        teacherId: teacher.teacherId,
        photo: teacher.photo || '',
      })),
      currentYear: new Date().getFullYear(),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/teacher/:teacherId', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const teacher = await ownedTeacher(req, req.params.teacherId);
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    const rows = await TimetableAssignment.find({ school: req.user._id, teacher: teacher._id }).populate('teacher', 'name teacherId photo');
    res.json(sortAssignments(rows).map(serializeAssignment));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const query = { school: req.user._id };
    if (clean(req.query.class)) query.className = clean(req.query.class);
    if (clean(req.query.section)) query.section = clean(req.query.section);
    if (clean(req.query.teacher)) query.teacher = clean(req.query.teacher);
    if (clean(req.query.academicYear)) query.academicYear = clean(req.query.academicYear);
    const rows = await TimetableAssignment.find(query).populate('teacher', 'name teacherId photo');
    res.json(sortAssignments(rows).map(serializeAssignment));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const { sectionsByClass } = await loadSections(req.user._id);
    const normalized = normalizeAssignment(req.body, sectionsByClass);
    if (normalized.error) return res.status(400).json({ message: normalized.error });
    const teacher = await ownedTeacher(req, normalized.value.teacher);
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    const conflict = await findPeriodConflict(req.user._id, normalized.value);
    if (conflict) {
      return res.status(409).json({
        message: `${teacher.name} is already assigned to ${conflict.period} for ${conflict.className} ${conflict.section} (${conflict.academicYear})`,
        conflict: serializeAssignment(conflict),
      });
    }
    const row = await TimetableAssignment.create({
      ...normalized.value,
      school: req.user._id,
      teacherName: teacher.name,
      createdBy: req.user._id,
    });
    await syncTeacherLegacy(teacher._id, req.user._id, `Assigned ${row.subject} to ${row.className} ${row.section} · ${row.period}`);
    res.status(201).json(serializeAssignment(row));
  } catch (error) {
    console.error(error);
    if (error?.code === 11000) return res.status(409).json({ message: 'This timetable assignment already exists' });
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/teacher/:teacherId', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const teacher = await ownedTeacher(req, req.params.teacherId);
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    const input = Array.isArray(req.body?.assignments) ? req.body.assignments : null;
    if (!input) return res.status(400).json({ message: 'Assignments must be an array' });
    const { sectionsByClass } = await loadSections(req.user._id);
    const rows = [];
    for (const entry of input) {
      if (!entry || typeof entry !== 'object') continue;
      const normalized = normalizeAssignment({ ...entry, teacher: teacher._id }, sectionsByClass, { academicYear: req.body?.academicYear });
      if (normalized.error) return res.status(400).json({ message: normalized.error });
      rows.push(normalized.value);
    }
    const seen = new Set();
    for (const row of rows) {
      const key = `${row.teacher}|${row.period}|${row.academicYear}`;
      if (seen.has(key)) return res.status(409).json({ message: `${teacher.name} cannot teach two assignments in ${row.period} for ${row.academicYear}` });
      seen.add(key);
    }
    const existing = await TimetableAssignment.find({ school: req.user._id, teacher: teacher._id });
    const payloadIds = new Set(rows.map((row) => String(row._id || '')).filter(Boolean));
    await Promise.all(existing
      .filter((row) => !payloadIds.has(String(row._id)))
      .map((row) => row.deleteOne()));
    const saved = [];
    for (const row of rows) {
      if (row._id) {
        const doc = existing.find((item) => String(item._id) === String(row._id));
        if (!doc) return res.status(404).json({ message: 'Timetable assignment not found' });
        Object.assign(doc, row, { teacherName: teacher.name });
        await doc.save();
        saved.push(doc);
      } else {
        saved.push(await TimetableAssignment.create({
          ...row,
          school: req.user._id,
          teacherName: teacher.name,
          createdBy: req.user._id,
        }));
      }
    }
    await syncTeacherLegacy(teacher._id, req.user._id, String(req.body?.note || `Teaching schedule updated with ${saved.length} assignment(s)`));
    res.json({ assignments: sortAssignments(saved).map(serializeAssignment), teacher: teacher.toObject ? teacher.toObject() : teacher });
  } catch (error) {
    console.error(error);
    if (error?.code === 11000) return res.status(409).json({ message: 'This timetable assignment already exists' });
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/class/:className', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const className = clean(req.params.className);
    const { sectionsByClass } = await loadSections(req.user._id);
    if (!sectionsByClass[className]) return res.status(400).json({ message: 'Class is not configured' });
    const input = Array.isArray(req.body?.assignments) ? req.body.assignments : null;
    if (!input) return res.status(400).json({ message: 'Assignments must be an array' });
    const teacherCache = new Map();
    const rows = [];
    for (const entry of input) {
      if (!entry || typeof entry !== 'object') continue;
      const normalized = normalizeAssignment({ ...entry, className }, sectionsByClass, { academicYear: req.body?.academicYear });
      if (normalized.error) return res.status(400).json({ message: normalized.error });
      const teacherId = String(normalized.value.teacher);
      if (!teacherCache.has(teacherId)) teacherCache.set(teacherId, await ownedTeacher(req, teacherId));
      const teacher = teacherCache.get(teacherId);
      if (!teacher) return res.status(404).json({ message: 'Assigned teacher not found' });
      rows.push({ ...normalized.value, teacherName: teacher.name });
    }
    const seen = new Set();
    for (const row of rows) {
      const key = `${row.teacher}|${row.period}|${row.academicYear}`;
      if (seen.has(key)) return res.status(409).json({ message: `A teacher cannot teach two assignments in ${row.period} for ${row.academicYear}` });
      seen.add(key);
    }
    const existing = await TimetableAssignment.find({ school: req.user._id, className });
    const payloadIds = new Set(rows.map((row) => String(row._id || '')).filter(Boolean));
    await Promise.all(existing
      .filter((row) => !payloadIds.has(String(row._id)))
      .map((row) => row.deleteOne()));
    const saved = [];
    for (const row of rows) {
      const conflict = await findPeriodConflict(req.user._id, row, row._id);
      if (conflict) {
        return res.status(409).json({
          message: `${row.teacherName} is already assigned to ${row.period} for ${conflict.className} ${conflict.section} (${conflict.academicYear})`,
          conflict: serializeAssignment(conflict),
        });
      }
      if (row._id) {
        const doc = existing.find((item) => String(item._id) === String(row._id));
        if (!doc) return res.status(404).json({ message: 'Timetable assignment not found' });
        Object.assign(doc, row);
        await doc.save();
        saved.push(doc);
      } else {
        saved.push(await TimetableAssignment.create({ ...row, school: req.user._id, createdBy: req.user._id }));
      }
    }
    const affected = new Set([
      ...existing.map((row) => String(row.teacher)),
      ...rows.map((row) => String(row.teacher)),
    ]);
    for (const teacherId of affected) {
      await syncTeacherLegacy(teacherId, req.user._id, `Teaching schedule updated for ${className}`);
    }
    res.json({ assignments: sortAssignments(saved).map(serializeAssignment) });
  } catch (error) {
    console.error(error);
    if (error?.code === 11000) return res.status(409).json({ message: 'This timetable assignment already exists' });
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const row = await TimetableAssignment.findOne({ _id: req.params.id, school: req.user._id });
    if (!row) return res.status(404).json({ message: 'Timetable assignment not found' });
    const previousTeacher = String(row.teacher);
    const { sectionsByClass } = await loadSections(req.user._id);
    const normalized = normalizeAssignment(req.body, sectionsByClass, {
      teacherId: previousTeacher,
      className: row.className,
      section: row.section,
      academicYear: row.academicYear,
    });
    if (normalized.error) return res.status(400).json({ message: normalized.error });
    const teacher = await ownedTeacher(req, normalized.value.teacher);
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    const conflict = await findPeriodConflict(req.user._id, normalized.value, row._id);
    if (conflict) {
      return res.status(409).json({
        message: `${teacher.name} is already assigned to ${conflict.period} for ${conflict.className} ${conflict.section} (${conflict.academicYear})`,
        conflict: serializeAssignment(conflict),
      });
    }
    Object.assign(row, normalized.value, { teacherName: teacher.name });
    await row.save();
    await syncTeacherLegacy(previousTeacher, req.user._id, `Teaching schedule updated for ${row.className} ${row.section}`);
    if (String(row.teacher) !== previousTeacher) {
      await syncTeacherLegacy(row.teacher, req.user._id, `Teaching schedule updated for ${row.className} ${row.section}`);
    }
    res.json(serializeAssignment(row));
  } catch (error) {
    console.error(error);
    if (error?.code === 11000) return res.status(409).json({ message: 'This timetable assignment already exists' });
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const row = await TimetableAssignment.findOne({ _id: req.params.id, school: req.user._id });
    if (!row) return res.status(404).json({ message: 'Timetable assignment not found' });
    const teacherId = String(row.teacher);
    await row.deleteOne();
    await syncTeacherLegacy(teacherId, req.user._id, `Removed teaching assignment for ${row.className} ${row.section}`);
    res.json({ message: 'Timetable assignment removed' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
