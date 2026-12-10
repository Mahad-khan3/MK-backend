const mongoose = require('mongoose');

const sectionSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  capacity: { type: Number, default: 0, min: 0 },
  classTeacher: { type: String, default: '', trim: true },
  room: { type: String, default: '', trim: true },
}, { _id: false });

const syllabusSchema = new mongoose.Schema({
  entryId: { type: mongoose.Schema.Types.ObjectId, default: () => new mongoose.Types.ObjectId() },
  subject: { type: String, required: true, trim: true },
  title: { type: String, required: true, trim: true },
  description: { type: String, default: '', trim: true },
  term: { type: String, default: 'Annual', trim: true },
  materialUrl: { type: String, default: '', trim: true },
  createdAt: { type: Date, default: Date.now },
}, { _id: false });

const ClassConfigSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true, trim: true },
  displayName: { type: String, default: '', trim: true },
  academicYear: { type: String, default: '' },
  classTeacher: { type: String, default: '', trim: true },
  sections: { type: [sectionSchema], default: [] },
  syllabus: { type: [syllabusSchema], default: [] },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now },
});

ClassConfigSchema.index({ school: 1, name: 1 }, { unique: true });

module.exports = mongoose.model('ClassConfig', ClassConfigSchema);
