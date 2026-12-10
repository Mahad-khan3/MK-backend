const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const UserSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  role: {
    type: String,
    enum: ['employee', 'parent', 'principal', 'accountant', 'receptionist'],
    required: true,
  },
  name: { type: String, required: true, trim: true },
  username: { type: String, required: true, lowercase: true, trim: true },
  userId: { type: String, default: '', lowercase: true, trim: true },
  email: { type: String, default: '', lowercase: true, trim: true },
  phone: { type: String, default: '', trim: true },
  password: { type: String, required: true },
  linkedModel: { type: String, enum: ['Student', 'Employee'], default: null },
  linkedId: { type: mongoose.Schema.Types.ObjectId, default: null },
  status: { type: String, enum: ['active', 'inactive', 'suspended'], default: 'active' },
  mustChangePassword: { type: Boolean, default: false },
  passwordChangedAt: { type: Date },
  tokenVersion: { type: Number, default: 0 },
  otp: { type: String },
  otpExpiry: { type: Date },
  resetPasswordToken: { type: String },
  resetPasswordExpiry: { type: Date },
  lastLoginDate: { type: Date },
  lastLoginTime: { type: Date },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  createdAt: { type: Date, default: Date.now },
});

UserSchema.index({ school: 1, username: 1 }, { unique: true });
UserSchema.index({ school: 1, email: 1 }, { unique: true, sparse: true });
UserSchema.index({ school: 1, userId: 1 }, { unique: true, sparse: true });
UserSchema.index({ school: 1, role: 1 });
UserSchema.index({ username: 1 });
UserSchema.index({ email: 1 }, { sparse: true });
UserSchema.index({ linkedModel: 1, linkedId: 1 });

UserSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

UserSchema.methods.matchPassword = async function (enteredPassword) {
  if (!this.password) return false;
  return bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model('User', UserSchema);
