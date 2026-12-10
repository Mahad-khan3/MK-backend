const mongoose = require('mongoose');

const qualificationSchema = new mongoose.Schema({
  entryId: { type: mongoose.Schema.Types.ObjectId, default: () => new mongoose.Types.ObjectId() },
  degree: { type: String, default: '' },
  institute: { type: String, default: '' },
  year: { type: String, default: '' },
  notes: { type: String, default: '' },
}, { _id: false });

const statusHistorySchema = new mongoose.Schema({
  entryId: { type: mongoose.Schema.Types.ObjectId, default: () => new mongoose.Types.ObjectId() },
  action: { type: String, enum: ['Joined', 'Archived', 'Restored', 'Updated'], required: true },
  reason: { type: String, default: '' },
  date: { type: Date, default: Date.now },
}, { _id: false });

const EmployeeSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  employeeId: { type: String, default: '', trim: true },
  name: { type: String, required: true, trim: true },
  designation: { type: String, required: true, trim: true },
  department: { type: String, default: '', trim: true },
  phone: { type: String, required: true, trim: true },
  email: { type: String, default: '', trim: true },
  dateOfBirth: { type: Date },
  joiningDate: { type: Date, default: Date.now },
  salary: { type: Number, default: 0, min: 0 },
  address: { type: String, default: '', trim: true },
  emergencyContact: { type: String, default: '', trim: true },
  qualifications: { type: [qualificationSchema], default: [] },
  notes: { type: String, default: '', trim: true },
  status: { type: String, enum: ['Active', 'Archived'], default: 'Active' },
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  statusHistory: { type: [statusHistorySchema], default: [] },
  idempotencyKey: { type: String, default: '', trim: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

EmployeeSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

EmployeeSchema.index({ school: 1, employeeId: 1 });
EmployeeSchema.index({ school: 1, department: 1 });
EmployeeSchema.index({ school: 1, isDeleted: 1, status: 1 });
EmployeeSchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);

module.exports = mongoose.model('Employee', EmployeeSchema);
