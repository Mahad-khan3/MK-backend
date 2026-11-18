const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const School = require('../models/School');
const Subscription = require('../models/Subscription');

router.get('/', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const schools = await School.find().populate('subscription');
    res.json(schools);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id/subscription', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const { plan, isActive } = req.body;
    const school = await School.findById(req.params.id);
    if (!school) {
      return res.status(404).json({ message: 'School not found' });
    }
    let subscription = await Subscription.findOne({ school: school._id });
    if (!subscription) {
      subscription = await Subscription.create({ school: school._id });
    }
    if (plan) subscription.plan = plan;
    if (typeof isActive !== 'undefined') subscription.isActive = isActive;
    await subscription.save();
    res.json(subscription);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/:id', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const school = await School.findById(req.params.id);
    if (!school) {
      return res.status(404).json({ message: 'School not found' });
    }
    await Subscription.deleteMany({ school: school._id });
    await School.findByIdAndDelete(req.params.id);
    res.json({ message: 'School deleted successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
