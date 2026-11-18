const express = require('express');
const router = express.Router();
const { protect, requireActiveSubscription } = require('../middleware/auth');
const Teacher = require('../models/Teacher');
const SalaryHistory = require('../models/SalaryHistory');

router.get('/', protect, requireActiveSubscription, async (req, res) => {
  try {
    let teachers;
    if (req.user.role === 'superadmin') {
      teachers = await Teacher.find().populate('school', 'schoolName');
    } else {
      teachers = await Teacher.find({ school: req.user._id });
    }
    res.json(teachers);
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
    const teacher = await Teacher.create({
      ...req.body,
      school: req.user._id,
    });
    res.status(201).json(teacher);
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
    const teacher = await Teacher.findById(req.params.id);
    if (!teacher) {
      return res.status(404).json({ message: 'Teacher not found' });
    }
    if (teacher.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const updatedTeacher = await Teacher.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json(updatedTeacher);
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
    const teacher = await Teacher.findById(req.params.id);
    if (!teacher) {
      return res.status(404).json({ message: 'Teacher not found' });
    }
    if (teacher.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    await Teacher.findByIdAndDelete(req.params.id);
    await SalaryHistory.deleteMany({ teacher: req.params.id });
    res.json({ message: 'Teacher deleted' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
