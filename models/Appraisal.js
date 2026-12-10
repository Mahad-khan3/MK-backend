const mongoose = require('mongoose');
const { calculateAppraisal } = require('../utils/appraisalGrades');

const parameterSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  rating: { type: Number, required: true, min: 1, max: 5 },
  weight: { type: Number, default: 1, min: 0 },
  remarks: { type: String, default: '', trim: true },
}, { _id: true });

const AppraisalSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  personType: { type: String, enum: ['Employee', 'Teacher'], required: true },
  personModel: { type: String, enum: ['Employee', 'Teacher'], required: true },
  person: { type: mongoose.Schema.Types.ObjectId, refPath: 'personModel', required: true },
  personName: { type: String, default: '', trim: true },
  personCode: { type: String, default: '', trim: true },
  designation: { type: String, default: '', trim: true },
  department: { type: String, default: '', trim: true },
  evaluationType: { type: String, enum: ['Teacher Performance', 'Employee Performance'], required: true },
  period: { type: String, default: 'Quarterly', trim: true },
  month: { type: String, default: '' },
  monthIndex: { type: Number },
  year: { type: Number },
  evaluationDate: { type: Date, default: Date.now },
  evaluatorName: { type: String, default: '', trim: true },
  evaluatorRole: { type: String, default: 'Management', trim: true },
  evaluatedBy: { type: String, default: '', trim: true },
  gradeRules: { type: [{ minPercentage: Number, grade: String }], default: undefined },
  parameters: { type: [parameterSchema], default: [] },
  score: { type: Number, default: 0 },
  percentage: { type: Number, default: 0 },
  grade: { type: String, default: '' },
  parameterCount: { type: Number, default: 0 },
  remarks: { type: String, default: '', trim: true },
  strengths: { type: String, default: '', trim: true },
  improvements: { type: String, default: '', trim: true },
  goals: { type: String, default: '', trim: true },
  status: { type: String, enum: ['Draft', 'Final'], default: 'Final' },
  idempotencyKey: { type: String, default: '', trim: true },
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

AppraisalSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const date = new Date(this.evaluationDate || Date.now());
  this.month = months[date.getMonth()];
  this.monthIndex = date.getMonth();
  this.year = date.getFullYear();
  const result = calculateAppraisal(this.parameters, this.gradeRules);
  this.score = result.score;
  this.percentage = result.percentage;
  this.grade = result.grade;
  this.parameterCount = result.parameterCount;
  next();
});

AppraisalSchema.index({ school: 1, personType: 1, person: 1 });
AppraisalSchema.index({ school: 1, year: 1, monthIndex: 1 });
AppraisalSchema.index({ school: 1, evaluationType: 1 });
AppraisalSchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);

module.exports = mongoose.model('Appraisal', AppraisalSchema);
