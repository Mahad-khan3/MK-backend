const express = require('express');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const FeeHistory = require('../models/FeeHistory');
const Student = require('../models/Student');
const School = require('../models/School');
const { normalizeMonth, isPositiveAmount } = require('../utils/http');
const { generateFeeVoucherNumber, generateFeeReceiptNumber } = require('../utils/financeIds');
const {
  backfillLegacyInvoices,
  createMonthlyInvoice,
  getStudentInvoiceSummary,
  payAllStudentInvoices,
  postPayment,
  serializeFeeHistory,
  statusFor,
} = require('../services/invoiceService');

const backfillCache = new Map();
const BACKFILL_TTL = 5 * 60 * 1000;

const ensureBackfill = (schoolId) => {
  const key = String(schoolId);
  const cached = backfillCache.get(key);
  if (cached && Date.now() - cached.time < BACKFILL_TTL) return cached.promise;
  const promise = backfillLegacyInvoices({ schoolId })
    .catch((error) => {
      backfillCache.delete(key);
      throw error;
    });
  backfillCache.set(key, { promise, time: Date.now() });
  return promise;
};

const roundAmount = (value) => Math.round((Number(value) || 0) * 100) / 100;
const payableFor = (fee) => roundAmount(fee.payableAmount ?? fee.basePayableAmount ?? fee.monthlyFee ?? fee.student?.monthlyFee ?? 0);

function getMonthIndex(month) {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return months.indexOf(month);
}

router.get('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    const { month, year } = req.query;
    await ensureBackfill(req.user._id);
    const query = { school: req.user._id };
    if (month && year) {
      query.month = normalizeMonth(month) || month;
      query.year = parseInt(year, 10);
    }
    const fees = await FeeHistory.find(query)
      .populate('student', 'name fatherName class section monthlyFee')
      .sort({ createdAt: -1 });
    res.json(fees.map((fee) => serializeFeeHistory(fee)));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/student/:studentId', protect, requireSchoolAccess, async (req, res) => {
  try {
    await ensureBackfill(req.user._id);
    const feeHistory = await FeeHistory.find({ school: req.user._id, student: req.params.studentId })
      .sort({ year: -1, monthIndex: -1 });
    res.json(feeHistory.map((fee) => serializeFeeHistory(fee)));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/student/:studentId/summary', protect, requireSchoolAccess, async (req, res) => {
  try {
    const student = await Student.findById(req.params.studentId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const [invoiceSummary, school] = await Promise.all([
      getStudentInvoiceSummary({ schoolId: req.user._id, studentId: req.params.studentId }),
      School.findById(student.school),
    ]);
    const feeHistory = invoiceSummary.invoices.map((invoice) => ({
      ...invoice,
      monthlyFee: invoice.monthlyFee,
      paidAmount: invoice.paidAmount,
      remainingAmount: invoice.balanceAmount,
    }));
    const now = new Date();
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const currentMonth = months[now.getMonth()];
    const currentYear = now.getFullYear();
    const currentFee = feeHistory.find((fee) => fee.month === currentMonth && fee.year === currentYear);
    res.json({
      student,
      school: school ? { schoolName: school.schoolName, address: school.address, phone: school.phone, logo: school.logo } : null,
      feeHistory,
      currentMonthStatus: currentFee || { month: currentMonth, year: currentYear, monthlyFee: student.monthlyFee, paidAmount: 0, remainingAmount: student.monthlyFee, paymentStatus: 'Pending' },
      totalDue: invoiceSummary.summary.outstandingBalance,
      totalPaid: invoiceSummary.summary.collectedRevenue,
      invoiceSummary: invoiceSummary.summary,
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
    const body = req.body || {};
    const { student, month, year, monthlyFee, paidAmount } = body;
    const studentDoc = await Student.findById(student);
    if (!studentDoc || studentDoc.school.toString() !== req.user._id.toString()) {
      return res.status(404).json({ message: 'Student not found' });
    }
    const recordMonth = normalizeMonth(month);
    const recordYear = Number(year);
    const paid = Number(paidAmount) || 0;
    const feeAmount = Number(monthlyFee) || Number(studentDoc.monthlyFee);
    if (!recordMonth || !Number.isInteger(recordYear) || recordYear < 2000 || recordYear > 2100
      || !isPositiveAmount(paid) || !isPositiveAmount(feeAmount) || feeAmount <= 0) {
      return res.status(400).json({ message: 'Invalid month, year or amount' });
    }

    await ensureBackfill(req.user._id);
    const outcome = await createMonthlyInvoice({
      schoolId: req.user._id,
      studentId: studentDoc._id,
      month: recordMonth,
      year: recordYear,
      dueDate: body.dueDate,
      monthlyFee: feeAmount,
      discountAmount: body.discountAmount,
      discountPercent: body.discountPercent,
      discount: body.discount,
      notes: body.notes,
      createdBy: req.user._id,
    });
    if (outcome.skipped) {
      return res.status(400).json({ message: 'Student was not admitted for this fee month' });
    }

    let feeHistory = null;
    if (paid > 0) {
      const payment = await postPayment({
        schoolId: req.user._id,
        invoiceId: outcome.invoice.id,
        amount: paid,
        paymentMethod: body.paymentMethod || '',
        transactionId: body.transactionId,
        referenceNumber: body.referenceNumber,
        idempotencyKey: body.idempotencyKey,
        recordedBy: req.user._id,
        notes: body.notes,
      });
      feeHistory = payment.feeHistory;
    } else {
      feeHistory = serializeFeeHistory(await FeeHistory.findOne({
        school: req.user._id,
        student: studentDoc._id,
        month: recordMonth,
        year: recordYear,
      }));
    }

    const studentSummary = await getStudentInvoiceSummary({
      schoolId: req.user._id,
      studentId: studentDoc._id,
    });
    res.status(201).json({
      feeHistory,
      invoice: outcome.invoice,
      voucherNumber: feeHistory?.voucherNumber || outcome.invoice.voucherNumber,
      receiptNumber: feeHistory?.receiptNumber || null,
      previousDue: outcome.invoice.previousDueAmount || 0,
      totalDue: studentSummary.summary.outstandingBalance,
    });
  } catch (error) {
    if (error && error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    if (error && error.code === 11000) {
      return res.status(409).json({ message: 'Duplicate fee submission prevented', duplicate: true });
    }
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/pay-all/:studentId', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const student = await Student.findById(req.params.studentId);
    if (!student || student.school.toString() !== req.user._id.toString()) {
      return res.status(404).json({ message: 'Student not found' });
    }
    const body = req.body || {};
    const result = await payAllStudentInvoices({
      schoolId: req.user._id,
      studentId: student._id,
      paymentMethod: body.paymentMethod || '',
      transactionId: body.transactionId,
      idempotencyKey: body.idempotencyKey,
      notes: body.notes,
      recordedBy: req.user._id,
    });
    res.json({ message: 'All fees cleared', count: result.count, payments: result.payments });
  } catch (error) {
    if (error && error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/bulk-update', protect, requireSchoolAccess, async (req, res) => {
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
    for (const { feeId, paymentStatus, paymentMethod, transactionId } of updates) {
      const fee = feeMap[feeId];
      if (!fee) continue;
      const payable = payableFor(fee);
      const paid = roundAmount(fee.paidAmount ?? 0);
      const balance = roundAmount(Math.max(payable - paid, 0));

      if (paymentStatus === 'Paid' && fee.invoice && balance > 0) {
        try {
          const result = await postPayment({
            schoolId: req.user._id,
            invoiceId: fee.invoice,
            amount: balance,
            paymentMethod: paymentMethod || '',
            transactionId,
            notes: 'Marked paid by admin',
            recordedBy: req.user._id,
          });
          updatedDocs.push(result.feeHistory);
          continue;
        } catch (error) {
          if (error && error.status) return res.status(error.status).json({ message: error.message });
          throw error;
        }
      }

      const updateFields = { paymentDate: new Date() };
      if (paymentStatus === 'Paid') {
        updateFields.paidAmount = payable;
        updateFields.remainingAmount = 0;
        updateFields.paymentStatus = statusFor({ payableAmount: payable, paidAmount: payable, dueDate: fee.dueDate });
        updateFields.voucherNumber = fee.voucherNumber || await generateFeeVoucherNumber(req.user._id, fee.year);
        if (!fee.receiptNumber) updateFields.receiptNumber = await generateFeeReceiptNumber(req.user._id, fee.year);
      } else if (paymentStatus === 'Unpaid') {
        updateFields.paidAmount = 0;
        updateFields.remainingAmount = payable;
        updateFields.paymentStatus = statusFor({ payableAmount: payable, paidAmount: 0, dueDate: fee.dueDate });
        updateFields.receiptNumber = null;
      } else if (paymentStatus === 'Partially Paid') {
        updateFields.remainingAmount = balance;
        updateFields.paymentStatus = statusFor({ payableAmount: payable, paidAmount: paid, dueDate: fee.dueDate });
      } else {
        continue;
      }

      bulkOps.push({ updateOne: { filter: { _id: fee._id }, update: { $set: updateFields } } });
      updatedDocs.push(serializeFeeHistory({ ...fee.toObject(), ...updateFields }));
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

router.put('/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const { paidAmount, paymentStatus, paymentMethod, transactionId } = req.body;
    const fee = await FeeHistory.findById(req.params.id).populate('student');
    if (!fee) return res.status(404).json({ message: 'Fee record not found' });
    if (fee.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const payable = payableFor(fee);
    const paid = roundAmount(fee.paidAmount ?? 0);
    const balance = roundAmount(Math.max(payable - paid, 0));

    if (paymentStatus === 'Paid' && fee.invoice && balance > 0) {
      try {
        const result = await postPayment({
          schoolId: req.user._id,
          invoiceId: fee.invoice,
          amount: balance,
          paymentMethod: paymentMethod || '',
          transactionId,
          receiptNumber: fee.receiptNumber || undefined,
          notes: 'Marked paid by admin',
          recordedBy: req.user._id,
        });
        return res.json(result.feeHistory);
      } catch (error) {
        if (error && error.status) return res.status(error.status).json({ message: error.message });
        throw error;
      }
    }

    if (paymentStatus === 'Paid') {
      fee.paidAmount = payable;
      fee.remainingAmount = 0;
      fee.paymentStatus = statusFor({ payableAmount: payable, paidAmount: payable, dueDate: fee.dueDate });
      fee.voucherNumber = fee.voucherNumber || await generateFeeVoucherNumber(req.user._id, fee.year);
      fee.receiptNumber = fee.receiptNumber || await generateFeeReceiptNumber(req.user._id, fee.year);
    } else if (paymentStatus === 'Unpaid') {
      fee.paidAmount = 0;
      fee.remainingAmount = payable;
      fee.paymentStatus = statusFor({ payableAmount: payable, paidAmount: 0, dueDate: fee.dueDate });
      fee.receiptNumber = undefined;
    } else if (paidAmount !== undefined) {
      const paidAmt = Number(paidAmount);
      if (!isPositiveAmount(paidAmt)) {
        return res.status(400).json({ message: 'Invalid paid amount' });
      }
      fee.paidAmount = paidAmt;
      fee.remainingAmount = roundAmount(Math.max(payable - paidAmt, 0));
      fee.paymentStatus = statusFor({ payableAmount: payable, paidAmount: paidAmt, dueDate: fee.dueDate });
      if (paidAmt === 0) fee.receiptNumber = undefined;
    } else {
      return res.json(serializeFeeHistory(fee));
    }

    fee.paymentDate = new Date();
    await fee.save();
    res.json(serializeFeeHistory(fee));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/summary/:month/:year', protect, requireSchoolAccess, async (req, res) => {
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
    const rows = fees.map((fee) => serializeFeeHistory(fee));
    const paid = rows.filter(f => f.paymentStatus === 'Paid');
    const unpaid = rows.filter(f => f.paymentStatus === 'Pending' || f.paymentStatus === 'Overdue');
    const partiallyPaid = rows.filter(f => f.paymentStatus === 'Partially Paid');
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
