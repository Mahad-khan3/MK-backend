const Counter = require('../models/Counter');

const pad = (value, length = 4) => String(value).padStart(length, 0);

async function nextSequence(key) {
  const counter = await Counter.findOneAndUpdate(
    { key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  return counter.seq;
}

async function generateEmployeeId(schoolId, year = new Date().getFullYear()) {
  const seq = await nextSequence(`employee-id:${schoolId}:${year}`);
  return `EMP-${year}-${pad(seq)}`;
}

async function previewEmployeeId(schoolId, year = new Date().getFullYear()) {
  const counter = await Counter.findOne({ key: `employee-id:${schoolId}:${year}` }).select('seq');
  return `EMP-${year}-${pad((counter?.seq || 0) + 1)}`;
}

module.exports = { generateEmployeeId, previewEmployeeId };
