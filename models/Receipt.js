const mongoose = require('mongoose');

const ReceiptSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  feeHistory: { type: mongoose.Schema.Types.ObjectId, ref: 'FeeHistory', required: true },
  receiptNumber: { type: String, unique: true, required: true },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Receipt', ReceiptSchema);
