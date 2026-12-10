const mongoose = require('mongoose');

const academicInfoSchema = new mongoose.Schema({
  academicYear: { type: String, default: '' },
  previousClass: { type: String, default: '' },
  previousResult: { type: String, default: '' },
  subjects: { type: [String], default: [] },
  notes: { type: String, default: '' },
}, { _id: false });

const classHistorySchema = new mongoose.Schema({
  entryId: { type: mongoose.Schema.Types.ObjectId, default: () => new mongoose.Types.ObjectId() },
  action: { type: String, enum: ['Promote', 'Jump', 'Transfer', 'Demote'], required: true },
  fromClass: { type: String, default: '' },
  toClass: { type: String, default: '' },
  fromSection: { type: String, default: '' },
  toSection: { type: String, default: '' },
  academicYear: { type: String, default: '' },
  note: { type: String, default: '' },
  date: { type: Date, default: Date.now },
}, { _id: false });

const statusHistorySchema = new mongoose.Schema({
  entryId: { type: mongoose.Schema.Types.ObjectId, default: () => new mongoose.Types.ObjectId() },
  action: { type: String, enum: ['Dropped', 'Rejoined', 'Archived', 'Restored'], required: true },
  reason: { type: String, default: '' },
  date: { type: Date, default: Date.now },
}, { _id: false });

const StudentSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true },
  fatherName: { type: String, required: true },
  studentPhone: { type: String },
  parentPhone: { type: String, required: true },
  admissionDate: { type: Date, required: true },
  address: { type: String, required: true },
  class: { type: String, required: true },
  section: { type: String, required: true },
  gender: { type: String, required: true, enum: ['Male', 'Female', 'Other'] },
  monthlyFee: { type: Number, required: true },
  createdAt: { type: Date, default: Date.now },

  studentId: { type: String, default: '', trim: true },
  rollNumber: { type: String, default: '', trim: true },
  admissionNumber: { type: String, default: '', trim: true },
  dateOfBirth: { type: Date },
  previousSchool: { type: String, default: '', trim: true },
  academicYear: { type: String, default: '', trim: true },
  academicInfo: { type: academicInfoSchema, default: () => ({}) },
  photo: { type: String, default: '' },
  feeConcession: { type: Number, default: 0, min: 0 },
  feeDueDay: { type: Number, min: 1, max: 28 },
  feeNotes: { type: String, default: '' },
  notes: { type: String, default: '' },

  status: { type: String, enum: ['Active', 'Dropped', 'Archived'], default: 'Active' },
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  dropDate: { type: Date },
  dropReason: { type: String, default: '' },
  rejoinDate: { type: Date },
  classHistory: { type: [classHistorySchema], default: [] },
  statusHistory: { type: [statusHistorySchema], default: [] },
});

StudentSchema.index({ school: 1 });
StudentSchema.index({ school: 1, gender: 1 });
StudentSchema.index({ school: 1, class: 1, section: 1 });
StudentSchema.index({ school: 1, studentId: 1 }, { unique: true, partialFilterExpression: { studentId: { $gt: '' } } });
StudentSchema.index({ school: 1, isDeleted: 1, status: 1 });
StudentSchema.index({ school: 1, rollNumber: 1 });
StudentSchema.index({ school: 1, isDeleted: 1, createdAt: -1 });
StudentSchema.index({ school: 1, isDeleted: 1, class: 1, section: 1, rollNumber: 1 });
StudentSchema.index({ school: 1, isDeleted: 1, fatherName: 1, parentPhone: 1 });
StudentSchema.index({ school: 1, admissionNumber: 1 }, { unique: true, partialFilterExpression: { admissionNumber: { $gt: '' } } });
StudentSchema.index({ school: 1, isDeleted: 1, status: 1, admissionDate: -1 });
StudentSchema.index(
  { school: 1, academicYear: 1, class: 1, section: 1, rollNumber: 1 },
  { unique: true, partialFilterExpression: { academicYear: { $gt: '' }, rollNumber: { $gt: '' } } }
);

StudentSchema.pre('validate', function (next) {
  if (this.photo && this.photo.length > 5 * 1024 * 1024) {
    return next(new Error('Profile photo is too large'));
  }
  next();
});

module.exports = mongoose.model('Student', StudentSchema);
