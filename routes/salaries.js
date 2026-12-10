const express = require('express');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const SalaryHistory = require('../models/SalaryHistory');
const Teacher = require('../models/Teacher');
const School = require('../models/School');
const crypto = require('crypto');
const { normalizeMonth, isPositiveAmount } = require('../utils/http');
const { generateFinanceVoucherNumber } = require('../utils/financeIds');
const { salaryDueDateSnapshot } = require('../services/notificationProcessor');

async function syncTeacherSalaryStatus(teacherId, schoolId) {
  const [partial, pending] = await Promise.all([
    SalaryHistory.countDocuments({ school: schoolId, teacher: teacherId, paidAmount: { $gt: 0 }, remainingAmount: { $gt: 0 } }),
    SalaryHistory.countDocuments({ school: schoolId, teacher: teacherId, remainingAmount: { $gt: 0 } }),
  ]);
  const salaryStatus = pending === 0 ? 'Paid' : partial > 0 ? 'Partially Paid' : 'Unpaid';
  await Teacher.findByIdAndUpdate(teacherId, { salaryStatus });
}

function getMonthIndex(month) {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return months.indexOf(month);
}

function serializePayee(salary) {
  const teacher = salary.teacher && typeof salary.teacher === 'object' ? salary.teacher : null;
  return {
    model: 'Teacher',
    id: String(teacher?._id || salary.teacher || ''),
    name: teacher?.name || salary.payeeName || '',
    teacherId: teacher?.teacherId || '',
  };
}

function serializeSalary(salary) {
  const raw = salary.toObject ? salary.toObject() : { ...salary };
  const payee = serializePayee(salary);
  return { ...raw, payee, payeeName: payee.name };
}

router.get('/', protect, requireSchoolAccess, async (req, res) => {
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
      .populate('teacher', 'name subjects salary teacherId')
      .sort({ createdAt: -1 });
    res.json(salaries.map(serializeSalary));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/teacher/:teacherId', protect, requireSchoolAccess, async (req, res) => {
  try {
    let query = { teacher: req.params.teacherId };
    if (req.user.role !== 'superadmin') {
      query.school = req.user._id;
    }
    const salaryHistory = await SalaryHistory.find(query).populate('teacher', 'name teacherId').sort({ year: -1, month: -1 });
    res.json(salaryHistory.map(serializeSalary));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/teacher/:teacherId/summary', protect, requireSchoolAccess, async (req, res) => {
  try {
    const teacher = await Teacher.findById(req.params.teacherId);
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    if (req.user.role !== 'superadmin' && teacher.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const salaryHistory = await SalaryHistory.find({ school: teacher.school, teacher: req.params.teacherId }).sort({ year: 1, month: 1 });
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
      salaryHistory: salaryHistory.map(serializeSalary),
      currentMonthStatus: currentSalary || { month: currentMonth, year: currentYear, monthlySalary: teacher.salary, paidAmount: 0, remainingAmount: teacher.salary, paymentStatus: 'Unpaid' },
      totalDue,
      totalPaid,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const { teacher, month, year, monthlySalary, paidAmount, paymentMethod } = req.body;
    const idempotencyKey = String(req.body?.idempotencyKey || '').trim();
    const transactionId = String(req.body?.transactionId || '').trim();
    const teacherDoc = await Teacher.findById(teacher);
    if (!teacherDoc || teacherDoc.school.toString() !== req.user._id.toString()) {
      return res.status(404).json({ message: 'Teacher not found' });
    }
    const recordMonth = normalizeMonth(month);
    const recordYear = Number(year);
    const paid = Number(paidAmount) || 0;
    const salaryAmount = Number(monthlySalary) || teacherDoc.salary;
    if (!recordMonth || !Number.isInteger(recordYear) || recordYear < 2000 || recordYear > 2100 || !isPositiveAmount(paid) || !isPositiveAmount(salaryAmount) || salaryAmount <= 0) {
      return res.status(400).json({ message: 'Invalid month, year or amount' });
    }
    const duplicateClauses = [];
    if (idempotencyKey) duplicateClauses.push({ idempotencyKey });
    if (transactionId) duplicateClauses.push({ transactionId });
    if (duplicateClauses.length) {
      const duplicate = await SalaryHistory.findOne({ school: req.user._id, $or: duplicateClauses });
      if (duplicate) {
        return res.status(409).json({ message: 'Duplicate salary transaction prevented', duplicate: true, record: duplicate });
      }
    }
    const monthIndex = getMonthIndex(recordMonth);
    const schoolDoc = await School.findById(req.user._id);
    const dueSnapshot = salaryDueDateSnapshot({ school: schoolDoc, teacher: teacherDoc, year: recordYear, monthIndex });
    const remainingAmount = Math.max(salaryAmount - paid, 0);
    let paymentStatus = 'Unpaid';
    if (paid >= salaryAmount) {
      paymentStatus = 'Paid';
    } else if (paid > 0) {
      paymentStatus = 'Partially Paid';
    }
    const receiptNumber = crypto.randomBytes(8).toString('hex').toUpperCase();
    const existingSalary = await SalaryHistory.findOne({
      school: req.user._id,
      teacher,
      month: recordMonth,
      year: recordYear,
    });
    const voucherNumber = existingSalary?.voucherNumber || await generateFinanceVoucherNumber(req.user._id, 'expense', recordYear);
    let salaryHistory;
    if (existingSalary) {
      existingSalary.monthlySalary = salaryAmount;
      existingSalary.paidAmount = (existingSalary.paidAmount || 0) + paid;
      existingSalary.remainingAmount = Math.max(salaryAmount - existingSalary.paidAmount, 0);
      existingSalary.paymentStatus = existingSalary.paidAmount >= salaryAmount ? 'Paid' : existingSalary.paidAmount > 0 ? 'Partially Paid' : 'Unpaid';
      existingSalary.paymentDate = new Date();
      existingSalary.paymentMethod = String(paymentMethod || '') || existingSalary.paymentMethod;
      existingSalary.voucherNumber = voucherNumber;
      existingSalary.idempotencyKey = idempotencyKey || existingSalary.idempotencyKey;
      existingSalary.transactionId = transactionId || existingSalary.transactionId;
      existingSalary.payeeName = teacherDoc.name;
      existingSalary.teacherModel = 'Teacher';
      existingSalary.dueDate = dueSnapshot.dueDate;
      existingSalary.dueDateKey = dueSnapshot.dueDateKey;
      if (paid > 0) existingSalary.receiptNumber = receiptNumber;
      salaryHistory = await existingSalary.save();
    } else {
      salaryHistory = await SalaryHistory.create({
        school: req.user._id,
        teacher,
        teacherModel: 'Teacher',
        payeeName: teacherDoc.name,
        month: recordMonth,
        year: recordYear,
        monthIndex,
        dueDate: dueSnapshot.dueDate,
        dueDateKey: dueSnapshot.dueDateKey,
        monthlySalary: salaryAmount,
        paidAmount: paid,
        remainingAmount,
        paymentStatus,
        paymentDate: new Date(),
        paymentMethod: String(paymentMethod || ''),
        receiptNumber: paid > 0 ? receiptNumber : null,
        voucherNumber,
        idempotencyKey,
        transactionId,
      });
    }
    await syncTeacherSalaryStatus(teacher, req.schoolId);
    res.status(201).json({ salaryHistory: serializeSalary(salaryHistory), voucherNumber });
  } catch (error) {
    if (error && error.code === 11000) {
      return res.status(409).json({ message: 'Duplicate salary transaction prevented', duplicate: true });
    }
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/:id', protect, requireSchoolAccess, async (req, res) => {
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
    const schoolDoc = await School.findById(req.user._id);
    const dueSnapshot = salaryDueDateSnapshot({
      school: schoolDoc,
      teacher: salary.teacher,
      year: salary.year,
      monthIndex: salary.monthIndex ?? getMonthIndex(salary.month),
    });
    const paidAmt = paidAmount !== undefined ? paidAmount : salary.paidAmount;
    if (!isPositiveAmount(paidAmt)) {
      return res.status(400).json({ message: 'Invalid paid amount' });
    }
    const remaining = Math.max(monthlySalaryVal - paidAmt, 0);

    salary.paidAmount = paidAmt;
    salary.remainingAmount = remaining;
    salary.paymentStatus = paidAmt >= monthlySalaryVal ? 'Paid' : paidAmt > 0 ? 'Partially Paid' : 'Unpaid';
    salary.dueDate = dueSnapshot.dueDate;
    salary.dueDateKey = dueSnapshot.dueDateKey;
    if (paidAmt === 0) salary.receiptNumber = null;
    salary.paymentDate = new Date();

    await salary.save();
    await syncTeacherSalaryStatus(salary.teacher._id || salary.teacher, req.schoolId);
    res.json(serializeSalary(salary));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
