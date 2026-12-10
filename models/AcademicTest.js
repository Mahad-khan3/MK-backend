const mongoose = require('mongoose');

const AcademicTestSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true, trim: true },
  subject: { type: String, required: true, trim: true },
  className: { type: String, required: true, trim: true },
  section: { type: String, default: '', trim: true },
  academicYear: { type: String, default: '' },
  term: { type: String, default: '', trim: true },
  totalMarks: { type: Number, required: true, min: 1 },
  passingMarks: { type: Number, required: true, min: 0 },
  testDate: { type: Date, required: true },
  month: { type: String, required: true },
  monthIndex: { type: Number, required: true },
  year: { type: Number, required: true },
  rankingEnabled: { type: Boolean, default: false },
  isPublished: { type: Boolean, default: true },
  notes: { type: String, default: '', trim: true },
  idempotencyKey: { type: String, default: '', trim: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'School' },
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

AcademicTestSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  if (this.testDate) {
    const date = new Date(this.testDate);
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    this.month = months[date.getMonth()];
    this.monthIndex = date.getMonth();
    this.year = date.getFullYear();
    if (!this.academicYear) this.academicYear = String(date.getFullYear());
  }
  next();
});

AcademicTestSchema.index({ school: 1, year: 1, monthIndex: 1 });
AcademicTestSchema.index({ school: 1, className: 1, section: 1 });
AcademicTestSchema.index({ school: 1, subject: 1 });
AcademicTestSchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);
AcademicTestSchema.index(
  { school: 1, name: 1, subject: 1, className: 1, section: 1, testDate: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } }
);

module.exports = mongoose.model('AcademicTest', AcademicTestSchema);
