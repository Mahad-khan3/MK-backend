const mongoose = require('mongoose');

const PAYMENT_STATUSES = ['Paid', 'Partially Paid', 'Pending', 'Overdue', 'Unpaid'];

const InvoiceSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  feeHistory: { type: mongoose.Schema.Types.ObjectId, ref: 'FeeHistory' },
  month: { type: String, required: true },
  monthIndex: { type: Number, required: true },
  year: { type: Number, required: true },
  invoiceNumber: { type: String, default: '', trim: true },
  issueDate: { type: Date, default: Date.now },
  dueDate: { type: Date },
  monthlyFee: { type: Number, required: true, default: 0 },
  discountPercent: { type: Number, default: 0, min: 0, max: 100 },
  discountAmount: { type: Number, default: 0, min: 0 },
  basePayableAmount: { type: Number, default: 0, min: 0 },
  previousDueAmount: { type: Number, default: 0, min: 0 },
  payableAmount: { type: Number, default: 0, min: 0 },
  paidAmount: { type: Number, default: 0, min: 0 },
  balanceAmount: { type: Number, default: 0, min: 0 },
  remainingAmount: { type: Number, default: 0, min: 0 },
  paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: 'Pending' },
  invoiceStatus: { type: String, enum: PAYMENT_STATUSES, default: 'Pending' },
  paymentDate: { type: Date },
  paymentMethod: { type: String, default: '', trim: true },
  receiptNumber: { type: String, default: '', trim: true },
  voucherNumber: { type: String, default: '', trim: true },
  notes: { type: String, default: '', trim: true },
  source: { type: String, default: 'generated', trim: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

InvoiceSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  const payable = Math.max(Number(this.payableAmount) || 0, 0);
  const paid = Math.max(Number(this.paidAmount) || 0, 0);
  const balance = Math.max(payable - paid, 0);
  this.balanceAmount = balance;
  this.remainingAmount = balance;
  if (balance === 0) {
    this.paymentStatus = 'Paid';
  } else if (this.paymentStatus === 'Paid') {
    this.paymentStatus = paid > 0 ? 'Partially Paid' : 'Pending';
  }
  this.invoiceStatus = this.paymentStatus;
  next();
});

InvoiceSchema.index({ school: 1, student: 1, year: 1, monthIndex: 1 }, { unique: true });
InvoiceSchema.index({ school: 1, invoiceNumber: 1 }, { unique: true, sparse: true });
InvoiceSchema.index({ school: 1, student: 1, year: 1 });
InvoiceSchema.index({ school: 1, month: 1, year: 1 });
InvoiceSchema.index({ school: 1, dueDate: 1 });
InvoiceSchema.index({ school: 1, paymentStatus: 1 });

module.exports = mongoose.model('Invoice', InvoiceSchema);
module.exports.PAYMENT_STATUSES = PAYMENT_STATUSES;
