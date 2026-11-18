const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const SchoolSchema = new mongoose.Schema({
  schoolName: { type: String, required: false },
  adminName: { type: String, required: false },
  username: { type: String, unique: true, sparse: true, lowercase: true, trim: true },
  email: { type: String, required: true, unique: true },
  phone: { type: String, required: false },
  password: { type: String, required: false },
  address: { type: String, required: false },
  isVerified: { type: Boolean, default: true },
  verificationToken: { type: String },
  resetPasswordToken: { type: String },
  resetPasswordExpiry: { type: Date },
  otp: { type: String },
  otpExpiry: { type: Date },
  logo: { type: String, default: '' },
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
    default: 'trial' 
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

module.exports = mongoose.model('School', SchoolSchema);
