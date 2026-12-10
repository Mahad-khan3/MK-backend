const mongoose = require('mongoose');
const { PERIODS } = require('../utils/timetable');

const TimetableAssignmentSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  teacher: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', required: true },
  teacherName: { type: String, default: '', trim: true },
  className: { type: String, required: true, trim: true },
  section: { type: String, required: true, trim: true },
  subject: { type: String, required: true, trim: true },
  period: { type: String, required: true, enum: PERIODS },
  academicYear: { type: String, default: '', trim: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

TimetableAssignmentSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

TimetableAssignmentSchema.index({ school: 1, teacher: 1, period: 1, academicYear: 1 }, {
  unique: true,
  partialFilterExpression: { academicYear: { $gt: '' } },
});
TimetableAssignmentSchema.index({ school: 1, className: 1, section: 1, period: 1 });
TimetableAssignmentSchema.index({ school: 1, teacher: 1, className: 1, section: 1 });
TimetableAssignmentSchema.index({ school: 1, createdAt: -1 });

module.exports = mongoose.model('TimetableAssignment', TimetableAssignmentSchema);
