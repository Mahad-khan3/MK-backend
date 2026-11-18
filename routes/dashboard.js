const express = require('express');
const router = express.Router();
const { protect, requireActiveSubscription } = require('../middleware/auth');
const Student = require('../models/Student');
const Teacher = require('../models/Teacher');
const FeeHistory = require('../models/FeeHistory');
const SalaryHistory = require('../models/SalaryHistory');
const DashboardHistory = require('../models/DashboardHistory');

router.get('/', protect, requireActiveSubscription, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const now = new Date();
    const currentMonth = now.getMonth() + 1;
    const currentYear = now.getFullYear();
    const selMonth = req.query.month ? parseInt(req.query.month) : currentMonth;
    const selYear = req.query.year ? parseInt(req.query.year) : currentYear;
    const schoolId = req.user._id;
    const monthName = getMonthName(selMonth);

    const [studentCounts, expectedRevenueResult, currentFeeAgg, pendingDuesResult, currentSalaryAgg, pendingSalariesResult, history] = await Promise.all([
      Student.aggregate([
        { $match: { school: schoolId } },
        { $group: { _id: null, total: { $sum: 1 }, boys: { $sum: { $cond: [{ $eq: ['$gender', 'Male'] }, 1, 0] } }, girls: { $sum: { $cond: [{ $eq: ['$gender', 'Female'] }, 1, 0] } } } }
      ]),
      Student.aggregate([
        { $match: { school: schoolId } },
        { $group: { _id: null, total: { $sum: '$monthlyFee' } } }
      ]),
      FeeHistory.aggregate([
        { $match: { school: schoolId, month: monthName, year: selYear } },
        { $group: { _id: null, collected: { $sum: '$paidAmount' } } }
      ]),
      FeeHistory.aggregate([
        { $match: { school: schoolId } },
        { $group: { _id: null, total: { $sum: '$remainingAmount' } } }
      ]),
      SalaryHistory.aggregate([
        { $match: { school: schoolId, month: monthName, year: selYear } },
        { $group: { _id: null, totalSalary: { $sum: '$monthlySalary' }, paidSalary: { $sum: '$paidAmount' }, remainingSalary: { $sum: '$remainingAmount' } } }
      ]),
      SalaryHistory.aggregate([
        { $match: { school: schoolId } },
        { $group: { _id: null, total: { $sum: '$remainingAmount' } } }
      ]),
      DashboardHistory.find({
        school: schoolId,
        $or: [
          { year: currentYear, month: { $gte: currentMonth - 5, $lte: currentMonth } },
          { year: currentYear - 1, month: { $gte: currentMonth + 7 } }
        ]
      }).sort({ year: 1, month: 1 })
    ]);

    const sc = studentCounts[0] || { total: 0, boys: 0, girls: 0 };
    const totalStudents = sc.total;
    const boys = sc.boys;
    const girls = sc.girls;
    const totalTeachers = await Teacher.countDocuments({ school: schoolId });
    const expectedRevenue = expectedRevenueResult[0]?.total || 0;
    const collectedFees = currentFeeAgg[0]?.collected || 0;
    const remainingFees = Math.max(expectedRevenue - collectedFees, 0);
    const pendingDues = Math.max(pendingDuesResult[0]?.total || 0, 0);
    const cs = currentSalaryAgg[0] || { totalSalary: 0, paidSalary: 0, remainingSalary: 0 };
    const totalTeacherSalaries = cs.totalSalary;
    const paidTeacherSalaries = cs.paidSalary;
    const remainingTeacherSalaries = Math.max(cs.remainingSalary, 0);
    const totalPendingSalaries = Math.max(pendingSalariesResult[0]?.total || 0, 0);
    const netRevenue = collectedFees - totalTeacherSalaries;

    res.json({
      totalStudents, boys, girls, totalTeachers,
      expectedRevenue, collectedFees, remainingFees, pendingDues,
      totalTeacherSalaries, paidTeacherSalaries, remainingTeacherSalaries, totalPendingSalaries,
      netRevenue, history,
      selectedMonth: selMonth, selectedYear: selYear,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports', protect, requireActiveSubscription, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const { month, year } = req.query;
    const selectedMonth = month || getMonthName(new Date().getMonth() + 1);
    const selectedYear = parseInt(year) || new Date().getFullYear();
    const schoolId = req.user._id;

    const [totalStudentsResult, expectedRevenueResult, monthFeesAgg, pendingDuesResult, history] = await Promise.all([
      Student.countDocuments({ school: schoolId }),
      Student.aggregate([
        { $match: { school: schoolId } },
        { $group: { _id: null, total: { $sum: '$monthlyFee' } } }
      ]),
      FeeHistory.aggregate([
        { $match: { school: schoolId, month: selectedMonth, year: selectedYear } },
        { $group: { _id: null, generatedRevenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$paidAmount', 0] } } } }
      ]),
      FeeHistory.aggregate([
        { $match: { school: schoolId } },
        { $group: { _id: null, total: { $sum: '$remainingAmount' } } }
      ]),
      DashboardHistory.find({ school: schoolId }).sort({ year: -1, month: -1 }).limit(6)
    ]);

    const expectedRevenue = expectedRevenueResult[0]?.total || 0;
    const generatedRevenue = monthFeesAgg[0]?.generatedRevenue || 0;
    const remainingRevenue = Math.max(expectedRevenue - generatedRevenue, 0);
    const pendingDues = pendingDuesResult[0]?.total || 0;

    res.json({
      expectedRevenue, generatedRevenue, remainingRevenue, pendingDues,
      totalStudents: totalStudentsResult,
      selectedMonth, selectedYear, history,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/save-history', protect, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const { month, year } = req.body;
    const existing = await DashboardHistory.findOne({
      school: req.user._id,
      month,
      year,
    });
    if (existing) {
      return res.status(400).json({ message: 'History already exists for this month' });
    }
    const totalStudents = await Student.countDocuments({ school: req.user._id });
    const boys = await Student.countDocuments({ school: req.user._id, gender: 'Male' });
    const girls = await Student.countDocuments({ school: req.user._id, gender: 'Female' });
    const totalTeachers = await Teacher.countDocuments({ school: req.user._id });
    
    const fees = await FeeHistory.find({
      school: req.user._id,
      month: getMonthName(month),
      year,
    });
    const expectedRevenue = fees.reduce((acc, fee) => acc + fee.monthlyFee, 0);
    const collectedFees = fees.reduce((acc, fee) => acc + fee.paidAmount, 0);
    const remainingFees = fees.reduce((acc, fee) => acc + fee.remainingAmount, 0);
    const allFees = await FeeHistory.find({ school: req.user._id });
    const pendingDues = allFees.reduce((acc, fee) => acc + fee.remainingAmount, 0);
    
    const history = await DashboardHistory.create({
      school: req.user._id,
      month,
      year,
      totalStudents,
      boys,
      girls,
      totalTeachers,
      expectedRevenue,
      collectedFees,
      remainingFees,
      pendingDues,
    });
    res.status(201).json(history);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

function getMonthName(monthNumber) {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return months[monthNumber - 1];
}

module.exports = router;
