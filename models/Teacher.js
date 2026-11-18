const mongoose = require('mongoose');

const TeacherSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true },
  phone: { type: String, required: true },
  subjects: [{ type: String, required: true }],
  gender: { type: String, required: true, enum: ['Male', 'Female'], default: 'Male' },
  salary: { type: Number, required: true },
  salaryStatus: { type: String, enum: ['Paid', 'Unpaid'], default: 'Unpaid' },
  joiningDate: { type: Date, required: true, default: Date.now },
  createdAt: { type: Date, default: Date.now }
});

TeacherSchema.index({ school: 1 });
TeacherSchema.index({ school: 1, gender: 1 });

module.exports = mongoose.model('Teacher', TeacherSchema);
