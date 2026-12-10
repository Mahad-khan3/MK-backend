const mongoose = require('mongoose');

const InquirySchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentName: { type: String, required: true, trim: true },
  parentName: { type: String, default: '', trim: true },
  phone: { type: String, required: true, trim: true },
  email: { type: String, default: '', trim: true },
  classInterested: { type: String, default: '', trim: true },
  source: { type: String, default: 'Walk-in', trim: true },
  status: { type: String, enum: ['New', 'Contacted', 'Converted', 'Closed'], default: 'New' },
  followUpDate: { type: Date },
  notes: { type: String, default: '', trim: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'School' },
  convertedStudent: { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
  isDeleted: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

InquirySchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

InquirySchema.index({ school: 1, isDeleted: 1, createdAt: -1 });
InquirySchema.index({ school: 1, status: 1 });

module.exports = mongoose.model('Inquiry', InquirySchema);
