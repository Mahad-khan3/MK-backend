const mongoose = require('mongoose');

const FinanceTransactionSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  type: { type: String, enum: ['income', 'expense'], required: true },
  category: { type: String, enum: ['Other Income', 'Employee Salary', 'Other Expense'], required: true },
  title: { type: String, required: true, trim: true },
  amount: { type: Number, required: true, min: 0 },
  transactionDate: { type: Date, required: true, default: Date.now },
  month: { type: String, required: true },
  monthIndex: { type: Number, required: true },
  year: { type: Number, required: true },
  paymentMethod: { type: String, default: '', trim: true },
  referenceNumber: { type: String, default: '', trim: true },
  voucherNumber: { type: String, default: '', trim: true },
  idempotencyKey: { type: String, default: '', trim: true },
  notes: { type: String, default: '', trim: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

FinanceTransactionSchema.index({ school: 1, month: 1, year: 1 });
FinanceTransactionSchema.index({ school: 1, type: 1, category: 1 });
FinanceTransactionSchema.index({ school: 1, isDeleted: 1, transactionDate: -1 });
FinanceTransactionSchema.index({ school: 1, voucherNumber: 1 }, { unique: true, sparse: true });
FinanceTransactionSchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);
FinanceTransactionSchema.index(
  { school: 1, referenceNumber: 1 },
  { unique: true, partialFilterExpression: { referenceNumber: { $gt: '' } } }
);

FinanceTransactionSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

module.exports = mongoose.model('FinanceTransaction', FinanceTransactionSchema);
