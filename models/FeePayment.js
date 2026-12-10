const mongoose = require('mongoose');

const FeePaymentSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', required: true },
  feeHistory: { type: mongoose.Schema.Types.ObjectId, ref: 'FeeHistory' },
  amount: { type: Number, required: true, min: 0 },
  paymentDate: { type: Date, default: Date.now },
  paymentMethod: { type: String, default: '', trim: true },
  transactionId: { type: String, default: '', trim: true },
  referenceNumber: { type: String, default: '', trim: true },
  receiptNumber: { type: String, default: '', trim: true },
  voucherNumber: { type: String, default: '', trim: true },
  status: { type: String, enum: ['Posted', 'Void'], default: 'Posted' },
  idempotencyKey: { type: String, default: '', trim: true },
  notes: { type: String, default: '', trim: true },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

FeePaymentSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

FeePaymentSchema.index({ school: 1, invoice: 1 });
FeePaymentSchema.index({ school: 1, student: 1, paymentDate: -1 });
FeePaymentSchema.index(
  { school: 1, transactionId: 1 },
  { unique: true, partialFilterExpression: { transactionId: { $gt: '' } } }
);
FeePaymentSchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);
FeePaymentSchema.index(
  { school: 1, receiptNumber: 1 },
  { unique: true, partialFilterExpression: { receiptNumber: { $gt: '' } } }
);

module.exports = mongoose.model('FeePayment', FeePaymentSchema);
