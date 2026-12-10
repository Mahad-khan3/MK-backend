const mongoose = require('mongoose');

const SalaryHistorySchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  teacher: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', required: true },
  teacherModel: { type: String, default: 'Teacher' },
  payeeName: { type: String, default: '', trim: true },
  month: { type: String, required: true },
  monthIndex: { type: Number },
  year: { type: Number, required: true },
  monthlySalary: { type: Number, required: true },
  paidAmount: { type: Number, required: true },
  remainingAmount: { type: Number, required: true },
  paymentStatus: { type: String, enum: ['Paid', 'Unpaid', 'Partially Paid'], required: true },
  dueDate: { type: Date },
  dueDateKey: { type: String, default: '', trim: true },
  paymentDate: { type: Date },
  paymentMethod: { type: String, default: '', trim: true },
  receiptNumber: { type: String },
  voucherNumber: { type: String, default: '', trim: true },
  transactionId: { type: String, default: '', trim: true },
  idempotencyKey: { type: String, default: '', trim: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

SalaryHistorySchema.pre('save', function (next) {
  this.updatedAt = new Date();
  if (!this.receiptNumber && this.paymentStatus !== 'Unpaid') {
    this.receiptNumber = 'SR-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7).toUpperCase();
  }
  next();
});

SalaryHistorySchema.index({ school: 1, month: 1, year: 1 });
SalaryHistorySchema.index({ school: 1, teacher: 1 });
SalaryHistorySchema.index({ school: 1, voucherNumber: 1 }, { sparse: true });
SalaryHistorySchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);
SalaryHistorySchema.index(
  { school: 1, transactionId: 1 },
  { unique: true, partialFilterExpression: { transactionId: { $gt: '' } } }
);

module.exports = mongoose.model('SalaryHistory', SalaryHistorySchema);
