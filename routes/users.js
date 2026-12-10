const express = require('express');
const router = express.Router();
const { protect, requireAdmin, invalidateSchoolCache } = require('../middleware/auth');
const School = require('../models/School');
const User = require('../models/User');
const Student = require('../models/Student');
const Employee = require('../models/Employee');
const { generateTemporaryPassword } = require('../utils/passwords');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = ['employee', 'parent', 'principal', 'accountant', 'receptionist'];
const LINKED_MODELS = { Student, Employee };

const normalize = (value) => String(value || '').toLowerCase().trim();

const userPayload = (user) => ({
  id: user._id,
  name: user.name,
  username: user.username,
  userId: user.userId || user.username,
  email: user.email || '',
  phone: user.phone || '',
  role: user.role,
  linkedModel: user.linkedModel || '',
  linkedId: user.linkedId || null,
  status: user.status,
  mustChangePassword: Boolean(user.mustChangePassword),
  passwordChangedAt: user.passwordChangedAt,
  lastLoginDate: user.lastLoginDate,
  lastLoginTime: user.lastLoginTime,
  createdAt: user.createdAt,
});

const validateUnique = async (schoolId, { username, email, userId, excludeId }) => {
  if (username) {
    const school = await School.findOne({ username, ...(excludeId ? { _id: { $ne: excludeId } } : {}) });
    const user = await User.findOne({ school: schoolId, username, ...(excludeId ? { _id: { $ne: excludeId } } : {}) });
    if (school || user) return 'This username is already in use';
  }
  if (email) {
    const school = await School.findOne({ email, ...(excludeId ? { _id: { $ne: excludeId } } : {}) });
    const user = await User.findOne({ school: schoolId, email, ...(excludeId ? { _id: { $ne: excludeId } } : {}) });
    if (school || user) return 'This email is already in use';
  }
  if (userId) {
    const user = await User.findOne({ school: schoolId, userId, ...(excludeId ? { _id: { $ne: excludeId } } : {}) });
    if (user) return 'This user ID is already in use';
  }
  return null;
};

const verifyLinkedRecord = async (schoolId, linkedModel, linkedId) => {
  if (!linkedModel || !linkedId) return { ok: true, linkedModel: null, linkedId: null };
  const Model = LINKED_MODELS[linkedModel];
  if (!Model) return { ok: false, message: 'Invalid linked record type' };
  const record = await Model.findOne({ _id: linkedId, school: schoolId });
  if (!record) return { ok: false, message: 'Linked record not found in this school' };
  return { ok: true, linkedModel, linkedId };
};

router.use(protect, requireAdmin);

router.get('/', async (req, res) => {
  try {
    const accounts = await User.find({ school: req.user._id }).sort({ createdAt: -1 });
    const school = await School.findById(req.user._id).select('adminName username email role status lastLoginDate lastLoginTime createdAt');
    res.json({
      primaryAdmin: school ? {
        id: school._id,
        name: school.adminName || school.schoolName || '',
        username: school.username || '',
        userId: school.username || '',
        email: school.email || '',
        role: 'school_admin',
        status: school.status === 'suspended' || school.status === 'expired' ? 'inactive' : 'active',
        isPrimaryAdmin: true,
        lastLoginDate: school.lastLoginDate,
        createdAt: school.createdAt,
      } : null,
      users: accounts.map(userPayload),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/', async (req, res) => {
  try {
    const body = req.body || {};
    const role = normalize(body.role);
    const name = String(body.name || '').trim();
    const email = normalize(body.email);
    const phone = String(body.phone || '').trim();
    const requestedUsername = normalize(body.username || body.userId);
    const userId = normalize(body.userId || requestedUsername);

    if (!ROLES.includes(role)) return res.status(400).json({ message: 'Select a valid account role' });
    if (!name) return res.status(400).json({ message: 'Account holder name is required' });
    if (email && !EMAIL_RE.test(email)) return res.status(400).json({ message: 'Enter a valid email address' });

    const linked = await verifyLinkedRecord(req.user._id, body.linkedModel, body.linkedId);
    if (!linked.ok) return res.status(400).json({ message: linked.message });

    let username = requestedUsername;
    if (!username && linked.linkedModel === 'Student' && linked.linkedId) {
      const student = await Student.findById(linked.linkedId).select('studentId');
      username = normalize(student?.studentId);
    }
    if (!username) username = normalize(name).replace(/[^a-z0-9._-]+/g, '.').replace(/^\.+|\.+$/g, '');
    if (username.length < 3 || /\s/.test(username)) {
      return res.status(400).json({ message: 'Username must be at least 3 characters and cannot contain spaces' });
    }

    const conflict = await validateUnique(req.user._id, { username, email, userId: userId || username });
    if (conflict) return res.status(400).json({ message: conflict });

    if (linked.linkedModel === 'Student' && linked.linkedId) {
      const existingLink = await User.findOne({ school: req.user._id, linkedModel: 'Student', linkedId: linked.linkedId });
      if (existingLink) return res.status(400).json({ message: 'This student already has a login account' });
    }

    const temporaryPassword = String(body.password || '').trim() || generateTemporaryPassword();
    if (temporaryPassword.length < 8) {
      return res.status(400).json({ message: 'Temporary password must be at least 8 characters' });
    }

    const user = await User.create({
      school: req.user._id,
      role,
      name,
      username,
      userId: userId || username,
      email,
      phone,
      password: temporaryPassword,
      linkedModel: linked.linkedModel,
      linkedId: linked.linkedId,
      status: 'active',
      mustChangePassword: true,
      passwordChangedAt: new Date(),
      createdBy: req.user._id,
    });

    res.status(201).json({
      user: userPayload(user),
      credentials: {
        username: user.username,
        userId: user.userId || user.username,
        temporaryPassword,
      },
      message: 'Account created. Save the temporary password now; it will not be shown again.',
    });
  } catch (error) {
    console.error('Create user error:', error);
    if (error.code === 11000) return res.status(400).json({ message: 'Username, email or user ID is already in use' });
    res.status(500).json({ message: 'Failed to create account' });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const user = await User.findOne({ _id: req.params.id, school: req.user._id });
    if (!user) return res.status(404).json({ message: 'Account not found' });

    const body = req.body || {};
    const next = {
      name: body.name !== undefined ? String(body.name).trim() : user.name,
      email: body.email !== undefined ? normalize(body.email) : user.email,
      phone: body.phone !== undefined ? String(body.phone).trim() : user.phone,
      role: body.role !== undefined ? normalize(body.role) : user.role,
      status: body.status !== undefined ? normalize(body.status) : user.status,
    };
    if (!next.name) return res.status(400).json({ message: 'Account holder name is required' });
    if (!ROLES.includes(next.role)) return res.status(400).json({ message: 'Select a valid account role' });
    if (!['active', 'inactive', 'suspended'].includes(next.status)) return res.status(400).json({ message: 'Invalid account status' });
    if (next.email && !EMAIL_RE.test(next.email)) return res.status(400).json({ message: 'Enter a valid email address' });

    const linked = await verifyLinkedRecord(req.user._id, body.linkedModel ?? user.linkedModel, body.linkedId ?? user.linkedId);
    if (!linked.ok) return res.status(400).json({ message: linked.message });

    const conflict = await validateUnique(req.user._id, { email: next.email, excludeId: user._id });
    if (conflict) return res.status(400).json({ message: conflict });

    user.name = next.name;
    user.email = next.email;
    user.phone = next.phone;
    user.role = next.role;
    user.status = next.status;
    user.linkedModel = linked.linkedModel;
    user.linkedId = linked.linkedId;
    await user.save();

    res.json(userPayload(user));
  } catch (error) {
    console.error('Update user error:', error);
    if (error.code === 11000) return res.status(400).json({ message: 'Email is already in use' });
    res.status(500).json({ message: 'Failed to update account' });
  }
});

router.post('/:id/reset-password', async (req, res) => {
  try {
    const user = await User.findOne({ _id: req.params.id, school: req.user._id });
    if (!user) return res.status(404).json({ message: 'Account not found' });
    const temporaryPassword = generateTemporaryPassword();
    user.password = temporaryPassword;
    user.mustChangePassword = true;
    user.passwordChangedAt = new Date();
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();

    res.json({
      message: 'Temporary password generated. Share it securely and ask the user to change it after login.',
      credentials: {
        username: user.username,
        userId: user.userId || user.username,
        temporaryPassword,
      },
    });
  } catch (error) {
    console.error('Reset user password error:', error);
    res.status(500).json({ message: 'Failed to reset password' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const user = await User.findOne({ _id: req.params.id, school: req.user._id });
    if (!user) return res.status(404).json({ message: 'Account not found' });
    user.status = 'inactive';
    await user.save();
    res.json({ message: 'Account deactivated. Login records and linked data were preserved.' });
  } catch (error) {
    console.error('Deactivate user error:', error);
    res.status(500).json({ message: 'Failed to deactivate account' });
  }
});

module.exports = router;
