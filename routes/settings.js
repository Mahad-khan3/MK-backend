const express = require('express');
const router = express.Router();
const { protect, requireActiveSubscription } = require('../middleware/auth');
const School = require('../models/School');
const multer = require('multer');
const path = require('path');

const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 },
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

router.get('/', protect, requireActiveSubscription, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const school = await School.findById(req.user._id).select('schoolName logo address phone');
    if (!school) {
      return res.status(404).json({ message: 'School not found' });
    }
    res.json(school);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/', protect, requireActiveSubscription, (req, res) => {
  upload.single('logo')(req, res, async (err) => {
    if (err) {
      console.error('Multer error:', err.message);
      return res.status(400).json({ message: err.message || 'File upload failed' });
    }
    try {
      if (req.user.role === 'superadmin') {
        return res.status(403).json({ message: 'Not authorized' });
      }
      const { schoolName, address, phone, password } = req.body;
      const updateData = {};
      if (schoolName !== undefined) updateData.schoolName = schoolName;
      if (address !== undefined) updateData.address = address;
      if (phone !== undefined) updateData.phone = phone;
      if (req.file) {
        const base64 = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
        updateData.logo = base64;
      }

      const school = await School.findByIdAndUpdate(
        req.user._id,
        updateData,
        { new: true, runValidators: true }
      ).select('-password');

      if (!school) {
        return res.status(404).json({ message: 'School not found' });
      }

      if (password) {
        school.password = password;
        await school.save();
      }

      res.json({
        id: school._id,
        schoolName: school.schoolName || '',
        address: school.address || '',
        phone: school.phone || '',
        logo: school.logo || '',
      });
    } catch (error) {
      console.error('Settings update error:', error);
      res.status(500).json({ message: 'Failed to save settings: ' + error.message });
    }
  });
});

module.exports = router;
