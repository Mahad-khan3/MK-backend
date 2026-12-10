const mongoose = require('mongoose');

const qualificationSchema = new mongoose.Schema({
  entryId: { type: mongoose.Schema.Types.ObjectId, default: () => new mongoose.Types.ObjectId() },
  degree: { type: String, default: '' },
  institute: { type: String, default: '' },
  year: { type: String, default: '' },
  result: { type: String, default: '' },
  notes: { type: String, default: '' },
}, { _id: false });

const salaryDetailsSchema = new mongoose.Schema({
  bankName: { type: String, default: '' },
  accountNumber: { type: String, default: '' },
  ifsc: { type: String, default: '' },
  branchCode: { type: String, default: '', trim: true },
  paymentMethod: { type: String, default: '' },
  allowances: { type: Number, default: 0, min: 0 },
  deductions: { type: Number, default: 0, min: 0 },
  notes: { type: String, default: '' },
}, { _id: false });

const statusHistorySchema = new mongoose.Schema({
  entryId: { type: mongoose.Schema.Types.ObjectId, default: () => new mongoose.Types.ObjectId() },
  action: { type: String, enum: ['Joined', 'Archived', 'Restored', 'Updated'], required: true },
  reason: { type: String, default: '' },
  date: { type: Date, default: Date.now },
}, { _id: false });

const assignmentHistorySchema = new mongoose.Schema({
  entryId: { type: mongoose.Schema.Types.ObjectId, default: () => new mongoose.Types.ObjectId() },
  subjects: { type: [String], default: [] },
  classes: { type: [String], default: [] },
  note: { type: String, default: '' },
  date: { type: Date, default: Date.now },
}, { _id: false });

const TeacherSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true },
  fatherName: { type: String, default: '', trim: true },
  phone: { type: String, required: true },
  subjects: [{ type: String, required: true }],
  gender: { type: String, required: true, enum: ['Male', 'Female', 'Other'], default: 'Male' },
  salary: { type: Number, required: true },
  salaryStatus: { type: String, enum: ['Paid', 'Unpaid', 'Partially Paid'], default: 'Unpaid' },
  salaryDueDay: { type: Number, min: 1, max: 28, default: undefined },
  joiningDate: { type: Date, required: true, default: Date.now },
  dateOfBirth: { type: Date },
  createdAt: { type: Date, default: Date.now },

  teacherId: { type: String, default: '', trim: true },
  email: { type: String, default: '', trim: true },
  address: { type: String, default: '', trim: true },
  emergencyContact: { type: String, default: '', trim: true },
  photo: { type: String, default: '' },
  experience: { type: String, default: '', trim: true },
  qualifications: { type: [qualificationSchema], default: [] },
  assignedSubjects: { type: [String], default: [] },
  assignedClasses: { type: [String], default: [] },
  salaryDetails: { type: salaryDetailsSchema, default: () => ({}) },
  notes: { type: String, default: '' },

  status: { type: String, enum: ['Active', 'Archived'], default: 'Active' },
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  statusHistory: { type: [statusHistorySchema], default: [] },
  assignmentHistory: { type: [assignmentHistorySchema], default: [] },
});

TeacherSchema.index({ school: 1 });
TeacherSchema.index({ school: 1, gender: 1 });
TeacherSchema.index({ school: 1, teacherId: 1 });
TeacherSchema.index({ school: 1, isDeleted: 1, status: 1 });
TeacherSchema.index({ school: 1, isDeleted: 1, createdAt: -1 });
TeacherSchema.index({ school: 1, isDeleted: 1, fatherName: 1, phone: 1 });
TeacherSchema.index({ school: 1, isDeleted: 1, assignedClasses: 1 });
TeacherSchema.index({ school: 1, isDeleted: 1, assignedSubjects: 1 });

TeacherSchema.pre('validate', function (next) {
  if (this.photo && this.photo.length > 5 * 1024 * 1024) {
    return next(new Error('Profile photo is too large'));
  }
  next();
});

module.exports = mongoose.model('Teacher', TeacherSchema);
