const express = require('express');
const router = express.Router();
const { protect, requireActiveSubscription } = require('../middleware/auth');
const SalaryHistory = require('../models/SalaryHistory');
const Teacher = require('../models/Teacher');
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
    const salaries = await SalaryHistory.find(query)
      .populate('teacher', 'name subjects salary')
      .sort({ createdAt: -1 });
    res.json(salaries);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/teacher/:teacherId', protect, requireActiveSubscription, async (req, res) => {
  try {
    let query = { teacher: req.params.teacherId };
    if (req.user.role !== 'superadmin') {
      query.school = req.user._id;
    }
    const salaryHistory = await SalaryHistory.find(query).sort({ year: -1, month: -1 });
    res.json(salaryHistory);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/teacher/:teacherId/summary', protect, requireActiveSubscription, async (req, res) => {
  try {
    const teacher = await Teacher.findById(req.params.teacherId);
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    if (req.user.role !== 'superadmin' && teacher.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const salaryHistory = await SalaryHistory.find({ teacher: req.params.teacherId }).sort({ year: 1, month: 1 });
    const school = await School.findById(teacher.school);
    const now = new Date();
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const currentMonth = months[now.getMonth()];
    const currentYear = now.getFullYear();
    const currentSalary = salaryHistory.find(f => f.month === currentMonth && f.year === currentYear);
    const totalDue = salaryHistory.reduce((sum, f) => sum + (f.remainingAmount || 0), 0);
    const totalPaid = salaryHistory.reduce((sum, f) => sum + (f.paidAmount || 0), 0);
    res.json({
      teacher,
      school: school ? { schoolName: school.schoolName, address: school.address, phone: school.phone, logo: school.logo } : null,
      salaryHistory,
      currentMonthStatus: currentSalary || { month: currentMonth, year: currentYear, monthlySalary: teacher.salary, paidAmount: 0, remainingAmount: teacher.salary, paymentStatus: 'Unpaid' },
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
    const { teacher, month, year, monthlySalary, paidAmount } = req.body;
    const teacherDoc = await Teacher.findById(teacher);
    if (!teacherDoc || teacherDoc.school.toString() !== req.user._id.toString()) {
      return res.status(404).json({ message: 'Teacher not found' });
    }
    const monthIndex = getMonthIndex(month);
    const remainingAmount = (monthlySalary || teacherDoc.salary) - (paidAmount || 0);
    let paymentStatus = 'Unpaid';
    if (paidAmount >= (monthlySalary || teacherDoc.salary)) {
      paymentStatus = 'Paid';
    } else if (paidAmount > 0) {
      paymentStatus = 'Partially Paid';
    }
    const receiptNumber = crypto.randomBytes(8).toString('hex').toUpperCase();
    const existingSalary = await SalaryHistory.findOne({
      school: req.user._id,
      teacher,
      month,
      year: parseInt(year),
    });
    let salaryHistory;
    if (existingSalary) {
      existingSalary.monthlySalary = monthlySalary || teacherDoc.salary;
      existingSalary.paidAmount = (existingSalary.paidAmount || 0) + (paidAmount || 0);
      existingSalary.remainingAmount = (monthlySalary || teacherDoc.salary) - existingSalary.paidAmount;
      existingSalary.paymentStatus = existingSalary.paidAmount >= (monthlySalary || teacherDoc.salary) ? 'Paid' : existingSalary.paidAmount > 0 ? 'Partially Paid' : 'Unpaid';
      existingSalary.paymentDate = new Date();
      existingSalary.receiptNumber = receiptNumber;
      salaryHistory = await existingSalary.save();
    } else {
      salaryHistory = await SalaryHistory.create({
        school: req.user._id,
        teacher,
        month,
        year: parseInt(year),
        monthIndex,
        monthlySalary: monthlySalary || teacherDoc.salary,
        paidAmount: paidAmount || 0,
        remainingAmount,
        paymentStatus,
        paymentDate: new Date(),
        receiptNumber,
      });
    }
    res.status(201).json({ salaryHistory });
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
    const { paidAmount } = req.body;
    const salary = await SalaryHistory.findById(req.params.id).populate('teacher');
    if (!salary) return res.status(404).json({ message: 'Salary record not found' });
    if (salary.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const monthlySalaryVal = salary.monthlySalary || salary.teacher.salary;
    const paidAmt = paidAmount !== undefined ? paidAmount : salary.paidAmount;
    const remaining = monthlySalaryVal - paidAmt;

    salary.paidAmount = paidAmt;
    salary.remainingAmount = remaining;
    salary.paymentStatus = paidAmt >= monthlySalaryVal ? 'Paid' : paidAmt > 0 ? 'Partially Paid' : 'Unpaid';
    if (paidAmt === 0) salary.receiptNumber = null;
    salary.paymentDate = new Date();

    await salary.save();
    res.json(salary);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
