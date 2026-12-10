const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const School = require('../models/School');
const User = require('../models/User');
const Student = require('../models/Student');
const sendEmail = require('../utils/sendEmail');
const { createRateLimiter } = require('../utils/rateLimit');
const { accountInConfiguredSchool } = require('../utils/singleSchool');
const { ensureSchoolIdentity } = require('../utils/schoolIdentity');
const {
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
  signAccessToken,
  verifyRefreshToken,
} = require('../utils/authTokens');
const { protect, invalidateSchoolCache } = require('../middleware/auth');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const loginIdentifier = (req) => req.body?.identifier || req.body?.username || req.body?.email || req.body?.userId;
const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: 'login',
  keyFrom: (req) => loginIdentifier(req),
  message: 'Too many login attempts. Please try again after 15 minutes.',
});
const otpRequestLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 1,
  keyPrefix: 'otp-request',
  keyFrom: (req) => req.body?.email || req.body?.identifier,
  message: 'Please wait before requesting another OTP',
});
const otpVerifyLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: 'otp-verify',
  keyFrom: (req) => req.body?.email || req.body?.identifier,
  message: 'Too many OTP attempts. Please request a new OTP.',
});
const passwordResetLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: 'password-reset',
  keyFrom: (req) => req.body?.email || req.body?.identifier,
  message: 'Too many password reset attempts. Please try again later.',
});

const normalizeIdentifier = (value) => String(value || '').toLowerCase().trim().replace(/\s+/g, ' ');

const escapeRegex = (value) => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isValidObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || ''));

const isAccountActive = (account, accountType) => {
  if (accountType === 'user') return account.status === 'active';
  return !['suspended', 'expired'].includes(String(account.status || '').toLowerCase());
};

const hashOtp = (otp) => bcrypt.hash(String(otp), 8);
const verifyOtpHash = async (stored, otp) => {
  if (!stored) return false;
  if (/^\$2[aby]\$/.test(String(stored))) return bcrypt.compare(String(otp), String(stored));
  return String(stored) === String(otp);
};
const hashResetToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const generateResetToken = () => crypto.randomBytes(32).toString('hex');

const findAccountByEmail = async (email) => {
  const school = await School.findOne({ email });
  if (school) return { account: school, accountType: 'school' };
  const user = await User.findOne({ email });
  if (user) return { account: user, accountType: 'user' };
  return null;
};

const findAccountByIdentifier = async (identifier) => {
  const school = await School.findOne({ username: identifier });
  if (school) return { account: school, accountType: 'school' };

  const user = await User.findOne({ username: identifier });
  if (user) return { account: user, accountType: 'user' };

  const schoolQuery = [
    { email: identifier },
    { schoolName: { $regex: `^${escapeRegex(identifier)}$`, $options: 'i' } },
  ];
  if (isValidObjectId(identifier)) schoolQuery.push({ _id: identifier });
  const schoolByAlternateId = await School.findOne({ $or: schoolQuery });
  if (schoolByAlternateId) return { account: schoolByAlternateId, accountType: 'school' };

  const userQuery = [{ email: identifier }, { userId: identifier }];
  if (isValidObjectId(identifier)) {
    userQuery.push({ _id: identifier }, { linkedId: identifier });
  }
  const userByAlternateId = await User.findOne({ $or: userQuery });
  if (userByAlternateId) return { account: userByAlternateId, accountType: 'user' };

  return null;
};

const buildLinkedProfile = async (user) => {
  if (!user.linkedId || !user.linkedModel) return null;
  if (user.linkedModel === 'Student') {
    return Student.findById(user.linkedId).select('name fatherName studentId rollNumber admissionNumber class section photo monthlyFee status');
  }
  if (user.linkedModel === 'Employee') {
    return mongoose.model('Employee').findById(user.linkedId).select('name employeeId designation department salary status');
  }
  return null;
};

const buildSchoolSummary = (school) => ({
  id: school._id,
  schoolName: school.schoolName || '',
  adminName: school.adminName || '',
  accountName: school.accountName || school.username || '',
  username: school.username || '',
  email: school.email || '',
  phone: school.phone || '',
  address: school.address || '',
  logo: school.logo || '',
  profilePicture: school.profilePicture || '',
  role: school.role || 'school_admin',
  isPrimaryAdmin: school.isPrimaryAdmin !== false,
  status: school.status,
  signUpDate: school.signUpDate,
  signUpTime: school.signUpTime,
  lastLoginDate: school.lastLoginDate,
  lastLoginTime: school.lastLoginTime,
});

const generateAuthResponse = async (account, accountType) => {
  const role = accountType === 'school' ? 'school_admin' : account.role;
  const token = signAccessToken(account, accountType);

  let school = null;
  if (accountType === 'school') {
    school = account;
  } else if (account.school) {
    school = await School.findById(account.school).select('schoolName adminName username email phone address logo role status signUpDate signUpTime lastLoginDate lastLoginTime');
  }

  return {
    token,
    role,
    accountType,
    account: {
      id: account._id,
      name: accountType === 'school' ? account.adminName || account.schoolName : account.name,
      username: account.username || '',
      email: account.email || '',
      phone: account.phone || '',
      role,
      status: account.status,
      mustChangePassword: Boolean(account.mustChangePassword),
      passwordChangedAt: account.passwordChangedAt,
      lastLoginDate: account.lastLoginDate,
      lastLoginTime: account.lastLoginTime,
    },
    school: school ? buildSchoolSummary(school) : null,
    profile: accountType === 'user' ? await buildLinkedProfile(account) : null,
  };
};

const primaryAdminExists = async () => (await School.countDocuments()) > 0;

const emailStatus = () => Boolean(process.env.EMAIL_WEBHOOK_URL && process.env.EMAIL_WEBHOOK_URL !== 'YOUR_WEBHOOK_URL');

router.get('/setup-status', async (req, res) => {
  try {
    const exists = await primaryAdminExists();
    res.json({
      setupRequired: !exists,
      registrationEnabled: false,
      primaryAdminExists: exists,
      singleSchool: true,
    });
  } catch (error) {
    console.error('Setup status error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/email-status', (req, res) => {
  res.json({ configured: emailStatus() });
});

router.post('/register', (req, res) => {
  res.status(403).json({
    message: 'Registration is disabled. This installation supports one school; accounts are created by the School Admin.',
  });
});

router.post('/google-simulate', (req, res) => {
  res.status(403).json({ message: 'Simulated sign-in is disabled in single-school installations' });
});

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const hasGoogleCredentials = GOOGLE_CLIENT_ID !== 'your_google_client_id' &&
  GOOGLE_CLIENT_SECRET !== 'your_google_client_secret' &&
  GOOGLE_CLIENT_ID.length > 0 &&
  GOOGLE_CLIENT_SECRET.length > 0;

if (hasGoogleCredentials) {
  try {
    const passport = require('passport');

    router.get('/google', passport.authenticate('google', {
      scope: ['profile', 'email'],
    }));

    router.get('/google/callback',
      passport.authenticate('google', { session: false }),
      async (req, res) => {
        try {
          if (!req.user || !(await accountInConfiguredSchool(req.user, 'school'))) {
            return res.redirect(`${process.env.CLIENT_URL}/login?error=not_registered`);
          }
          const now = new Date();
          req.user.lastLoginDate = now;
          req.user.lastLoginTime = now;
          await req.user.save();
          const token = signAccessToken(req.user, 'school');
          setRefreshCookie(res, req.user, 'school');
          res.redirect(`${process.env.CLIENT_URL}/auth/callback?token=${token}&role=school_admin&accountType=school`);
        } catch (error) {
          console.error(error);
          res.redirect(`${process.env.CLIENT_URL}/login?error=server_error`);
        }
      }
    );
  } catch (error) {
    console.log('Google OAuth routes not available:', error.message);
  }
} else {
  router.get('/google', (req, res) => {
    res.redirect(`${process.env.CLIENT_URL}/login?error=Google OAuth is not configured. Use email login.`);
  });
}

router.get('/google/status', (req, res) => {
  res.json({ available: true, simulated: !hasGoogleCredentials });
});

router.post('/login', loginLimiter, async (req, res) => {
  try {
    const identifier = normalizeIdentifier(loginIdentifier(req));
    const { password } = req.body;

    if (!identifier || !password) {
      return res.status(400).json({ message: 'School name / Username / User ID and password are required' });
    }

    const found = await findAccountByIdentifier(identifier);
    if (!found || !found.account.password || !(await found.account.matchPassword(password))) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }
    if (!isAccountActive(found.account, found.accountType)) {
      return res.status(403).json({ message: 'This account is not active. Contact the school admin.' });
    }
    if (!(await accountInConfiguredSchool(found.account, found.accountType))) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const identityChanged = found.accountType === 'school'
      ? await ensureSchoolIdentity(found.account)
      : false;
    const now = new Date();
    found.account.lastLoginDate = now;
    found.account.lastLoginTime = now;
    await found.account.save();
    if (found.accountType === 'school') invalidateSchoolCache(found.account._id);

    const response = await generateAuthResponse(found.account, found.accountType);
    setRefreshCookie(res, found.account, found.accountType);
    res.json(response);
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Server error during login' });
  }
});

router.post('/refresh', async (req, res) => {
  try {
    const token = readRefreshCookie(req);
    if (!token) return res.status(401).json({ message: 'No refresh session' });

    const payload = verifyRefreshToken(token);
    const Model = payload.accountType === 'school' ? School : User;
    const account = await Model.findById(payload.id).select('-password');
    if (!account
      || !isAccountActive(account, payload.accountType)
      || Number(payload.tokenVersion || 0) !== Number(account.tokenVersion || 0)
      || !(await accountInConfiguredSchool(account, payload.accountType))) {
      return res.status(401).json({ message: 'Refresh session is no longer valid' });
    }

    if (payload.accountType === 'school' && await ensureSchoolIdentity(account)) {
      invalidateSchoolCache(account._id);
    }

    const response = await generateAuthResponse(account, payload.accountType);
    setRefreshCookie(res, account, payload.accountType);
    res.json(response);
  } catch (error) {
    console.error('Refresh error:', error.message);
    res.status(401).json({ message: 'Refresh session is no longer valid' });
  }
});

router.post('/logout', protect, async (req, res) => {
  try {
    req.account.tokenVersion = Number(req.account.tokenVersion || 0) + 1;
    await req.account.save();
    if (req.accountType === 'school') invalidateSchoolCache(req.account._id);
    clearRefreshCookie(res);
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ message: 'Server error during logout' });
  }
});

router.post('/forgot-password', otpRequestLimiter, async (req, res) => {
  try {
    const email = normalizeIdentifier(req.body.email || req.body.identifier);
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ message: 'Enter a valid email address' });
    }

    const found = await findAccountByEmail(email);
    if (!found || !(await accountInConfiguredSchool(found.account, found.accountType))) {
      return res.json({ message: 'If the email is registered, an OTP has been sent', emailConfigured: emailStatus() });
    }

    const otp = crypto.randomInt(0, 1000000).toString().padStart(6, '0');
    found.account.otp = await hashOtp(otp);
    found.account.otpExpiry = Date.now() + 5 * 60 * 1000;
    found.account.otpAttempts = 0;
    found.account.resetPasswordToken = undefined;
    found.account.resetPasswordExpiry = undefined;
    await found.account.save();

    const recipientName = found.accountType === 'school'
      ? found.account.adminName || found.account.schoolName || ''
      : found.account.name || '';
    const message = `
      <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 30px; background: #0f0f15; border-radius: 16px; border: 1px solid #1e1b4b;">
        <h2 style="color: #fff; text-align: center; margin-bottom: 20px;">Password Reset OTP</h2>
        <p style="color: #e2e8f0; font-size: 16px;">Hello ${recipientName},</p>
        <p style="color: #e2e8f0; font-size: 16px;">Your OTP for password reset is:</p>
        <div style="background: #1e1b4b; border-radius: 12px; padding: 20px; text-align: center; margin: 20px 0;">
          <span style="color: #5e17eb; font-size: 36px; font-weight: bold; letter-spacing: 8px;">${otp}</span>
        </div>
        <p style="color: #94a3b8; font-size: 14px;">This OTP will expire in <strong style="color: #e2e8f0;">5 minutes</strong>.</p>
        <p style="color: #94a3b8; font-size: 14px;">If you did not request this, please ignore this email.</p>
      </div>
    `;

    try {
      await sendEmail({
        email,
        subject: 'School ERP - Password Reset OTP',
        message,
      });
    } catch (error) {
      console.error('Forgot password email error:', error);
    }

    res.status(200).json({
      message: emailStatus() ? 'OTP sent to your email' : 'Email delivery is not configured. Contact your administrator.',
      emailConfigured: emailStatus(),
      ...(process.env.EXPOSE_DEV_OTP === 'true' && process.env.NODE_ENV !== 'production' && { otp }),
    });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ message: 'Failed to send OTP. Please try again later.' });
  }
});

router.post('/verify-otp', otpVerifyLimiter, async (req, res) => {
  try {
    const email = normalizeIdentifier(req.body.email || req.body.identifier);
    const { otp } = req.body;
    if (!email || !otp) {
      return res.status(400).json({ message: 'Email and OTP are required' });
    }
    if (!/^\d{6}$/.test(String(otp))) {
      return res.status(400).json({ message: 'OTP must be a 6-digit number' });
    }

    const found = await findAccountByEmail(email);
    if (!found || !(await accountInConfiguredSchool(found.account, found.accountType)) || !found.account.otp || !found.account.otpExpiry) {
      return res.status(400).json({ message: 'Invalid or expired OTP. Please request a new one.' });
    }
    if (Date.now() > found.account.otpExpiry) {
      found.account.otp = undefined;
      found.account.otpExpiry = undefined;
      await found.account.save();
      return res.status(400).json({ message: 'OTP has expired. Please request a new one.' });
    }
    if (!(await verifyOtpHash(found.account.otp, otp))) {
      return res.status(400).json({ message: 'Invalid OTP. Please try again.' });
    }

    const resetToken = generateResetToken();
    found.account.otp = undefined;
    found.account.otpExpiry = undefined;
    found.account.resetPasswordToken = hashResetToken(resetToken);
    found.account.resetPasswordExpiry = Date.now() + 5 * 60 * 1000;
    await found.account.save();

    res.status(200).json({ message: 'OTP verified successfully' });
  } catch (error) {
    console.error('Verify OTP error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/reset-password-otp', passwordResetLimiter, async (req, res) => {
  try {
    const email = normalizeIdentifier(req.body.email || req.body.identifier);
    const { password, confirmPassword } = req.body;
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }
    if (String(password).length < 8) {
      return res.status(400).json({ message: 'Password must be at least 8 characters' });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }

    const found = await findAccountByEmail(email);
    if (!found || !(await accountInConfiguredSchool(found.account, found.accountType)) || !found.account.resetPasswordToken || !found.account.resetPasswordExpiry || Date.now() > found.account.resetPasswordExpiry) {
      return res.status(400).json({ message: 'OTP verification expired. Please verify OTP again.' });
    }

    found.account.password = password;
    found.account.resetPasswordToken = undefined;
    found.account.resetPasswordExpiry = undefined;
    found.account.otp = undefined;
    found.account.otpExpiry = undefined;
    found.account.passwordChangedAt = new Date();
    found.account.mustChangePassword = false;
    found.account.tokenVersion = Number(found.account.tokenVersion || 0) + 1;
    await found.account.save();
    if (found.accountType === 'school') invalidateSchoolCache(found.account._id);

    res.status(200).json({ message: 'Password reset successful. You can now login.' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
