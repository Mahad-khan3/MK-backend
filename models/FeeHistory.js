const mongoose = require('mongoose');

const FeeHistorySchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  month: { type: String, required: true },
  monthIndex: { type: Number },
  year: { type: Number, required: true },
  monthlyFee: { type: Number, required: true },
  paidAmount: { type: Number, required: true },
  remainingAmount: { type: Number, required: true },
  paymentStatus: { type: String, enum: ['Paid', 'Unpaid', 'Partially Paid'], required: true },
  paymentDate: { type: Date },
  receiptNumber: { type: String },
  createdAt: { type: Date, default: Date.now }
});


FeeHistorySchema.index({ school: 1, month: 1, year: 1 });
FeeHistorySchema.index({ school: 1, student: 1 });
FeeHistorySchema.index({ student: 1, month: 1, year: 1 });
FeeHistorySchema.index({ school: 1, paymentStatus: 1 });

module.exports = mongoose.model('FeeHistory', FeeHistorySchema);
