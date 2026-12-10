const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const SchoolSchema = new mongoose.Schema({
  schoolName: { type: String, required: false },
  adminName: { type: String, required: false },
  accountName: { type: String, lowercase: true, trim: true, default: '' },
  role: { type: String, default: 'school_admin' },
  isPrimaryAdmin: { type: Boolean, default: true },
  username: { type: String, unique: true, sparse: true, lowercase: true, trim: true },
  email: { type: String, unique: true, sparse: true, lowercase: true, trim: true, default: undefined },
  phone: { type: String, required: false },
  password: { type: String, required: false },
  passwordChangedAt: { type: Date },
  tokenVersion: { type: Number, default: 0 },
  address: { type: String, required: false },
  isVerified: { type: Boolean, default: true },
  verificationToken: { type: String },
  resetPasswordToken: { type: String },
  resetPasswordExpiry: { type: Date },
  otp: { type: String },
  otpExpiry: { type: Date },
  logo: { type: String, default: '' },
  profilePicture: { type: String, default: '' },
  feeConfig: {
    dueDay: { type: Number, min: 1, max: 28 },
    autoGenerate: { type: Boolean, default: true },
  },
  timezone: { type: String, default: 'Asia/Karachi', trim: true },
  salaryConfig: {
    dueDay: { type: Number, min: 1, max: 28, default: 1 },
  },
  appraisalConfig: {
    teacherCriteria: { type: [{ name: String, weight: Number }], default: undefined },
    employeeCriteria: { type: [{ name: String, weight: Number }], default: undefined },
    gradeRules: { type: [{ minPercentage: Number, grade: String }], default: undefined },
  },
  subscription: { type: mongoose.Schema.Types.ObjectId, ref: 'Subscription' },
  googleId: { type: String, unique: true, sparse: true },
  googleAccessToken: { type: String },
  googleRefreshToken: { type: String },
  signUpDate: { type: Date, default: Date.now },
  signUpTime: { type: Date, default: Date.now },
  lastLoginDate: { type: Date },
  lastLoginTime: { type: Date },
  status: { 
    type: String, 
    enum: ['trial', 'active', 'expired', 'suspended'], 
    default: 'active' 
  },
  createdAt: { type: Date, default: Date.now }
});

SchoolSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

SchoolSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

SchoolSchema.index({ schoolName: 1 });

module.exports = mongoose.model('School', SchoolSchema);
