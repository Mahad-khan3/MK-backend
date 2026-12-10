const mongoose = require('mongoose');

const StudentDiarySchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  date: { type: Date, default: Date.now },
  title: { type: String, required: true, trim: true },
  description: { type: String, default: '', trim: true },
  category: {
    type: String,
    enum: ['General', 'Academic', 'Behavior', 'Attendance', 'Health', 'Achievement', 'Notice'],
    default: 'General',
  },
  createdBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
});

StudentDiarySchema.index({ school: 1, student: 1, date: -1 });

module.exports = mongoose.model('StudentDiary', StudentDiarySchema);
