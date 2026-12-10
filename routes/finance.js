const express = require('express');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const FeeHistory = require('../models/FeeHistory');
const Student = require('../models/Student');
const SalaryHistory = require('../models/SalaryHistory');
const School = require('../models/School');
const FinanceTransaction = require('../models/FinanceTransaction');
const { MONTHS, normalizeMonth, isPositiveAmount } = require('../utils/http');
const { calculateFinanceSummary, calculateYearlyFinance } = require('../utils/finance');
const { generateFinanceVoucherNumber } = require('../utils/financeIds');
const {
  renderMonthlyReport,
  renderYearlyReport,
  renderVoucher,
  financeFileName,
} = require('../utils/financePrint');
const {
  backfillLegacyInvoices,
  createMonthlyInvoice,
  getFeeReport,
  getStudentInvoiceSummary,
  getYearlyFeeReport,
  postPayment,
  serializeFeeHistory,
} = require('../services/invoiceService');

const denySuperadmin = (req, res) => {
  if (req.user.role === 'superadmin') {
    res.status(403).json({ message: 'Not authorized' });
    return true;
  }
  return false;
};

const sendHtml = (res, html, filename) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.send(html);
};

const isDuplicateError = (error) => Boolean(error && error.code === 11000);
const clean = (value) => String(value ?? '').trim();

const monthIndexFor = (month) => {
  const byName = MONTHS.indexOf(month);
  return byName >= 0 ? byName : Number(month) - 1;
};

const schoolScope = (schoolId, extra = {}) => ({ school: schoolId, ...extra });

async function findDuplicate(model, schoolId, idempotencyKey, referenceNumber, excludeId) {
  const clauses = [];
  if (idempotencyKey) clauses.push({ idempotencyKey });
  if (referenceNumber) clauses.push({ referenceNumber });
  if (!clauses.length) return null;
  const query = { school: schoolId, $or: clauses };
  if (excludeId) query._id = { $ne: excludeId };
  return model.findOne(query);
}

router.get('/summary', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const [summary, feeReport] = await Promise.all([
      calculateFinanceSummary({ schoolId: req.user._id, month: req.query.month, year: req.query.year }),
      getFeeReport({ schoolId: req.user._id, month: req.query.month, year: req.query.year }),
    ]);
    res.json({ ...summary, feeReport });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/yearly', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const [yearly, feeReport] = await Promise.all([
      calculateYearlyFinance(req.user._id, req.query.year),
      getYearlyFeeReport({ schoolId: req.user._id, year: req.query.year }),
    ]);
    const invoiceByMonth = new Map(feeReport.months.map((row) => [row.month, row]));
    res.json({
      ...yearly,
      months: yearly.months.map((row) => ({ ...row, invoiceReport: invoiceByMonth.get(row.month) || null })),
      feeReport,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/overview', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const year = Number(req.query.year) || new Date().getFullYear();
    const [summary, yearly, pendingFees, recentTransactions, feeReport] = await Promise.all([
      calculateFinanceSummary({ schoolId: req.user._id, month: req.query.month, year }),
      calculateYearlyFinance(req.user._id, year),
      FeeHistory.find(schoolScope(req.user._id, { remainingAmount: { $gt: 0 } }))
        .populate('student', 'name class section')
        .sort({ year: 1, monthIndex: 1 })
        .limit(8),
      FinanceTransaction.find(schoolScope(req.user._id, { isDeleted: false })).sort({ transactionDate: -1 }).limit(8),
      getFeeReport({ schoolId: req.user._id, month: req.query.month, year: req.query.year || year }),
    ]);
    res.json({
      summary: { ...summary, feeReport },
      yearly,
      pendingFees: pendingFees.map((fee) => serializeFeeHistory(fee)),
      recentTransactions,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/fees/pending', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    await backfillLegacyInvoices({ schoolId: req.user._id });
    const query = schoolScope(req.user._id, { remainingAmount: { $gt: 0 } });
    if (req.query.student) query.student = req.query.student;
    if (req.query.class) query['student.class'] = req.query.class;
    const fees = await FeeHistory.find(query)
      .populate('student', 'name fatherName class section monthlyFee feeConcession')
      .sort({ year: 1, monthIndex: 1 });
    res.json(fees.map((fee) => {
      const row = serializeFeeHistory(fee);
      return { ...row, effectiveFee: Math.max((Number(row.monthlyFee) || 0) - (Number(row.discountAmount) || 0), 0) };
    }));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/fees/history', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    await backfillLegacyInvoices({ schoolId: req.user._id });
    const query = schoolScope(req.user._id);
    if (req.query.month) query.month = normalizeMonth(req.query.month);
    if (req.query.year) query.year = Number(req.query.year);
    if (req.query.status) query.paymentStatus = req.query.status;
    if (req.query.student) query.student = req.query.student;
    const fees = await FeeHistory.find(query)
      .populate('student', 'name fatherName class section monthlyFee feeConcession')
      .sort({ year: -1, monthIndex: -1, createdAt: -1 });
    const rows = fees.map((fee) => serializeFeeHistory(fee));
    const term = clean(req.query.search).toLowerCase();
    res.json(term
      ? rows.filter((fee) => `${fee.student?.name || ''} ${fee.voucherNumber || ''} ${fee.receiptNumber || ''}`.toLowerCase().includes(term))
      : rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/fees/collect', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const body = req.body || {};
    const student = await Student.findById(body.student);
    if (!student || student.school.toString() !== String(req.user._id)) {
      return res.status(404).json({ message: 'Student not found' });
    }
    const month = normalizeMonth(body.month);
    const year = Number(body.year);
    const paid = Number(body.paidAmount || 0);
    const baseFee = Number(body.monthlyFee ?? student.monthlyFee);
    if (!month || !Number.isInteger(year) || year < 2000 || year > 2100
      || !isPositiveAmount(baseFee) || baseFee <= 0 || !isPositiveAmount(paid)) {
      return res.status(400).json({ message: 'Invalid month, year or amount' });
    }

    await backfillLegacyInvoices({ schoolId: req.user._id });
    const outcome = await createMonthlyInvoice({
      schoolId: req.user._id,
      studentId: student._id,
      month,
      year,
      dueDate: body.dueDate,
      monthlyFee: baseFee,
      discountAmount: body.discountAmount,
      discountPercent: body.discountPercent,
      discount: body.discount,
      notes: body.notes,
      createdBy: req.user._id,
    });
    if (outcome.skipped) {
      return res.status(400).json({ message: 'Student was not admitted for this fee month' });
    }

    let fee = null;
    if (paid > 0) {
      const payment = await postPayment({
        schoolId: req.user._id,
        invoiceId: outcome.invoice.id,
        amount: paid,
        paymentMethod: clean(body.paymentMethod),
        transactionId: clean(body.transactionId),
        referenceNumber: clean(body.referenceNumber),
        idempotencyKey: clean(body.idempotencyKey),
        recordedBy: req.user._id,
        notes: clean(body.notes),
      });
      fee = payment.feeHistory;
    } else {
      fee = serializeFeeHistory(await FeeHistory.findOne({
        school: req.user._id,
        student: student._id,
        month,
        year,
      }));
    }

    const studentSummary = await getStudentInvoiceSummary({ schoolId: req.user._id, studentId: student._id });
    return res.status(201).json({
      feeHistory: fee,
      invoice: outcome.invoice,
      voucherNumber: fee?.voucherNumber || outcome.invoice.voucherNumber,
      receiptNumber: fee?.receiptNumber || null,
      previousDue: outcome.invoice.previousDueAmount || 0,
      totalDue: studentSummary.summary.outstandingBalance,
    });
  } catch (error) {
    if (error && error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    if (isDuplicateError(error)) {
      return res.status(409).json({ message: 'Duplicate fee submission prevented', duplicate: true });
    }
    console.error(error);
    return res.status(500).json({ message: 'Server error' });
  }
});

router.get('/fees/vouchers', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const [fees, transactions] = await Promise.all([
      FeeHistory.find(schoolScope(req.user._id, { voucherNumber: { $ne: '' } }))
        .populate('student', 'name class section')
        .sort({ year: -1, monthIndex: -1 }),
      FinanceTransaction.find(schoolScope(req.user._id, { isDeleted: false, voucherNumber: { $ne: '' } }))
        .sort({ transactionDate: -1 }),
    ]);
    const feeVouchers = fees.map((fee) => ({
      source: 'fee',
      id: fee._id,
      voucherNumber: fee.voucherNumber,
      title: `Fee - ${fee.student?.name || 'Student'}`,
      amount: fee.paidAmount,
      date: fee.paymentDate,
      status: fee.paymentStatus,
    }));
    const otherVouchers = transactions.map((row) => ({
      source: 'transaction',
      id: row._id,
      voucherNumber: row.voucherNumber,
      title: row.title,
      amount: row.amount,
      date: row.transactionDate,
      status: row.type === 'income' ? 'Income' : 'Expense',
    }));
    res.json([...feeVouchers, ...otherVouchers]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/fees/:id/voucher', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const fee = await FeeHistory.findById(req.params.id).populate('student', 'name class section');
    const school = await School.findById(req.user._id);
    if (!fee || fee.school.toString() !== String(req.user._id)) {
      return res.status(404).json({ message: 'Fee record not found' });
    }
    const html = renderVoucher({
      school,
      voucherNumber: fee.voucherNumber || '—',
      title: `Fee Voucher - ${fee.student?.name || 'Student'}`,
      type: 'fee',
      amount: fee.paidAmount,
      referenceNumber: fee.receiptNumber || fee.transactionId || '—',
      date: fee.paymentDate,
      rows: [
        ['Student', fee.student?.name || '—'],
        ['Class', `${fee.student?.class || '—'} ${fee.student?.section || ''}`.trim()],
        ['Month', `${fee.month} ${fee.year}`],
        ['Monthly Fee', `PKR ${Number(fee.monthlyFee || 0).toLocaleString()}`],
        ['Discount', `PKR ${Number(fee.discountAmount || 0).toLocaleString()}`],
        ['Payable', `PKR ${Number(fee.payableAmount ?? fee.monthlyFee ?? 0).toLocaleString()}`],
        ['Remaining', `PKR ${Number(fee.remainingAmount || 0).toLocaleString()}`],
      ],
    });
    return sendHtml(res, html, financeFileName('fee-voucher', fee.voucherNumber));
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'Server error' });
  }
});

router.get('/transactions', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const query = schoolScope(req.user._id, { isDeleted: false });
    if (req.query.type) query.type = req.query.type;
    if (req.query.category) query.category = req.query.category;
    if (req.query.month) query.month = normalizeMonth(req.query.month);
    if (req.query.year) query.year = Number(req.query.year);
    const transactions = await FinanceTransaction.find(query).sort({ transactionDate: -1 });
    const term = clean(req.query.search).toLowerCase();
    res.json(term
      ? transactions.filter((row) => `${row.title} ${row.voucherNumber} ${row.referenceNumber} ${row.notes}`.toLowerCase().includes(term))
      : transactions);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/transactions', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const body = req.body || {};
    const type = body.type === 'income' ? 'income' : body.type === 'expense' ? 'expense' : '';
    const allowedCategories = type === 'income' ? ['Other Income'] : ['Employee Salary', 'Other Expense'];
    if (!type || !allowedCategories.includes(body.category)) {
      return res.status(400).json({ message: 'Invalid transaction type or category' });
    }
    const amount = Number(body.amount);
    if (!clean(body.title) || !isPositiveAmount(amount) || amount <= 0) {
      return res.status(400).json({ message: 'Title and positive amount are required' });
    }

    const date = body.transactionDate ? new Date(body.transactionDate) : new Date();
    if (Number.isNaN(date.getTime())) return res.status(400).json({ message: 'Invalid transaction date' });
    const month = normalizeMonth(body.month || MONTHS[date.getMonth()]);
    const year = Number(body.year || date.getFullYear());
    if (!month || !Number.isInteger(year) || year < 2000 || year > 2100) {
      return res.status(400).json({ message: 'Invalid month or year' });
    }

    const idempotencyKey = clean(body.idempotencyKey);
    const referenceNumber = clean(body.referenceNumber);
    const duplicate = await findDuplicate(FinanceTransaction, req.user._id, idempotencyKey, referenceNumber);
    if (duplicate) {
      return res.status(409).json({ message: 'Duplicate transaction prevented', duplicate: true, record: duplicate });
    }

    const transaction = await FinanceTransaction.create({
      school: req.user._id,
      type,
      category: body.category,
      title: clean(body.title),
      amount,
      transactionDate: date,
      month,
      monthIndex: monthIndexFor(month),
      year,
      paymentMethod: clean(body.paymentMethod),
      referenceNumber,
      voucherNumber: await generateFinanceVoucherNumber(req.user._id, type, year),
      idempotencyKey,
      notes: clean(body.notes),
      createdBy: req.user.id,
    });
    return res.status(201).json(transaction);
  } catch (error) {
    if (isDuplicateError(error)) {
      return res.status(409).json({ message: 'Duplicate transaction prevented', duplicate: true });
    }
    console.error(error);
    return res.status(500).json({ message: 'Server error' });
  }
});

router.put('/transactions/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const transaction = await FinanceTransaction.findById(req.params.id);
    if (!transaction || transaction.school.toString() !== String(req.user._id) || transaction.isDeleted) {
      return res.status(404).json({ message: 'Transaction not found' });
    }
    const body = req.body || {};
    const idempotencyKey = clean(body.idempotencyKey ?? transaction.idempotencyKey);
    const referenceNumber = clean(body.referenceNumber ?? transaction.referenceNumber);
    const duplicate = await findDuplicate(FinanceTransaction, req.user._id, idempotencyKey, referenceNumber, transaction._id);
    if (duplicate) {
      return res.status(409).json({ message: 'Duplicate transaction prevented', duplicate: true, record: duplicate });
    }

    if (body.title !== undefined) transaction.title = clean(body.title);
    if (body.amount !== undefined) {
      const amount = Number(body.amount);
      if (!isPositiveAmount(amount) || amount <= 0) return res.status(400).json({ message: 'Invalid amount' });
      transaction.amount = amount;
    }
    if (body.category !== undefined) {
      const allowed = transaction.type === 'income' ? ['Other Income'] : ['Employee Salary', 'Other Expense'];
      if (!allowed.includes(body.category)) return res.status(400).json({ message: 'Invalid category' });
      transaction.category = body.category;
    }
    if (body.transactionDate !== undefined) {
      const date = new Date(body.transactionDate);
      if (Number.isNaN(date.getTime())) return res.status(400).json({ message: 'Invalid transaction date' });
      transaction.transactionDate = date;
      transaction.month = MONTHS[date.getMonth()];
      transaction.monthIndex = date.getMonth();
      transaction.year = date.getFullYear();
    }
    if (body.month !== undefined || body.year !== undefined) {
      const month = normalizeMonth(body.month ?? transaction.month);
      const year = Number(body.year ?? transaction.year);
      if (!month || !Number.isInteger(year)) return res.status(400).json({ message: 'Invalid month or year' });
      transaction.month = month;
      transaction.monthIndex = monthIndexFor(month);
      transaction.year = year;
    }
    if (body.paymentMethod !== undefined) transaction.paymentMethod = clean(body.paymentMethod);
    if (body.referenceNumber !== undefined) transaction.referenceNumber = referenceNumber;
    if (body.idempotencyKey !== undefined) transaction.idempotencyKey = idempotencyKey;
    if (body.notes !== undefined) transaction.notes = clean(body.notes);

    await transaction.save();
    res.json(transaction);
  } catch (error) {
    if (isDuplicateError(error)) {
      return res.status(409).json({ message: 'Duplicate transaction prevented', duplicate: true });
    }
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/transactions/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const transaction = await FinanceTransaction.findById(req.params.id);
    if (!transaction || transaction.school.toString() !== String(req.user._id)) {
      return res.status(404).json({ message: 'Transaction not found' });
    }
    transaction.isDeleted = true;
    transaction.deletedAt = new Date();
    await transaction.save();
    res.json({ message: 'Transaction removed', transaction });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/transactions/:id/voucher', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const transaction = await FinanceTransaction.findById(req.params.id);
    const school = await School.findById(req.user._id);
    if (!transaction || transaction.school.toString() !== String(req.user._id)) {
      return res.status(404).json({ message: 'Transaction not found' });
    }
    const html = renderVoucher({
      school,
      voucherNumber: transaction.voucherNumber,
      title: transaction.title,
      type: transaction.type,
      amount: transaction.amount,
      referenceNumber: transaction.referenceNumber || '—',
      date: transaction.transactionDate,
      rows: [
        ['Category', transaction.category],
        ['Month', `${transaction.month} ${transaction.year}`],
        ['Payment Method', transaction.paymentMethod || '—'],
        ['Notes', transaction.notes || '—'],
      ],
    });
    return sendHtml(res, html, financeFileName('voucher', transaction.voucherNumber));
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/monthly', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const [summary, feeReport] = await Promise.all([
      calculateFinanceSummary({ schoolId: req.user._id, month: req.query.month, year: req.query.year }),
      getFeeReport({ schoolId: req.user._id, month: req.query.month, year: req.query.year }),
    ]);
    const [fees, salaries, transactions] = await Promise.all([
      FeeHistory.find(schoolScope(req.user._id, { month: summary.selectedMonth, year: summary.selectedYear })).populate('student', 'name class section').sort({ createdAt: -1 }),
      SalaryHistory.find(schoolScope(req.user._id, { month: summary.selectedMonth, year: summary.selectedYear })).populate('teacher', 'name').sort({ createdAt: -1 }),
      FinanceTransaction.find(schoolScope(req.user._id, { isDeleted: false, month: summary.selectedMonth, year: summary.selectedYear })).sort({ transactionDate: -1 }),
    ]);
    res.json({
      summary: { ...summary, feeReport },
      fees: fees.map((fee) => serializeFeeHistory(fee)),
      salaries,
      transactions,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/yearly', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const [yearly, feeReport] = await Promise.all([
      calculateYearlyFinance(req.user._id, req.query.year),
      getYearlyFeeReport({ schoolId: req.user._id, year: req.query.year }),
    ]);
    res.json({ ...yearly, feeReport });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/monthly/print', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const [school, summary, feeReport] = await Promise.all([
      School.findById(req.user._id),
      calculateFinanceSummary({ schoolId: req.user._id, month: req.query.month, year: req.query.year }),
      getFeeReport({ schoolId: req.user._id, month: req.query.month, year: req.query.year }),
    ]);
    return sendHtml(res, renderMonthlyReport({ school, summary: { ...summary, feeReport } }), financeFileName('monthly-finance-report', summary.selectedMonth, summary.selectedYear));
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports/yearly/print', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const [school, yearly, feeReport] = await Promise.all([
      School.findById(req.user._id),
      calculateYearlyFinance(req.user._id, req.query.year),
      getYearlyFeeReport({ schoolId: req.user._id, year: req.query.year }),
    ]);
    return sendHtml(res, renderYearlyReport({ school, yearly: { ...yearly, feeReport } }), financeFileName('yearly-finance-report', yearly.year));
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
