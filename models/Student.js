const mongoose = require('mongoose');

const StudentSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true },
  fatherName: { type: String, required: true },
  studentPhone: { type: String },
  parentPhone: { type: String, required: true },
  admissionDate: { type: Date, required: true },
  address: { type: String, required: true },
  class: { type: String, required: true },
  section: { type: String, required: true },
  gender: { type: String, required: true, enum: ['Male', 'Female', 'Other'] },
  monthlyFee: { type: Number, required: true },
  createdAt: { type: Date, default: Date.now }
});

StudentSchema.index({ school: 1 });
StudentSchema.index({ school: 1, gender: 1 });
StudentSchema.index({ school: 1, class: 1, section: 1 });

module.exports = mongoose.model('Student', StudentSchema);
