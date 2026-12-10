const Counter = require('../models/Counter');

const DEFAULT_CLASSES = [
  'Nursery', 'KG', 'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5',
  'Class 6', 'Class 7', 'Class 8', 'Class 9', 'Class 10',
];

const DEFAULT_SECTIONS = ['A', 'B', 'C', 'D', 'Null Section'];

const pad = (value, length = 4) => String(value).padStart(length, '0');

async function nextSequence(key) {
  const counter = await Counter.findOneAndUpdate(
    { key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  return Number(counter?.seq) || 0;
}

async function currentSequence(key) {
  const counter = await Counter.findOne({ key }).select('seq');
  return Number(counter?.seq) || 0;
}

async function generateStudentId(schoolId, year = new Date().getFullYear()) {
  const seq = await nextSequence(`student-id:${schoolId}:${year}`);
  return `STU-${year}-${pad(seq)}`;
}

async function generateAdmissionNumber(schoolId, year = new Date().getFullYear()) {
  const seq = await nextSequence(`admission-no:${schoolId}:${year}`);
  return `ADM-${year}-${pad(seq)}`;
}

async function previewNumber(prefix, schoolId, year) {
  const counter = await Counter.findOne({ key: `${prefix}:${schoolId}:${year}` }).select('seq');
  return `${prefix === 'student-id' ? 'STU' : 'ADM'}-${year}-${pad((Number(counter?.seq) || 0) + 1)}`;
}

async function previewStudentId(schoolId, year = new Date().getFullYear()) {
  return previewNumber('student-id', schoolId, year);
}

async function previewAdmissionNumber(schoolId, year = new Date().getFullYear()) {
  return previewNumber('admission-no', schoolId, year);
}

function classIndex(className) {
  const normalized = String(className || '').trim().toLowerCase();
  return DEFAULT_CLASSES.findIndex((item) => item.toLowerCase() === normalized);
}

function nextClass(className) {
  const index = classIndex(className);
  if (index < 0 || index === DEFAULT_CLASSES.length - 1) return null;
  return DEFAULT_CLASSES[index + 1];
}

function previousClass(className) {
  const index = classIndex(className);
  if (index <= 0) return null;
  return DEFAULT_CLASSES[index - 1];
}

const rollKey = (schoolId, className, section, academicYear) => `roll:${schoolId}:${academicYear}:${className}:${section}`;

async function highestRollNumber(Student, schoolId, className, section, academicYear) {
  const students = await Student.find({
    school: schoolId,
    class: className,
    section,
    $or: [{ academicYear }, { 'academicInfo.academicYear': academicYear }],
  }).select('rollNumber');

  return students.reduce((max, student) => {
    const value = parseInt(String(student.rollNumber || '').replace(/\D/g, ''), 10);
    return Number.isFinite(value) && value > max ? value : max;
  }, 0);
}

async function nextRollNumber(Student, schoolId, className, section, academicYear = new Date().getFullYear()) {
  const year = String(academicYear);
  const key = rollKey(schoolId, className, section, year);
  const highest = await highestRollNumber(Student, schoolId, className, section, year);
  await Counter.findOneAndUpdate(
    { key },
    { $max: { seq: highest } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  const seq = await nextSequence(key);
  return pad(Math.max(seq, highest + 1), 2);
}

async function previewRollNumber(Student, schoolId, className, section, academicYear = new Date().getFullYear()) {
  const year = String(academicYear);
  const key = rollKey(schoolId, className, section, year);
  const [seq, highest] = await Promise.all([
    currentSequence(key),
    highestRollNumber(Student, schoolId, className, section, year),
  ]);
  return pad(Math.max(seq, highest) + 1, 2);
}

module.exports = {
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
  classIndex,
};
