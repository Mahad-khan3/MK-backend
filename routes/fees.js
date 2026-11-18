const express = require('express');
const router = express.Router();
const { protect, requireActiveSubscription } = require('../middleware/auth');
const FeeHistory = require('../models/FeeHistory');
const Receipt = require('../models/Receipt');
const Student = require('../models/Student');
const School = require('../models/School');
const crypto = require('crypto');

function getMonthIndex(month) {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return months.indexOf(month);
}

router.get('/', protect, requireActiveSubscription, async (req, res) => {
  try {
    const { month, year } = req.query;
    let query = {};
    if (req.user.role !== 'superadmin') {
      query.school = req.user._id;
    }
    if (month && year) {
      query.month = month;
      query.year = parseInt(year);
    }
    const fees = await FeeHistory.find(query)
      .populate('student', 'name fatherName class section monthlyFee')
      .sort({ createdAt: -1 });
    res.json(fees);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/student/:studentId', protect, requireActiveSubscription, async (req, res) => {
  try {
    let query = { student: req.params.studentId };
    if (req.user.role !== 'superadmin') {
      query.school = req.user._id;
    }
    const feeHistory = await FeeHistory.find(query).sort({ year: -1, month: -1 });
    res.json(feeHistory);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/student/:studentId/summary', protect, requireActiveSubscription, async (req, res) => {
  try {
    const student = await Student.findById(req.params.studentId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (req.user.role !== 'superadmin' && student.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const feeHistory = await FeeHistory.find({ student: req.params.studentId }).sort({ year: 1, month: 1 });
    const school = await School.findById(student.school);
    const now = new Date();
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const currentMonth = months[now.getMonth()];
    const currentYear = now.getFullYear();
    const currentFee = feeHistory.find(f => f.month === currentMonth && f.year === currentYear);
    const totalDue = feeHistory.reduce((sum, f) => sum + (f.remainingAmount || 0), 0);
    const totalPaid = feeHistory.reduce((sum, f) => sum + (f.paidAmount || 0), 0);
    res.json({
      student,
      school: school ? { schoolName: school.schoolName, address: school.address, phone: school.phone, logo: school.logo } : null,
      feeHistory,
      currentMonthStatus: currentFee || { month: currentMonth, year: currentYear, monthlyFee: student.monthlyFee, paidAmount: 0, remainingAmount: student.monthlyFee, paymentStatus: 'Unpaid' },
      totalDue,
      totalPaid,
    });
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
    const { student, month, year, monthlyFee, paidAmount } = req.body;
    const studentDoc = await Student.findById(student);
    if (!studentDoc || studentDoc.school.toString() !== req.user._id.toString()) {
      return res.status(404).json({ message: 'Student not found' });
    }
    const monthIndex = getMonthIndex(month);
    const previousFees = await FeeHistory.find({
      student,
      school: req.user._id,
      $or: [
        { year: { $lt: year } },
        { year: year, monthIndex: { $lt: monthIndex } }
      ]
    });
    const previousDue = previousFees.reduce((acc, fee) => acc + fee.remainingAmount, 0);
    const remainingAmount = (monthlyFee || studentDoc.monthlyFee) - (paidAmount || 0);
    let paymentStatus = 'Unpaid';
    if (paidAmount >= (monthlyFee || studentDoc.monthlyFee)) {
      paymentStatus = 'Paid';
    } else if (paidAmount > 0) {
      paymentStatus = 'Partially Paid';
    }
    const receiptNumber = crypto.randomBytes(8).toString('hex').toUpperCase();
    const existingFee = await FeeHistory.findOne({
      school: req.user._id,
      student,
      month,
      year: parseInt(year),
    });
    let feeHistory;
    if (existingFee) {
      existingFee.monthlyFee = monthlyFee || studentDoc.monthlyFee;
      existingFee.paidAmount = (existingFee.paidAmount || 0) + (paidAmount || 0);
      existingFee.remainingAmount = (monthlyFee || studentDoc.monthlyFee) - existingFee.paidAmount;
      existingFee.paymentStatus = existingFee.paidAmount >= (monthlyFee || studentDoc.monthlyFee) ? 'Paid' : existingFee.paidAmount > 0 ? 'Partially Paid' : 'Unpaid';
      existingFee.paymentDate = new Date();
      existingFee.receiptNumber = receiptNumber;
      feeHistory = await existingFee.save();
    } else {
      feeHistory = await FeeHistory.create({
        school: req.user._id,
        student,
        month,
        year: parseInt(year),
        monthIndex,
        monthlyFee: monthlyFee || studentDoc.monthlyFee,
        paidAmount: paidAmount || 0,
        remainingAmount,
        paymentStatus,
        paymentDate: new Date(),
        receiptNumber,
      });
    }
    await Receipt.create({
      school: req.user._id,
      student,
      feeHistory: feeHistory._id,
      receiptNumber,
    });
    res.status(201).json({ feeHistory, previousDue, totalDue: previousDue + remainingAmount });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/pay-all/:studentId', protect, requireActiveSubscription, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const student = await Student.findById(req.params.studentId);
    if (!student || student.school.toString() !== req.user._id.toString()) {
      return res.status(404).json({ message: 'Student not found' });
    }
    const unpaidFees = await FeeHistory.find({
      student: req.params.studentId,
      school: req.user._id,
      remainingAmount: { $gt: 0 }
    });
    if (unpaidFees.length > 0) {
      const ids = unpaidFees.map(f => f._id);
      await FeeHistory.updateMany(
        { _id: { $in: ids } },
        [{ $set: { paidAmount: '$monthlyFee', remainingAmount: 0, paymentStatus: 'Paid', paymentDate: new Date() } }]
      );
    }
    res.json({ message: 'All fees cleared', count: unpaidFees.length });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/bulk-update', protect, requireActiveSubscription, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const { updates } = req.body;
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({ message: 'No updates provided' });
    }
    const feeIds = updates.map(u => u.feeId);
    const fees = await FeeHistory.find({ _id: { $in: feeIds }, school: req.user._id }).populate('student');
    const feeMap = {};
    fees.forEach(f => { feeMap[f._id.toString()] = f; });

    const bulkOps = [];
    const updatedDocs = [];
    for (const { feeId, paymentStatus } of updates) {
      const fee = feeMap[feeId];
      if (!fee) continue;
      const monthlyFeeVal = fee.monthlyFee || fee.student.monthlyFee;
      const updateFields = { paymentDate: new Date() };

      if (paymentStatus === 'Paid') {
        updateFields.paidAmount = monthlyFeeVal;
        updateFields.remainingAmount = 0;
        updateFields.paymentStatus = 'Paid';
        if (!fee.receiptNumber) updateFields.receiptNumber = crypto.randomBytes(8).toString('hex').toUpperCase();
      } else if (paymentStatus === 'Unpaid') {
        updateFields.paidAmount = 0;
        updateFields.remainingAmount = monthlyFeeVal;
        updateFields.paymentStatus = 'Unpaid';
        updateFields.receiptNumber = null;
      } else if (paymentStatus === 'Partially Paid') {
        updateFields.remainingAmount = monthlyFeeVal - (fee.paidAmount || 0);
        updateFields.paymentStatus = fee.paidAmount >= monthlyFeeVal ? 'Paid' : fee.paidAmount > 0 ? 'Partially Paid' : 'Unpaid';
      }

      bulkOps.push({ updateOne: { filter: { _id: fee._id }, update: { $set: updateFields } } });
      updatedDocs.push({ ...fee.toObject(), ...updateFields });
    }

    if (bulkOps.length > 0) {
      await FeeHistory.bulkWrite(bulkOps);
    }
    res.json({ message: `${updatedDocs.length} fee(s) updated`, results: updatedDocs });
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
    const { paidAmount, paymentStatus } = req.body;
    const fee = await FeeHistory.findById(req.params.id).populate('student');
    if (!fee) return res.status(404).json({ message: 'Fee record not found' });
    if (fee.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const monthlyFeeVal = fee.monthlyFee || fee.student.monthlyFee;

    if (paymentStatus === 'Paid') {
      fee.paidAmount = monthlyFeeVal;
      fee.remainingAmount = 0;
      fee.paymentStatus = 'Paid';
      fee.receiptNumber = fee.receiptNumber || crypto.randomBytes(8).toString('hex').toUpperCase();
    } else if (paymentStatus === 'Unpaid') {
      fee.paidAmount = 0;
      fee.remainingAmount = monthlyFeeVal;
      fee.paymentStatus = 'Unpaid';
      fee.receiptNumber = undefined;
    } else if (paidAmount !== undefined) {
      const paidAmt = Number(paidAmount);
      fee.paidAmount = paidAmt;
      fee.remainingAmount = monthlyFeeVal - paidAmt;
      fee.paymentStatus = paidAmt >= monthlyFeeVal ? 'Paid' : paidAmt > 0 ? 'Partially Paid' : 'Unpaid';
      if (paidAmt === 0) fee.receiptNumber = undefined;
    }

    fee.paymentDate = new Date();
    await fee.save();
    res.json(fee);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/summary/:month/:year', protect, requireActiveSubscription, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const { month, year } = req.params;
    const fees = await FeeHistory.find({
      school: req.user._id,
      month,
      year: parseInt(year),
    });
    const paid = fees.filter(f => f.paymentStatus === 'Paid');
    const unpaid = fees.filter(f => f.paymentStatus === 'Unpaid');
    const partiallyPaid = fees.filter(f => f.paymentStatus === 'Partially Paid');
    const pendingDues = await FeeHistory.aggregate([
      { $match: { school: req.user._id } },
      { $group: { _id: null, total: { $sum: '$remainingAmount' } } }
    ]);
    res.json({
      paid,
      unpaid,
      partiallyPaid,
      pendingDues: pendingDues[0]?.total || 0,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
