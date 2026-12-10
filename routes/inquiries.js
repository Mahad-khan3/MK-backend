const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const Inquiry = require('../models/Inquiry');
const Student = require('../models/Student');

const clean = (value) => String(value ?? '').trim();
const escapeRegex = (value) => clean(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const denySuperadmin = (req, res) => {
  if (req.user.role === 'superadmin') {
    res.status(403).json({ message: 'Not authorized' });
    return true;
  }
  return false;
};

async function ownedInquiry(req, res) {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    res.status(400).json({ message: 'Invalid inquiry id' });
    return null;
  }
  const inquiry = await Inquiry.findOne({ _id: req.params.id, school: req.user._id, isDeleted: false });
  if (!inquiry) {
    res.status(404).json({ message: 'Inquiry not found' });
    return null;
  }
  return inquiry;
}

router.get('/summary', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const rows = await Inquiry.find({ school: req.user._id, isDeleted: false }).select('status');
    const counts = { New: 0, Contacted: 0, Converted: 0, Closed: 0, total: rows.length };
    rows.forEach((row) => { if (counts[row.status] !== undefined) counts[row.status] += 1; });
    res.json(counts);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const filter = { school: req.user._id, isDeleted: false };
    if (clean(req.query.status)) filter.status = clean(req.query.status);
    const term = escapeRegex(req.query.search);
    if (term) {
      filter.$or = [
        { studentName: { $regex: term, $options: 'i' } },
        { parentName: { $regex: term, $options: 'i' } },
        { phone: { $regex: term, $options: 'i' } },
        { classInterested: { $regex: term, $options: 'i' } },
      ];
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const inquiries = await Inquiry.find(filter).sort({ createdAt: -1 }).limit(limit);
    res.json(inquiries);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const body = req.body || {};
    if (!clean(body.studentName)) return res.status(400).json({ message: 'Student name is required' });
    if (!clean(body.phone)) return res.status(400).json({ message: 'Phone number is required' });
    const inquiry = await Inquiry.create({
      school: req.user._id,
      studentName: clean(body.studentName),
      parentName: clean(body.parentName),
      phone: clean(body.phone),
      email: clean(body.email),
      classInterested: clean(body.classInterested),
      source: clean(body.source) || 'Walk-in',
      status: clean(body.status) || 'New',
      followUpDate: body.followUpDate || undefined,
      notes: clean(body.notes),
      createdBy: req.user._id,
    });
    res.status(201).json(inquiry);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || 'Failed to save inquiry' });
  }
});

router.patch('/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    const inquiry = await ownedInquiry(req, res);
    if (!inquiry) return;
    const body = req.body || {};
    const allowed = ['studentName', 'parentName', 'phone', 'email', 'classInterested', 'source', 'status', 'notes'];
    allowed.forEach((field) => {
      if (body[field] !== undefined) inquiry[field] = clean(body[field]);
    });
    if (body.followUpDate !== undefined) inquiry.followUpDate = body.followUpDate || undefined;
    if (body.convertedStudent !== undefined) {
      const convertedStudentId = clean(body.convertedStudent);
      if (!convertedStudentId) {
        inquiry.convertedStudent = undefined;
      } else {
        if (!mongoose.Types.ObjectId.isValid(convertedStudentId)) {
          return res.status(400).json({ message: 'Invalid converted student id' });
        }
        const student = await Student.findOne({ _id: convertedStudentId, school: req.schoolId });
        if (!student) return res.status(404).json({ message: 'Converted student not found in this school' });
        inquiry.convertedStudent = student._id;
      }
    }
    await inquiry.save();
    res.json(inquiry);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || 'Failed to update inquiry' });
  }
});

router.delete('/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    const inquiry = await ownedInquiry(req, res);
    if (!inquiry) return;
    inquiry.isDeleted = true;
    await inquiry.save();
    res.json({ message: 'Inquiry removed' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
