const Counter = require('../models/Counter');
const { DEFAULT_CLASSES } = require('./studentIds');

const DEFAULT_SUBJECTS = [
  'English', 'Urdu', 'Mathematics', 'Science', 'Social Studies', 'Islamiyat',
  'Computer', 'Physics', 'Chemistry', 'Biology', 'History', 'Geography',
  'Art', 'Music', 'Physical Education',
];

const pad = (value, length = 4) => String(value).padStart(length, 0);

async function nextSequence(key) {
  const counter = await Counter.findOneAndUpdate(
    { key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  return counter.seq;
}

async function generateTeacherId(schoolId, year = new Date().getFullYear()) {
  const seq = await nextSequence(`teacher-id:${schoolId}:${year}`);
  return `TCH-${year}-${pad(seq)}`;
}

async function previewTeacherId(schoolId, year = new Date().getFullYear()) {
  const counter = await Counter.findOne({ key: `teacher-id:${schoolId}:${year}` }).select('seq');
  return `TCH-${year}-${pad((counter?.seq || 0) + 1)}`;
}

module.exports = {
  DEFAULT_CLASSES,
  DEFAULT_SUBJECTS,
  generateTeacherId,
  previewTeacherId,
};
