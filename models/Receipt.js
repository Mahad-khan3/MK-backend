const mongoose = require('mongoose');

const ReceiptSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  feeHistory: { type: mongoose.Schema.Types.ObjectId, ref: 'FeeHistory', required: true },
  invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice' },
  feePayment: { type: mongoose.Schema.Types.ObjectId, ref: 'FeePayment' },
  receiptNumber: { type: String, unique: true, required: true },
  createdAt: { type: Date, default: Date.now }
});

ReceiptSchema.index({ school: 1, invoice: 1 });
ReceiptSchema.index(
  { school: 1, feePayment: 1 },
  { unique: true, partialFilterExpression: { feePayment: { $type: 'objectId' } } }
);

module.exports = mongoose.model('Receipt', ReceiptSchema);
