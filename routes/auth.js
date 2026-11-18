const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const School = require('../models/School');
const Subscription = require('../models/Subscription');
const Payment = require('../models/Payment');
const sendEmail = require('../utils/sendEmail');
const bcrypt = require('bcryptjs');

// Subscription plans configuration
const PLANS = {
  basic: { price: 6000, durationMonths: 1, name: 'Basic Plan' },
  advanced: { price: 30000, durationMonths: 6, name: 'Advanced Plan' },
  premium: { price: 68000, durationMonths: 12, name: 'Premium Plan' }
};

// Helper to generate JWT and school response
const generateAuthResponse = (school, subscription = null) => {
  const token = jwt.sign(
    { id: school._id, role: 'school' },
    process.env.JWT_SECRET,
    { expiresIn: '30d' }
  );
  
  const now = new Date();
  let remainingTime = 0;
  let currentStatus = school.status;
  
  if (subscription) {
    if (subscription.plan === 'trial') {
      remainingTime = Math.max(0, subscription.trialEndDate - now);
    } else {
      remainingTime = subscription.subscriptionEndDate ? Math.max(0, subscription.subscriptionEndDate - now) : 0;
    }
  }
  
  return {
    token,
    role: 'school',
    school: {
      id: school._id,
      schoolName: school.schoolName || '',
      adminName: school.adminName || '',
      username: school.username || '',
      email: school.email,
      phone: school.phone || '',
      address: school.address || '',
      logo: school.logo || '',
      status: currentStatus,
      signUpDate: school.signUpDate,
      signUpTime: school.signUpTime,
      lastLoginDate: school.lastLoginDate,
      lastLoginTime: school.lastLoginTime
    },
    subscription: subscription ? {
      plan: subscription.plan,
      isActive: currentStatus === 'active' || currentStatus === 'trial',
      status: currentStatus,
      trialStartDate: subscription.trialStartDate,
      trialEndDate: subscription.trialEndDate,
      subscriptionStartDate: subscription.subscriptionStartDate,
      subscriptionEndDate: subscription.subscriptionEndDate,
      remainingTime: remainingTime
    } : null
  };
};

// Helper to ensure school has a subscription
const ensureSubscription = async (schoolId) => {
  let subscription = await Subscription.findOne({ school: schoolId });
  if (!subscription) {
    const now = new Date();
    const trialEnd = new Date(now);
    trialEnd.setDate(trialEnd.getDate() + 3);
    
    subscription = await Subscription.create({
      school: schoolId,
      plan: 'trial',
      trialStartDate: now,
      trialEndDate: trialEnd
    });
    await School.findByIdAndUpdate(schoolId, { subscription: subscription._id });
  }
  return subscription;
};

// Simulated Google auth (works without real Google credentials)
router.post('/google-simulate', async (req, res) => {
  try {
    const { email, name } = req.body;
    if (!email) {
      return res.status(400).json({ message: 'Email is required' });
    }

    let school = await School.findOne({ email });

    if (!school) {
      const now = new Date();
      school = await School.create({
        email,
        schoolName: name ? `${name}'s School` : email.split('@')[0] + "'s School",
        adminName: name || email.split('@')[0],
        isVerified: true,
        signUpDate: now,
        signUpTime: now,
        lastLoginDate: now,
        lastLoginTime: now,
        status: 'trial'
      });
      await ensureSubscription(school._id);
    } else {
      const now = new Date();
      school.lastLoginDate = now;
      school.lastLoginTime = now;
      await school.save();
    }

    const subscription = await ensureSubscription(school._id);
    const response = generateAuthResponse(school, subscription);
    res.json(response);
  } catch (error) {
    console.error('Google simulate error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Real Google OAuth Routes - only if credentials are properly configured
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
      scope: ['profile', 'email']
    }));

    router.get('/google/callback',
      passport.authenticate('google', { session: false }),
      async (req, res) => {
        try {
          if (!req.user) {
            return res.redirect(`${process.env.CLIENT_URL}/login?error=auth_failed`);
          }
          await ensureSubscription(req.user._id);
          const subscription = await Subscription.findOne({ school: req.user._id });
          const token = jwt.sign(
            { id: req.user._id, role: 'school' },
            process.env.JWT_SECRET,
            { expiresIn: '30d' }
          );
          
          const now = new Date();
          req.user.lastLoginDate = now;
          req.user.lastLoginTime = now;
          await req.user.save();
          
          res.redirect(`${process.env.CLIENT_URL}/auth/callback?token=${token}&role=school`);
        } catch (error) {
          console.error(error);
          res.redirect(`${process.env.CLIENT_URL}/login?error=server_error`);
        }
      }
    );
    console.log('Google OAuth routes registered');
  } catch (e) {
    console.log('Google OAuth routes not available:', e.message);
  }
} else {
  console.log('Google OAuth not configured - using simulated Google auth.');
}

// Fallback routes in case someone navigates to Google OAuth URLs directly
router.get('/google', (req, res) => {
  res.redirect(`${process.env.CLIENT_URL}/login?error=Google OAuth is not configured. Use email login or the simulated Google sign-in.`);
});

router.get('/google/callback', (req, res) => {
  res.redirect(`${process.env.CLIENT_URL}/login?error=Google OAuth is not configured.`);
});

router.get('/google/status', (req, res) => {
  res.json({ available: true, simulated: !hasGoogleCredentials });
});

const otpRateLimit = new Map();

// Simple signup: creates an admin/school account immediately (no email/OTP verification).
router.post('/register', async (req, res) => {
  try {
    const { username, email, password, schoolName, phone, adminName } = req.body;

    // The signup form sends a username; email stays supported for backwards compatibility.
    const uname = (username || email || '').toLowerCase().trim();

    if (!uname || !password) {
      return res.status(400).json({ message: 'Username and password are required' });
    }

    if (uname.length < 3) {
      return res.status(400).json({ message: 'Username must be at least 3 characters' });
    }

    if (/\s/.test(uname)) {
      return res.status(400).json({ message: 'Username cannot contain spaces' });
    }

    if (password.length < 4) {
      return res.status(400).json({ message: 'Password must be at least 4 characters' });
    }

    const schoolExists = await School.findOne({
      $or: [{ username: uname }, { email: uname }],
    });
    if (schoolExists) {
      return res.status(400).json({ message: 'This username is already taken. Please choose another or login.' });
    }

    // Store a real email if the username is one, otherwise generate a local one.
    const mail = uname.includes('@')
      ? uname
      : `${uname.replace(/[^a-z0-9._-]/g, '')}@school.local`;

    const now = new Date();
    const school = await School.create({
      username: uname,
      schoolName: schoolName || uname.split('@')[0] + "'s School",
      adminName: adminName || uname.split('@')[0],
      email: mail,
      password,
      phone: phone || '',
      isVerified: true,
      signUpDate: now,
      signUpTime: now,
      lastLoginDate: now,
      lastLoginTime: now,
      status: 'trial'
    });

    await ensureSubscription(school._id);

    res.status(201).json({
      message: 'Account created successfully. Please login with your username and password.',
      username: school.username,
    });
  } catch (error) {
    console.error('Registration error:', error);
    if (error.code === 11000) {
      return res.status(400).json({ message: 'This username is already taken. Please choose another.' });
    }
    res.status(500).json({ message: 'Server error during registration' });
  }
});

router.post('/verify-registration', async (req, res) => {
  try {
    const { email, otp } = req.body;
    if (!email || !otp) {
      return res.status(400).json({ message: 'Email and OTP are required' });
    }

    if (!/^\d{6}$/.test(otp)) {
      return res.status(400).json({ message: 'OTP must be a 6-digit number' });
    }

    const school = await School.findOne({ email: email.toLowerCase() });
    if (!school) {
      return res.status(404).json({ message: 'No account found with this email' });
    }

    if (school.isVerified) {
      return res.status(400).json({ message: 'Email is already verified. Please login.' });
    }

    if (!school.otp || !school.otpExpiry) {
      return res.status(400).json({ message: 'No OTP found. Please register again.' });
    }

    if (Date.now() > school.otpExpiry) {
      school.otp = undefined;
      school.otpExpiry = undefined;
      await school.save();
      return res.status(400).json({ message: 'OTP has expired. Please register again.' });
    }

    if (school.otp !== otp) {
      return res.status(400).json({ message: 'Invalid OTP. Please try again.' });
    }

    school.isVerified = true;
    school.otp = undefined;
    school.otpExpiry = undefined;
    await school.save();

    const subscription = await ensureSubscription(school._id);
    const fullSchool = await School.findById(school._id);
    const response = generateAuthResponse(fullSchool, subscription);

    res.status(200).json({
      message: 'Email verified successfully!',
      ...response,
    });
  } catch (error) {
    console.error('Verify registration error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/resend-registration-otp', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ message: 'Email is required' });
    }

    const school = await School.findOne({ email: email.toLowerCase() });
    if (!school) {
      return res.status(404).json({ message: 'No account found with this email' });
    }

    if (school.isVerified) {
      return res.status(400).json({ message: 'Email is already verified. Please login.' });
    }

    const rateKey = `otp_${email}`;
    const lastRequest = otpRateLimit.get(rateKey);
    if (lastRequest && Date.now() - lastRequest < 60000) {
      const waitSec = Math.ceil((60000 - (Date.now() - lastRequest)) / 1000);
      return res.status(429).json({ message: `Please wait ${waitSec}s before requesting again` });
    }
    otpRateLimit.set(rateKey, Date.now());

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    school.otp = otp;
    school.otpExpiry = Date.now() + 5 * 60 * 1000;
    await school.save();

    const message = `
      <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 30px; background: #0f0f15; border-radius: 16px; border: 1px solid #1e1b4b;">
        <h2 style="color: #fff; text-align: center; margin-bottom: 20px;">Verify Your Email</h2>
        <p style="color: #e2e8f0; font-size: 16px;">Your new verification OTP is:</p>
        <div style="background: #1e1b4b; border-radius: 12px; padding: 20px; text-align: center; margin: 20px 0;">
          <span style="color: #5e17eb; font-size: 36px; font-weight: bold; letter-spacing: 8px;">${otp}</span>
        </div>
        <p style="color: #94a3b8; font-size: 14px;">This OTP will expire in <strong style="color: #e2e8f0;">5 minutes</strong>.</p>
      </div>
    `;

    try {
      await sendEmail({
        email: school.email,
        subject: 'SchoolCRM - Verify Your Email',
        message
      });
    } catch (error) {
      console.error('Resend verification email error:', error);
    }

    console.log(`\n[RESEND OTP] ${school.email} => ${otp}\n`);

    res.status(200).json({
      message: 'OTP resent to your email',
      ...(process.env.NODE_ENV === 'development' && { otp }),
    });
  } catch (error) {
    console.error('Resend registration OTP error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { email, username, password } = req.body;
    const identifier = (username || email || '').toLowerCase().trim();

    if (!identifier || !password) {
      return res.status(400).json({ message: 'Username and password are required' });
    }

    // Super admin login
    if (identifier === (process.env.SUPER_ADMIN_EMAIL || '').toLowerCase() && password === process.env.SUPER_ADMIN_PASSWORD) {
      const token = jwt.sign({ role: 'superadmin', id: 'superadmin' }, process.env.JWT_SECRET, { expiresIn: '30d' });
      return res.json({ token, role: 'superadmin' });
    }

    const school = await School.findOne({
      $or: [{ username: identifier }, { email: identifier }],
    });
    if (!school) {
      return res.status(401).json({ message: 'No account found with this username. Please sign up first.' });
    }

    if (!school.password) {
      return res.status(401).json({ message: 'This account has no password set. Please contact the administrator.' });
    }

    if (!(await school.matchPassword(password))) {
      return res.status(401).json({ message: 'Invalid password. Please try again.' });
    }

    // Update last login time
    const now = new Date();
    school.lastLoginDate = now;
    school.lastLoginTime = now;
    await school.save();

    // No trial / subscription gating: every account gets full portal access.
    const response = generateAuthResponse(school, null);
    res.json(response);
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Server error during login' });
  }
});

router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ message: 'Email is required' });
    }

    const school = await School.findOne({ email });
    if (!school) {
      return res.status(404).json({ message: 'No account found with this email' });
    }

    const rateKey = `otp_${email}`;
    const lastRequest = otpRateLimit.get(rateKey);
    if (lastRequest && Date.now() - lastRequest < 60000) {
      const waitSec = Math.ceil((60000 - (Date.now() - lastRequest)) / 1000);
      return res.status(429).json({ message: `Please wait ${waitSec}s before requesting again` });
    }
    otpRateLimit.set(rateKey, Date.now());

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    school.otp = otp;
    school.otpExpiry = Date.now() + 5 * 60 * 1000;
    await school.save();

    const message = `
      <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 30px; background: #0f0f15; border-radius: 16px; border: 1px solid #1e1b4b;">
        <h2 style="color: #fff; text-align: center; margin-bottom: 20px;">Password Reset OTP</h2>
        <p style="color: #e2e8f0; font-size: 16px;">Hello,</p>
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
        email: school.email,
        subject: 'SchoolCRM - Password Reset OTP',
        message
      });
    } catch (error) {
      console.error('Forgot password email error:', error);
    }

    res.status(200).json({ message: 'OTP sent to your email' });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ message: 'Failed to send OTP. Please try again later.' });
  }
});

router.post('/verify-otp', async (req, res) => {
  try {
    const { email, otp } = req.body;
    if (!email || !otp) {
      return res.status(400).json({ message: 'Email and OTP are required' });
    }

    if (!/^\d{6}$/.test(otp)) {
      return res.status(400).json({ message: 'OTP must be a 6-digit number' });
    }

    const school = await School.findOne({ email });
    if (!school) {
      return res.status(404).json({ message: 'No account found with this email' });
    }

    if (!school.otp || !school.otpExpiry) {
      return res.status(400).json({ message: 'No OTP found. Please request a new one.' });
    }

    if (Date.now() > school.otpExpiry) {
      school.otp = undefined;
      school.otpExpiry = undefined;
      await school.save();
      return res.status(400).json({ message: 'OTP has expired. Please request a new one.' });
    }

    if (school.otp !== otp) {
      return res.status(400).json({ message: 'Invalid OTP. Please try again.' });
    }

    school.otp = undefined;
    school.otpExpiry = undefined;
    school.resetPasswordToken = 'otp-verified';
    school.resetPasswordExpiry = Date.now() + 5 * 60 * 1000;
    await school.save();

    res.status(200).json({ message: 'OTP verified successfully' });
  } catch (error) {
    console.error('Verify OTP error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/reset-password-otp', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    if (password.length < 4) {
      return res.status(400).json({ message: 'Password must be at least 4 characters' });
    }

    const school = await School.findOne({ email });
    if (!school) {
      return res.status(404).json({ message: 'No account found with this email' });
    }

    if (school.resetPasswordToken !== 'otp-verified' || !school.resetPasswordExpiry || Date.now() > school.resetPasswordExpiry) {
      return res.status(400).json({ message: 'OTP verification expired. Please verify OTP again.' });
    }

    school.password = password;
    school.resetPasswordToken = undefined;
    school.resetPasswordExpiry = undefined;
    school.otp = undefined;
    school.otpExpiry = undefined;
    await school.save();

    res.status(200).json({ message: 'Password reset successful. You can now login.' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get subscription status
router.get('/subscription/status', async (req, res) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) {
      return res.status(401).json({ message: 'Not authorized' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    if (decoded.role === 'superadmin') {
      return res.json({ 
        plan: 'superadmin', 
        isActive: true, 
        remainingTime: 9999999999999 
      });
    }

    const school = await School.findById(decoded.id);

    if (!school) {
      return res.status(404).json({ message: 'School not found' });
    }

    // Auto-create subscription if missing
    let subscription = await Subscription.findOne({ school: school._id });
    if (!subscription) {
      subscription = await ensureSubscription(decoded.id);
    }

    const now = new Date();
    let isActive = true;
    let statusMessage = '';
    let remainingTime = 0;
    let currentStatus = school.status;

    if (subscription.plan === 'trial') {
      if (now > subscription.trialEndDate) {
        isActive = false;
        statusMessage = 'Trial expired';
        currentStatus = 'expired';
        if (school.status !== 'expired') {
          school.status = 'expired';
          await school.save();
        }
      } else {
        remainingTime = subscription.trialEndDate - now;
      }
    } else {
      if (!subscription.subscriptionEndDate || now > subscription.subscriptionEndDate) {
        isActive = false;
        statusMessage = 'Subscription expired';
        currentStatus = 'expired';
        if (school.status !== 'expired') {
          school.status = 'expired';
          await school.save();
        }
      } else {
        remainingTime = subscription.subscriptionEndDate - now;
      }
    }

    if (school.status === 'suspended') {
      isActive = false;
      currentStatus = 'suspended';
    }

    // Check for latest rejection reason
    let rejectionReason = null;
    if (currentStatus !== 'active') {
      const latestRejectedPayment = await Payment.findOne({ 
        school: school._id, 
        paymentStatus: 'rejected' 
      }).sort({ createdAt: -1 });
      if (latestRejectedPayment) {
        rejectionReason = latestRejectedPayment.rejectionReason;
      }
    }

    res.json({
      plan: subscription.plan,
      isActive,
      statusMessage,
      remainingTime,
      trialStartDate: subscription.trialStartDate,
      trialEndDate: subscription.trialEndDate,
      subscriptionStartDate: subscription.subscriptionStartDate,
      subscriptionEndDate: subscription.subscriptionEndDate,
      status: currentStatus,
      rejectionReason,
      plans: PLANS
    });
  } catch (error) {
    console.error('Subscription status error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
