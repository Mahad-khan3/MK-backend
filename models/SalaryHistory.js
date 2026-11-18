const mongoose = require('mongoose');

const SalaryHistorySchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  teacher: { type: mongoose.Schema.Types.ObjectId, ref: 'Teacher', required: true },
  month: { type: String, required: true },
  monthIndex: { type: Number },
  year: { type: Number, required: true },
  monthlySalary: { type: Number, required: true },
  paidAmount: { type: Number, required: true },
  remainingAmount: { type: Number, required: true },
  paymentStatus: { type: String, enum: ['Paid', 'Unpaid', 'Partially Paid'], required: true },
  paymentDate: { type: Date },
  receiptNumber: { type: String },
  createdAt: { type: Date, default: Date.now }
});

SalaryHistorySchema.pre('save', function (next) {
  if (!this.receiptNumber) {
    this.receiptNumber = 'SR-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7).toUpperCase();
  }
  next();
});

SalaryHistorySchema.index({ school: 1, month: 1, year: 1 });
SalaryHistorySchema.index({ school: 1, teacher: 1 });

module.exports = mongoose.model('SalaryHistory', SalaryHistorySchema);
