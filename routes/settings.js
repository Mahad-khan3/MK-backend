const express = require('express');
const router = express.Router();
const { protect, requireAdmin, invalidateSchoolCache } = require('../middleware/auth');
const School = require('../models/School');
const User = require('../models/User');
const multer = require('multer');
const path = require('path');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normalize = (value) => String(value || '').toLowerCase().trim().replace(/\s+/g, ' ');

const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024, files: 2 },
  fileFilter: (req, file, cb) => {
    const allowed = /jpeg|jpg|png|gif|webp|svg/;
    const ext = allowed.test(path.extname(file.originalname).toLowerCase());
    const mime = allowed.test(file.mimetype);
    if (ext && mime) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (png, jpg, jpeg, gif, webp, svg) are allowed'));
    }
  }
});

const emailConfigured = () => Boolean(process.env.EMAIL_WEBHOOK_URL && process.env.EMAIL_WEBHOOK_URL !== 'YOUR_WEBHOOK_URL');

const settingsPayload = (school) => ({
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
  status: school.status,
  passwordChangedAt: school.passwordChangedAt,
  lastLoginDate: school.lastLoginDate,
  lastLoginTime: school.lastLoginTime,
  timezone: school.timezone || 'Asia/Karachi',
  salaryConfig: { dueDay: school.salaryConfig?.dueDay || 1 },
  emailConfigured: emailConfigured(),
});

router.use(protect, requireAdmin);

router.get('/', async (req, res) => {
  try {
    const school = await School.findById(req.user._id);
    if (!school) {
      return res.status(404).json({ message: 'School not found' });
    }
    res.json(settingsPayload(school));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/', (req, res) => {
  upload.fields([
    { name: 'logo', maxCount: 1 },
    { name: 'profilePicture', maxCount: 1 },
  ])(req, res, async (err) => {
    if (err) {
      console.error('Multer error:', err.message);
      return res.status(400).json({ message: err.message || 'File upload failed' });
    }
    try {
      const body = req.body || {};
      const schoolName = String(body.schoolName || '').trim();
      const adminName = String(body.adminName || '').trim();
      const username = normalize(body.username);
      const email = normalize(body.email);
      const phone = String(body.phone || '').trim();
      const address = String(body.address || '').trim();
      const timezone = String(body.timezone ?? '').trim();
      const salaryConfig = body.salaryConfig;

      if (!schoolName) return res.status(400).json({ message: 'School name is required' });
      if (!adminName) return res.status(400).json({ message: 'Admin name is required' });
      if (email && !EMAIL_RE.test(email)) return res.status(400).json({ message: 'Enter a valid admin email address' });
      if (username.length < 2) {
        return res.status(400).json({ message: 'Username must be at least 2 characters' });
      }
      if (timezone) {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: timezone });
        } catch (error) {
          return res.status(400).json({ message: 'Invalid timezone' });
        }
      }
      let salaryDueDay;
      if (salaryConfig !== undefined && salaryConfig?.dueDay !== undefined && salaryConfig?.dueDay !== '') {
        salaryDueDay = Number(salaryConfig.dueDay);
        if (!Number.isInteger(salaryDueDay) || salaryDueDay < 1 || salaryDueDay > 28) {
          return res.status(400).json({ message: 'Salary due day must be between 1 and 28' });
        }
      }

      const conflictFields = [{ username }];
      if (email) conflictFields.unshift({ email });
      const schoolConflict = await School.findOne({ _id: { $ne: req.user._id }, $or: conflictFields });
      const userConflict = await User.findOne({ school: req.user._id, $or: [...conflictFields, { userId: username }] });
      if (schoolConflict || userConflict) {
        return res.status(400).json({ message: 'This email or username is already in use by another account' });
      }

      const updateData = {
        schoolName,
        adminName,
        accountName: username,
        username,
        phone,
        address,
        ...(email ? { email } : {}),
        ...(timezone ? { timezone } : {}),
        ...(salaryDueDay !== undefined ? { salaryConfig: { dueDay: salaryDueDay } } : {}),
      };
      const logoFile = req.files?.logo?.[0];
      const profileFile = req.files?.profilePicture?.[0];
      if (logoFile) {
        updateData.logo = `data:${logoFile.mimetype};base64,${logoFile.buffer.toString('base64')}`;
      }
      if (profileFile) {
        updateData.profilePicture = `data:${profileFile.mimetype};base64,${profileFile.buffer.toString('base64')}`;
      }

      const school = await School.findByIdAndUpdate(
        req.user._id,
        updateData,
        { new: true, runValidators: true }
      );
      if (!school) return res.status(404).json({ message: 'School not found' });

      invalidateSchoolCache(req.user._id);
      res.json(settingsPayload(school));
    } catch (error) {
      console.error('Settings update error:', error);
      if (error.code === 11000) {
        return res.status(400).json({ message: 'This email or username is already in use' });
      }
      res.status(500).json({ message: 'Failed to save settings: ' + error.message });
    }
  });
});

router.post('/change-password', async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: 'Current password and new password are required' });
    }
    if (String(newPassword).length < 8) {
      return res.status(400).json({ message: 'New password must be at least 8 characters' });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }

    const school = await School.findById(req.user._id);
    if (!school) return res.status(404).json({ message: 'School not found' });
    if (!(await school.matchPassword(currentPassword))) {
      return res.status(400).json({ message: 'Current password is incorrect' });
    }

    school.password = newPassword;
    school.passwordChangedAt = new Date();
    school.tokenVersion = Number(school.tokenVersion || 0) + 1;
    await school.save();
    invalidateSchoolCache(school._id);

    res.json({ message: 'Password changed successfully' });
  } catch (error) {
    console.error('Settings password error:', error);
    res.status(500).json({ message: 'Failed to change password' });
  }
});

module.exports = router;
