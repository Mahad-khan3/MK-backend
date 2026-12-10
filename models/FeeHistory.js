const mongoose = require('mongoose');

const FeeHistorySchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice' },
  month: { type: String, required: true },
  monthIndex: { type: Number },
  year: { type: Number, required: true },
  dueDate: { type: Date },
  monthlyFee: { type: Number, required: true },
  discount: { type: Number, default: 0, min: 0 },
  discountAmount: { type: Number, default: 0, min: 0 },
  basePayableAmount: { type: Number, default: 0, min: 0 },
  previousDueAmount: { type: Number, default: 0, min: 0 },
  payableAmount: { type: Number },
  paidAmount: { type: Number, required: true },
  remainingAmount: { type: Number, required: true },
  paymentStatus: { type: String, enum: ['Paid', 'Unpaid', 'Pending', 'Overdue', 'Partially Paid'], required: true },
  isGenerated: { type: Boolean, default: false },
  paymentDate: { type: Date },
  paymentMethod: { type: String, default: '', trim: true },
  receiptNumber: { type: String },
  voucherNumber: { type: String, default: '', trim: true },
  transactionId: { type: String, default: '', trim: true },
  idempotencyKey: { type: String, default: '', trim: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

FeeHistorySchema.pre('save', function (next) {
  this.updatedAt = new Date();
  if (this.payableAmount == null) this.payableAmount = Number(this.monthlyFee) - Number(this.discountAmount || 0);
  const payable = Math.max(Number(this.payableAmount) || 0, 0);
  const paid = Math.max(Number(this.paidAmount) || 0, 0);
  this.remainingAmount = Math.max(payable - paid, 0);
  if (this.remainingAmount === 0) {
    this.paymentStatus = 'Paid';
  } else if (this.paymentStatus === 'Paid') {
    this.paymentStatus = paid > 0 ? 'Partially Paid' : 'Pending';
  }
  next();
});

FeeHistorySchema.index({ school: 1, month: 1, year: 1 });
FeeHistorySchema.index({ school: 1, student: 1 });
FeeHistorySchema.index({ student: 1, month: 1, year: 1 });
FeeHistorySchema.index({ school: 1, paymentStatus: 1 });
FeeHistorySchema.index({ school: 1, voucherNumber: 1 }, { sparse: true });
FeeHistorySchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);
FeeHistorySchema.index(
  { school: 1, transactionId: 1 },
  { unique: true, partialFilterExpression: { transactionId: { $gt: '' } } }
);

module.exports = mongoose.model('FeeHistory', FeeHistorySchema);
