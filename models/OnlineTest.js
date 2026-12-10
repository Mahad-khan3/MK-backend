const mongoose = require('mongoose');

const questionSchema = new mongoose.Schema({
  type: { type: String, enum: ['mcq', 'manual'], default: 'mcq' },
  prompt: { type: String, required: true, trim: true },
  options: [{ type: String, trim: true }],
  correctOption: { type: Number, default: -1 },
  marks: { type: Number, required: true, default: 1, min: 0 },
  explanation: { type: String, default: '', trim: true },
  note: { type: String, default: '', trim: true },
}, { _id: true });

const OnlineTestSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  title: { type: String, required: true, trim: true },
  subject: { type: String, required: true, trim: true },
  className: { type: String, required: true, trim: true },
  section: { type: String, default: '', trim: true },
  academicYear: { type: String, default: '' },
  description: { type: String, default: '', trim: true },
  durationMinutes: { type: Number, required: true, default: 30, min: 1 },
  passingMarks: { type: Number, default: 0, min: 0 },
  totalMarks: { type: Number, default: 0 },
  autoMarks: { type: Number, default: 0 },
  autoQuestionCount: { type: Number, default: 0 },
  manualQuestionCount: { type: Number, default: 0 },
  questions: { type: [questionSchema], default: [] },
  enrolledStudents: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Student' }],
  allowRetake: { type: Boolean, default: false },
  isPublished: { type: Boolean, default: false },
  startsAt: { type: Date },
  endsAt: { type: Date },
  idempotencyKey: { type: String, default: '', trim: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'School' },
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

OnlineTestSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  const autoQuestions = this.questions.filter((question) => question.type === 'mcq' && Number(question.correctOption) >= 0);
  this.autoQuestionCount = autoQuestions.length;
  this.manualQuestionCount = this.questions.length - autoQuestions.length;
  this.autoMarks = autoQuestions.reduce((total, question) => total + (Number(question.marks) || 0), 0);
  this.totalMarks = this.autoMarks;
  this.enrolledStudents = Array.from(new Set(this.enrolledStudents.map(String)));
  next();
});

OnlineTestSchema.index({ school: 1, className: 1, section: 1 });
OnlineTestSchema.index({ school: 1, subject: 1 });
OnlineTestSchema.index({ school: 1, isDeleted: 1, isPublished: 1 });
OnlineTestSchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);

module.exports = mongoose.model('OnlineTest', OnlineTestSchema);
