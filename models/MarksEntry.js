const mongoose = require('mongoose');

const MarksEntrySchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  test: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicTest', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  subject: { type: String, required: true, trim: true },
  className: { type: String, required: true, trim: true },
  section: { type: String, default: '', trim: true },
  month: { type: String, required: true },
  monthIndex: { type: Number, required: true },
  year: { type: Number, required: true },
  marksObtained: { type: Number, required: true, default: 0, min: 0 },
  isAbsent: { type: Boolean, default: false },
  percentage: { type: Number, default: 0 },
  grade: { type: String, default: '' },
  status: { type: String, enum: ['Pass', 'Fail', 'Absent'], default: 'Fail' },
  rank: { type: Number },
  remarks: { type: String, default: '', trim: true },
  idempotencyKey: { type: String, default: '', trim: true },
  enteredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'School' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

MarksEntrySchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

MarksEntrySchema.index({ school: 1, test: 1 });
MarksEntrySchema.index({ school: 1, student: 1, year: 1, monthIndex: 1 });
MarksEntrySchema.index({ school: 1, className: 1, section: 1, year: 1, monthIndex: 1 });
MarksEntrySchema.index({ school: 1, test: 1, student: 1 }, { unique: true });
MarksEntrySchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);

module.exports = mongoose.model('MarksEntry', MarksEntrySchema);
