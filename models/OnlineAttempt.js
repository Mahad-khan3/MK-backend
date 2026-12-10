const mongoose = require('mongoose');

const answerSchema = new mongoose.Schema({
  question: { type: mongoose.Schema.Types.ObjectId, required: true },
  prompt: { type: String, default: '', trim: true },
  type: { type: String, enum: ['mcq', 'manual'], default: 'mcq' },
  selectedOption: { type: Number, default: -1 },
  correctOption: { type: Number, default: -1 },
  isCorrect: { type: Boolean, default: false },
  marksAwarded: { type: Number, default: 0 },
}, { _id: false });

const OnlineAttemptSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  test: { type: mongoose.Schema.Types.ObjectId, ref: 'OnlineTest', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  attemptNumber: { type: Number, default: 1 },
  answers: { type: [answerSchema], default: [] },
  obtainedMarks: { type: Number, default: 0 },
  totalMarks: { type: Number, default: 0 },
  percentage: { type: Number, default: 0 },
  grade: { type: String, default: '' },
  status: { type: String, enum: ['Pass', 'Fail'], default: 'Fail' },
  correctAnswers: { type: Number, default: 0 },
  attemptedQuestions: { type: Number, default: 0 },
  manualExcluded: { type: Number, default: 0 },
  startedAt: { type: Date, default: Date.now },
  submittedAt: { type: Date, default: Date.now },
  month: { type: String },
  monthIndex: { type: Number },
  year: { type: Number },
  durationSeconds: { type: Number, default: 0 },
  idempotencyKey: { type: String, default: '', trim: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

OnlineAttemptSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const date = new Date(this.submittedAt || Date.now());
  this.month = months[date.getMonth()];
  this.monthIndex = date.getMonth();
  this.year = date.getFullYear();
  next();
});

OnlineAttemptSchema.index({ school: 1, test: 1 });
OnlineAttemptSchema.index({ school: 1, student: 1 });
OnlineAttemptSchema.index({ school: 1, year: 1, monthIndex: 1 });
OnlineAttemptSchema.index({ school: 1, test: 1, student: 1, attemptNumber: 1 }, { unique: true });
OnlineAttemptSchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);

module.exports = mongoose.model('OnlineAttempt', OnlineAttemptSchema);
