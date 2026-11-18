const express = require('express');
const router = express.Router();
const { protect, requireActiveSubscription } = require('../middleware/auth');
const Student = require('../models/Student');
const FeeHistory = require('../models/FeeHistory');
const School = require('../models/School');

router.get('/', protect, requireActiveSubscription, async (req, res) => {
  try {
    let students;
    if (req.user.role === 'superadmin') {
      students = await Student.find().populate('school', 'schoolName');
    } else {
      students = await Student.find({ school: req.user._id });
    }
    res.json(students);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/', protect, requireActiveSubscription, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const student = await Student.create({
      ...req.body,
      school: req.user._id,
    });
    res.status(201).json(student);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id', protect, requireActiveSubscription, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const student = await Student.findById(req.params.id);
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }
    if (student.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const updatedStudent = await Student.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json(updatedStudent);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/:id', protect, requireActiveSubscription, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const student = await Student.findById(req.params.id);
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }
    if (student.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    await Student.findByIdAndDelete(req.params.id);
    await FeeHistory.deleteMany({ student: req.params.id });
    res.json({ message: 'Student deleted' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id', protect, async (req, res) => {
  try {
    const student = await Student.findById(req.params.id).populate('school', 'schoolName');
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }
    if (req.user.role !== 'superadmin' && student.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const now = new Date();
    const currentMonth = months[now.getMonth()];
    const currentYear = now.getFullYear();
    const feeHistory = await FeeHistory.find({ student: req.params.id }).sort({ year: -1, monthIndex: -1 });
    const currentFee = feeHistory.find(f => f.month === currentMonth && f.year === currentYear);
    const totalDue = feeHistory.reduce((sum, f) => sum + (f.remainingAmount || 0), 0);
    const school = await School.findById(student.school);
    res.json({
      student,
      school: school ? { schoolName: school.schoolName, address: school.address, phone: school.phone, logo: school.logo } : null,
      feeHistory,
      currentMonthStatus: currentFee || { month: currentMonth, year: currentYear, monthlyFee: student.monthlyFee, paidAmount: 0, remainingAmount: student.monthlyFee, paymentStatus: 'Unpaid' },
      totalDue,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
