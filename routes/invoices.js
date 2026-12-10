const express = require('express');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const Student = require('../models/Student');
const School = require('../models/School');
const {
  InvoiceError,
  generateMonthlyInvoices,
  getFeeReport,
  getInvoiceWithDetails,
  getStudentInvoiceSummary,
  getYearlyFeeReport,
  listInvoices,
  payAllStudentInvoices,
  postPayment,
} = require('../services/invoiceService');
const {
  renderInvoiceHtml,
  renderInvoicePdf,
  invoiceFileName,
} = require('../utils/invoicePrint');
const {
  renderMonthlyReport,
  renderYearlyReport,
  financeFileName,
} = require('../utils/financePrint');
const { calculateFinanceSummary } = require('../utils/finance');

const clean = (value) => String(value ?? '').trim();
const idString = (value) => String(value && value._bsontype ? value : value ?? '');
const isDuplicateError = (error) => Boolean(error && error.code === 11000);

function withErrors(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof InvoiceError) {
        return res.status(error.status).json({ message: error.message });
      }
      if (isDuplicateError(error)) {
        return res.status(409).json({ message: 'Duplicate invoice or payment prevented' });
      }
      console.error(error);
      return res.status(500).json({ message: 'Server error' });
    }
  };
}

function sendHtml(res, html, filename) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.send(html);
}

router.get('/', protect, requireSchoolAccess, withErrors(async (req, res) => {
  const invoices = await listInvoices({
    schoolId: req.user._id,
    month: req.query.month,
    year: req.query.year,
    studentId: req.query.studentId,
    paymentStatus: req.query.status || req.query.paymentStatus,
    limit: req.query.limit,
  });
  res.json(invoices);
}));

router.post('/generate-month', protect, requireSchoolAccess, withErrors(async (req, res) => {
  const body = req.body || {};
  const studentIds = Array.isArray(body.studentIds)
    ? body.studentIds.map(idString).filter(Boolean)
    : [];
  const feeOverrides = { ...(body.feeOverrides || body.fees || {}) };
  if (body.monthlyFee !== undefined && studentIds.length) {
    studentIds.forEach((id) => {
      feeOverrides[id] = { ...(feeOverrides[id] || {}), monthlyFee: Number(body.monthlyFee) };
    });
  }
  const result = await generateMonthlyInvoices({
    schoolId: req.user._id,
    month: body.month,
    year: body.year,
    studentIds,
    dueDate: body.dueDate,
    feeOverrides,
    includePreviousDues: body.includePreviousDues !== false,
    createdBy: req.user._id,
  });
  res.status(201).json(result);
}));

router.get('/reports/monthly', protect, requireSchoolAccess, withErrors(async (req, res) => {
  res.json(await getFeeReport({ schoolId: req.user._id, month: req.query.month, year: req.query.year }));
}));

router.get('/reports/yearly', protect, requireSchoolAccess, withErrors(async (req, res) => {
  res.json(await getYearlyFeeReport({ schoolId: req.user._id, year: req.query.year }));
}));

router.get('/reports/monthly/print', protect, requireSchoolAccess, withErrors(async (req, res) => {
  const [school, summary] = await Promise.all([
    School.findById(req.user._id),
    calculateFinanceSummary({ schoolId: req.user._id, month: req.query.month, year: req.query.year }),
  ]);
  const feeReport = await getFeeReport({ schoolId: req.user._id, month: req.query.month, year: req.query.year });
  const html = renderMonthlyReport({ school, summary: { ...summary, feeReport } });
  sendHtml(res, html, financeFileName('monthly-invoice-report', feeReport.month, feeReport.year));
}));

router.get('/reports/yearly/print', protect, requireSchoolAccess, withErrors(async (req, res) => {
  const [school, yearly] = await Promise.all([
    School.findById(req.user._id),
    getYearlyFeeReport({ schoolId: req.user._id, year: req.query.year }),
  ]);
  const html = renderYearlyReport({
    school,
    yearly: {
      year: yearly.year,
      months: yearly.months.map((row) => ({ ...row, feeIncome: row.collectedRevenue })),
      totals: {
        totalIncome: yearly.totals.collectedRevenue,
        totalExpenses: 0,
        netRevenue: yearly.totals.collectedRevenue,
      },
    },
  });
  sendHtml(res, html, financeFileName('yearly-invoice-report', yearly.year));
}));

router.get('/student/:studentId/summary', protect, requireSchoolAccess, withErrors(async (req, res) => {
  res.json(await getStudentInvoiceSummary({
    schoolId: req.user._id,
    studentId: idString(req.params.studentId),
  }));
}));

router.patch('/student/:studentId/fee', protect, requireSchoolAccess, withErrors(async (req, res) => {
  const body = req.body || {};
  const student = await Student.findById(req.params.studentId);
  if (!student || String(student.school) !== String(req.user._id)) {
    throw new InvoiceError('Student not found', 404);
  }
  if (body.monthlyFee !== undefined) {
    const fee = Number(body.monthlyFee);
    if (!Number.isFinite(fee) || fee < 0) throw new InvoiceError('Invalid monthly fee');
    student.monthlyFee = fee;
  }
  if (body.feeConcession !== undefined) {
    const concession = Number(body.feeConcession);
    if (!Number.isFinite(concession) || concession < 0) throw new InvoiceError('Invalid concession');
    student.feeConcession = concession;
  }
  if (body.feeDueDay !== undefined && body.feeDueDay !== null && String(body.feeDueDay).trim() !== '') {
    const day = Number(body.feeDueDay);
    if (!Number.isInteger(day) || day < 1 || day > 28) throw new InvoiceError('Fee due day must be between 1 and 28');
    student.feeDueDay = day;
  }
  if (body.feeNotes !== undefined) student.feeNotes = clean(body.feeNotes);
  await student.save();
  res.json(student);
}));

router.post('/pay-all/:studentId', protect, requireSchoolAccess, withErrors(async (req, res) => {
  const body = req.body || {};
  const result = await payAllStudentInvoices({
    schoolId: req.user._id,
    studentId: idString(req.params.studentId),
    paymentMethod: clean(body.paymentMethod),
    transactionId: clean(body.transactionId),
    idempotencyKey: clean(body.idempotencyKey),
    recordedBy: req.user._id,
    notes: clean(body.notes),
  });
  res.json(result);
}));

router.get('/:id', protect, requireSchoolAccess, withErrors(async (req, res) => {
  const detail = await getInvoiceWithDetails({ schoolId: req.user._id, invoiceId: idString(req.params.id) });
  res.json(detail);
}));

router.post('/:id/payments', protect, requireSchoolAccess, withErrors(async (req, res) => {
  const body = req.body || {};
  const result = await postPayment({
    schoolId: req.user._id,
    invoiceId: idString(req.params.id),
    amount: body.amount ?? body.paidAmount,
    paymentMethod: clean(body.paymentMethod),
    transactionId: clean(body.transactionId),
    referenceNumber: clean(body.referenceNumber),
    idempotencyKey: clean(body.idempotencyKey),
    paymentDate: body.paymentDate,
    recordedBy: req.user._id,
    notes: clean(body.notes),
    receiptNumber: clean(body.receiptNumber) || undefined,
  });
  res.status(201).json(result);
}));

async function sendInvoiceDocument(req, res, mode) {
  const detail = await getInvoiceWithDetails({ schoolId: req.user._id, invoiceId: idString(req.params.id) });
  if (mode === 'pdf') {
    const pdf = await renderInvoicePdf(detail);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${invoiceFileName(detail.invoice, 'pdf')}"`);
    return res.send(pdf);
  }
  const html = renderInvoiceHtml({ ...detail, autoPrint: req.query.print === '1' || mode === 'print' });
  return sendHtml(res, html, invoiceFileName(detail.invoice));
}

router.get('/:id/html', protect, requireSchoolAccess, withErrors((req, res) => sendInvoiceDocument(req, res, 'html')));
router.get('/:id/print', protect, requireSchoolAccess, withErrors((req, res) => sendInvoiceDocument(req, res, 'print')));
router.get('/:id/pdf', protect, requireSchoolAccess, withErrors((req, res) => sendInvoiceDocument(req, res, 'pdf')));

module.exports = router;
