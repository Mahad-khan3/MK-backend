const mongoose = require('mongoose');

const DashboardHistorySchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  month: { type: Number, required: true },
  year: { type: Number, required: true },
  totalStudents: { type: Number, default: 0 },
  boys: { type: Number, default: 0 },
  girls: { type: Number, default: 0 },
  totalTeachers: { type: Number, default: 0 },
  expectedRevenue: { type: Number, default: 0 },
  collectedFees: { type: Number, default: 0 },
  remainingFees: { type: Number, default: 0 },
  pendingDues: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now }
});

DashboardHistorySchema.index({ school: 1, year: 1, month: 1 });

module.exports = mongoose.model('DashboardHistory', DashboardHistorySchema);
