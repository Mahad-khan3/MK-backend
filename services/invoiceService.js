const FeeHistory = require('../models/FeeHistory');
const FeePayment = require('../models/FeePayment');
const Invoice = require('../models/Invoice');
const Receipt = require('../models/Receipt');
const School = require('../models/School');
const Student = require('../models/Student');
const { MONTHS, normalizeMonth } = require('../utils/http');
const {
  generateFeeReceiptNumber,
  generateFeeVoucherNumber,
  generateInvoiceNumber,
} = require('../utils/financeIds');

class InvoiceError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const clean = (value) => String(value ?? '').trim();
const round = (value) => Math.round((Number(value) || 0) * 100) / 100;
const sumValues = (rows, getter) => rows.reduce((total, row) => total + (Number(getter(row)) || 0), 0);
const objectIdString = (value) => String(value && value._bsontype ? value : value ?? '');
const isDuplicateError = (error) => Boolean(error && error.code === 11000);

function toPlain(doc) {
  if (!doc) return null;
  if (typeof doc.toObject === 'function') return doc.toObject();
  return { ...doc };
}

function validatePeriod(month, year) {
  const normalizedMonth = normalizeMonth(month);
  const selectedYear = Number(year);
  if (!normalizedMonth) throw new InvoiceError('Invalid month');
  if (!Number.isInteger(selectedYear) || selectedYear < 2000 || selectedYear > 2100) {
    throw new InvoiceError('Invalid year');
  }
  return { month: normalizedMonth, monthIndex: MONTHS.indexOf(normalizedMonth), year: selectedYear };
}

function statusFor(values, now = new Date()) {
  const payable = round(values.payableAmount ?? values.basePayableAmount ?? values.monthlyFee ?? 0);
  const paid = round(values.paidAmount ?? 0);
  const balance = round(Math.max(payable - paid, 0));
  if (balance <= 0) return 'Paid';
  const dueDate = values.dueDate ? new Date(values.dueDate) : null;
  if (dueDate && !Number.isNaN(dueDate.getTime())) {
    const today = new Date(now);
    const due = new Date(dueDate);
    today.setHours(0, 0, 0, 0);
    due.setHours(0, 0, 0, 0);
    if (due < today) return 'Overdue';
  }
  return paid > 0 ? 'Partially Paid' : 'Pending';
}

function serializeInvoice(invoice, now = new Date()) {
  const raw = toPlain(invoice);
  if (!raw) return null;
  const payable = round(raw.payableAmount ?? raw.basePayableAmount ?? raw.monthlyFee ?? 0);
  const paid = round(raw.paidAmount ?? 0);
  const balance = round(Math.max(payable - paid, 0));
  const status = statusFor(raw, now);
  return {
    ...raw,
    id: objectIdString(raw._id),
    invoiceId: objectIdString(raw._id),
    payableAmount: payable,
    paidAmount: paid,
    balanceAmount: balance,
    remainingAmount: balance,
    paymentStatus: status,
    invoiceStatus: status,
    isOverdue: status === 'Overdue',
  };
}

function serializeFeeHistory(fee, now = new Date()) {
  const raw = toPlain(fee);
  if (!raw) return null;
  const payable = round(raw.payableAmount ?? raw.basePayableAmount ?? raw.monthlyFee ?? 0);
  const paid = round(raw.paidAmount ?? 0);
  const balance = round(Math.max(payable - paid, 0));
  const status = statusFor(raw, now);
  return {
    ...raw,
    payableAmount: payable,
    paidAmount: paid,
    balanceAmount: balance,
    remainingAmount: balance,
    paymentStatus: status,
    invoiceStatus: status,
    isOverdue: status === 'Overdue',
  };
}

function monthKeyFrom(value, fallbackIndex = 0, fallbackYear = new Date().getFullYear()) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return { monthIndex: fallbackIndex, year: fallbackYear };
  return { monthIndex: date.getMonth(), year: date.getFullYear() };
}

function computeDueDate({ school, student, monthIndex, year, dueDate }) {
  if (dueDate !== undefined && dueDate !== null && String(dueDate).trim()) {
    const parsed = new Date(dueDate);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  let day = Number(student?.feeDueDay);
  if (!Number.isFinite(day) || day < 1) day = Number(school?.feeConfig?.dueDay);
  if (!Number.isFinite(day) || day < 1) {
    const admission = student?.admissionDate ? new Date(student.admissionDate) : null;
    if (admission && !Number.isNaN(admission.getTime())) day = admission.getUTCDate() || admission.getDate();
  }
  if (!Number.isFinite(day) || day < 1) day = 10;
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const safeDay = Math.min(Math.max(Math.round(day), 1), lastDay);
  return new Date(Date.UTC(year, monthIndex, safeDay, 23, 59, 59, 999));
}

function isBeforeAdmission(student, period) {
  if (!student?.admissionDate) return false;
  const admission = new Date(student.admissionDate);
  if (Number.isNaN(admission.getTime())) return false;
  const admissionKey = admission.getUTCFullYear() * 12 + admission.getUTCMonth();
  const targetKey = period.year * 12 + period.monthIndex;
  return targetKey < admissionKey;
}

function isEligibleStudent(student) {
  return Boolean(student && !student.isDeleted && student.status !== 'Dropped');
}

async function previousDuesFor({ schoolId, studentId, year, monthIndex }) {
  const rows = await Invoice.find({ school: schoolId, student: studentId, remainingAmount: { $gt: 0 } });
  return round(sumValues(rows, (row) => {
    const rowYear = Number(row.year);
    const rowIndex = Number(row.monthIndex ?? MONTHS.indexOf(row.month));
    const isEarlier = rowYear < year || (rowYear === year && rowIndex < monthIndex);
    return isEarlier ? row.remainingAmount ?? row.balanceAmount ?? 0 : 0;
  }));
}

async function findFeeHistoryForInvoice(invoice) {
  if (invoice.feeHistory) {
    const byId = await FeeHistory.findById(invoice.feeHistory);
    if (byId) return byId;
  }
  return FeeHistory.findOne({
    school: invoice.school,
    student: invoice.student,
    month: invoice.month,
    year: invoice.year,
  });
}

async function syncHistoryFromInvoice(invoice) {
  const source = toPlain(invoice);
  const status = statusFor(source);
  let fee = await findFeeHistoryForInvoice(invoice);
  if (!fee) {
    fee = await FeeHistory.create({
      school: invoice.school,
      student: invoice.student,
      month: invoice.month,
      year: invoice.year,
      monthlyFee: source.monthlyFee ?? 0,
    });
  }
  Object.assign(fee, {
    school: invoice.school,
    student: invoice.student,
    invoice: invoice._id,
    month: invoice.month,
    monthIndex: invoice.monthIndex,
    year: invoice.year,
    dueDate: invoice.dueDate,
    monthlyFee: source.monthlyFee ?? 0,
    discount: source.discountPercent ?? 0,
    discountAmount: source.discountAmount ?? 0,
    basePayableAmount: source.basePayableAmount ?? source.payableAmount ?? 0,
    previousDueAmount: source.previousDueAmount ?? 0,
    payableAmount: source.payableAmount ?? 0,
    paidAmount: source.paidAmount ?? 0,
    remainingAmount: source.balanceAmount ?? source.remainingAmount ?? 0,
    paymentStatus: status,
    isGenerated: true,
    paymentDate: invoice.paymentDate,
    paymentMethod: invoice.paymentMethod ?? '',
    receiptNumber: invoice.receiptNumber ?? '',
    voucherNumber: invoice.voucherNumber ?? '',
  });
  await fee.save();
  return fee;
}

async function createSyntheticPaymentFromLegacy(invoice, fee) {
  const source = toPlain(fee);
  const paid = round(source.paidAmount ?? 0);
  if (paid <= 0) return null;
  const existing = await FeePayment.findOne({ school: fee.school, feeHistory: fee._id });
  if (existing) return existing;
  const key = `legacy-${objectIdString(fee._id)}`;
  return FeePayment.create({
    school: fee.school,
    student: fee.student,
    invoice: invoice._id,
    feeHistory: fee._id,
    amount: paid,
    paymentDate: source.paymentDate || source.createdAt || new Date(),
    paymentMethod: source.paymentMethod || '',
    transactionId: source.transactionId || key,
    referenceNumber: source.receiptNumber || '',
    receiptNumber: '',
    voucherNumber: source.voucherNumber || '',
    status: 'Posted',
    idempotencyKey: key,
    notes: 'Migrated from existing fee record',
    recordedBy: undefined,
    createdAt: source.createdAt || new Date(),
    updatedAt: new Date(),
  });
}

async function createInvoiceFromLegacy(fee) {
  const source = toPlain(fee);
  const monthIndex = Number(fee.monthIndex ?? MONTHS.indexOf(fee.month));
  const payable = round(source.payableAmount ?? source.basePayableAmount ?? source.monthlyFee ?? 0);
  const paid = round(source.paidAmount ?? 0);
  const status = statusFor({ ...source, payableAmount: payable, paidAmount: paid });
  const invoice = await Invoice.create({
    school: fee.school,
    student: fee.student,
    feeHistory: fee._id,
    month: fee.month,
    monthIndex,
    year: fee.year,
    invoiceNumber: await generateInvoiceNumber(fee.school, fee.year),
    issueDate: source.createdAt || new Date(),
    dueDate: source.dueDate,
    monthlyFee: round(source.monthlyFee ?? 0),
    discountPercent: round(source.discount ?? 0),
    discountAmount: round(source.discountAmount ?? 0),
    basePayableAmount: round(source.basePayableAmount ?? payable),
    previousDueAmount: round(source.previousDueAmount ?? 0),
    payableAmount: payable,
    paidAmount: paid,
    balanceAmount: round(Math.max(payable - paid, 0)),
    remainingAmount: round(Math.max(payable - paid, 0)),
    paymentStatus: status,
    invoiceStatus: status,
    paymentDate: source.paymentDate,
    paymentMethod: source.paymentMethod || '',
    receiptNumber: source.receiptNumber || '',
    voucherNumber: source.voucherNumber || '',
    notes: '',
    source: 'legacy',
    createdBy: undefined,
    updatedBy: undefined,
    createdAt: source.createdAt || new Date(),
    updatedAt: new Date(),
  });
  fee.invoice = invoice._id;
  await fee.save();
  await createSyntheticPaymentFromLegacy(invoice, fee);
  return invoice;
}

async function backfillLegacyInvoices({ schoolId }) {
  const fees = await FeeHistory.find({ school: schoolId });
  let created = 0;
  let linked = 0;
  for (const fee of fees) {
    const monthIndex = Number(fee.monthIndex ?? MONTHS.indexOf(fee.month));
    const existing = await Invoice.findOne({
      school: schoolId,
      student: fee.student,
      year: fee.year,
      monthIndex,
    });
    if (existing) {
      let changed = false;
      if (!existing.feeHistory) {
        existing.feeHistory = fee._id;
        await existing.save();
        changed = true;
      }
      if (!fee.invoice) {
        fee.invoice = existing._id;
        await fee.save();
        changed = true;
      }
      if (changed) linked += 1;
      continue;
    }
    await createInvoiceFromLegacy(fee);
    created += 1;
  }
  return { created, linked, reviewed: fees.length };
}

async function createMonthlyInvoice({
  schoolId,
  studentId,
  month,
  year,
  dueDate,
  monthlyFee,
  discountAmount,
  discountPercent,
  discount,
  notes,
  createdBy,
  includePreviousDues = true,
}) {
  const period = validatePeriod(month, year);
  const student = await Student.findById(studentId);
  if (!student || String(student.school) !== String(schoolId)) {
    throw new InvoiceError('Student not found', 404);
  }
  if (isBeforeAdmission(student, period)) {
    return { skipped: true, reason: 'before-admission', studentId: objectIdString(student._id) };
  }

  const query = {
    school: schoolId,
    student: student._id,
    year: period.year,
    monthIndex: period.monthIndex,
  };
  const existing = await Invoice.findOne(query);
  if (existing) {
    return { invoice: serializeInvoice(existing), created: false, reason: 'existing' };
  }

  const legacy = await FeeHistory.findOne(query);
  if (legacy) {
    const invoice = await createInvoiceFromLegacy(legacy);
    return { invoice: serializeInvoice(invoice), created: true, reason: 'backfilled' };
  }

  const school = await School.findById(schoolId);
  const baseFee = monthlyFee !== undefined && monthlyFee !== null && monthlyFee !== ''
    ? round(monthlyFee)
    : round(student.monthlyFee ?? 0);
  if (!Number.isFinite(baseFee) || baseFee < 0) throw new InvoiceError('Invalid monthly fee');

  const percent = discountPercent !== undefined ? Number(discountPercent) : Number(discount ?? 0);
  const safePercent = Number.isFinite(percent) ? Math.min(Math.max(percent, 0), 100) : 0;
  const explicitAmount = discountAmount !== undefined
    ? Number(discountAmount)
    : Number(student.feeConcession ?? 0);
  const safeAmount = Number.isFinite(explicitAmount) ? Math.max(explicitAmount, 0) : 0;
  const totalDiscount = round(Math.min(baseFee, safeAmount + (baseFee * safePercent) / 100));
  const basePayable = round(Math.max(baseFee - totalDiscount, 0));
  const previousDue = includePreviousDues
    ? await previousDuesFor({ schoolId, studentId: student._id, year: period.year, monthIndex: period.monthIndex })
    : 0;
  const payable = basePayable;
  const initialStatus = payable > 0 ? 'Pending' : 'Paid';
  const resolvedDueDate = computeDueDate({ school, student, monthIndex: period.monthIndex, year: period.year, dueDate });

  let invoice;
  try {
    invoice = await Invoice.create({
      school: schoolId,
      student: student._id,
      month: period.month,
      monthIndex: period.monthIndex,
      year: period.year,
      invoiceNumber: await generateInvoiceNumber(schoolId, period.year),
      issueDate: new Date(),
      dueDate: resolvedDueDate,
      monthlyFee: baseFee,
      discountPercent: safePercent,
      discountAmount: totalDiscount,
      basePayableAmount: basePayable,
      previousDueAmount: previousDue,
      payableAmount: payable,
      paidAmount: 0,
      balanceAmount: payable,
      remainingAmount: payable,
      paymentStatus: initialStatus,
      invoiceStatus: initialStatus,
      paymentMethod: '',
      receiptNumber: '',
      voucherNumber: await generateFeeVoucherNumber(schoolId, period.year),
      notes: clean(notes),
      source: 'generated',
      createdBy,
      updatedBy: createdBy,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } catch (error) {
    if (isDuplicateError(error)) {
      const duplicate = await Invoice.findOne(query);
      if (duplicate) return { invoice: serializeInvoice(duplicate), created: false, reason: 'existing' };
    }
    throw error;
  }

  let fee = await FeeHistory.findOne(query);
  if (!fee) {
    fee = await FeeHistory.create({
      school: schoolId,
      student: student._id,
      invoice: invoice._id,
      month: period.month,
      monthIndex: period.monthIndex,
      year: period.year,
      dueDate: resolvedDueDate,
      monthlyFee: baseFee,
      discount: safePercent,
      discountAmount: totalDiscount,
      basePayableAmount: basePayable,
      previousDueAmount: previousDue,
      payableAmount: payable,
      paidAmount: 0,
      remainingAmount: payable,
      paymentStatus: initialStatus,
      isGenerated: true,
      paymentMethod: '',
      voucherNumber: invoice.voucherNumber,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } else {
    fee.invoice = invoice._id;
    await fee.save();
  }
  invoice.feeHistory = fee._id;
  await invoice.save();

  return { invoice: serializeInvoice(invoice), feeHistory: serializeFeeHistory(fee), created: true };
}

async function generateMonthlyInvoices({
  schoolId,
  month,
  year,
  studentIds,
  dueDate,
  feeOverrides = {},
  createdBy,
  includePreviousDues = true,
}) {
  const period = validatePeriod(month, year);
  await backfillLegacyInvoices({ schoolId });

  let students = [];
  if (Array.isArray(studentIds) && studentIds.length) {
    const uniqueIds = [...new Set(studentIds.map(objectIdString))];
    for (const id of uniqueIds) {
      const student = await Student.findById(id);
      if (student && String(student.school) === String(schoolId)) students.push(student);
    }
  } else {
    students = await Student.find({ school: schoolId, isDeleted: false, status: 'Active' });
  }

  const result = {
    month: period.month,
    year: period.year,
    totalEligible: students.length,
    created: 0,
    skippedExisting: 0,
    reused: 0,
    skippedIneligible: 0,
    failed: 0,
    invoices: [],
    errors: [],
  };

  for (const student of students) {
    if (!isEligibleStudent(student) || isBeforeAdmission(student, period)) {
      result.skippedIneligible += 1;
      continue;
    }
    const overrides = feeOverrides[objectIdString(student._id)] || {};
    try {
      const outcome = await createMonthlyInvoice({
        schoolId,
        studentId: student._id,
        month: period.month,
        year: period.year,
        dueDate,
        monthlyFee: overrides.monthlyFee,
        discountAmount: overrides.discountAmount,
        discountPercent: overrides.discountPercent,
        notes: overrides.notes,
        createdBy,
        includePreviousDues,
      });
      if (outcome.skipped) {
        result.skippedIneligible += 1;
      } else if (outcome.created) {
        result.created += 1;
        result.invoices.push(outcome.invoice);
      } else {
        result.skippedExisting += 1;
        result.reused += 1;
      }
    } catch (error) {
      result.failed += 1;
      result.errors.push({ studentId: objectIdString(student._id), message: error.message });
    }
  }
  return result;
}

async function recalculateInvoice(invoice) {
  const source = toPlain(invoice);
  const payments = await FeePayment.find({ school: invoice.school, invoice: invoice._id, status: 'Posted' });
  const payable = round(source.payableAmount ?? source.basePayableAmount ?? source.monthlyFee ?? 0);
  const paid = round(sumValues(payments, (payment) => payment.amount));
  const balance = round(Math.max(payable - paid, 0));
  const status = statusFor({ ...source, payableAmount: payable, paidAmount: paid });
  invoice.paidAmount = paid;
  invoice.balanceAmount = balance;
  invoice.remainingAmount = balance;
  invoice.paymentStatus = status;
  invoice.invoiceStatus = status;
  await invoice.save();
  return invoice;
}

async function postPayment({
  schoolId,
  invoiceId,
  amount,
  paymentMethod = '',
  transactionId,
  referenceNumber,
  idempotencyKey,
  paymentDate,
  recordedBy,
  notes,
  receiptNumber,
}) {
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice || String(invoice.school) !== String(schoolId)) {
    throw new InvoiceError('Invoice not found', 404);
  }
  const paymentAmount = round(amount);
  if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
    throw new InvoiceError('Payment amount must be greater than zero');
  }
  const source = toPlain(invoice);
  const payable = round(source.payableAmount ?? source.basePayableAmount ?? source.monthlyFee ?? 0);
  const paid = round(source.paidAmount ?? 0);
  const balance = round(Math.max(payable - paid, 0));
  if (balance <= 0) throw new InvoiceError('Invoice is already fully paid');
  if (paymentAmount > balance) {
    throw new InvoiceError(`Payment cannot exceed remaining balance of ${balance}`);
  }

  const tx = clean(transactionId || referenceNumber);
  const key = clean(idempotencyKey || tx);
  if (tx || key) {
    const clauses = [];
    if (tx) clauses.push({ transactionId: tx });
    if (key) clauses.push({ idempotencyKey: key });
    const duplicate = await FeePayment.findOne({ school: schoolId, $or: clauses });
    if (duplicate) throw new InvoiceError('Duplicate payment reference prevented', 409);
  }

  const date = paymentDate ? new Date(paymentDate) : new Date();
  if (Number.isNaN(date.getTime())) throw new InvoiceError('Invalid payment date');
  const receipt = clean(receiptNumber) || await generateFeeReceiptNumber(schoolId, invoice.year);

  let payment;
  try {
    payment = await FeePayment.create({
      school: schoolId,
      student: invoice.student,
      invoice: invoice._id,
      feeHistory: invoice.feeHistory,
      amount: paymentAmount,
      paymentDate: date,
      paymentMethod: clean(paymentMethod),
      transactionId: tx,
      referenceNumber: clean(referenceNumber || tx),
      receiptNumber: receipt,
      voucherNumber: source.voucherNumber || '',
      status: 'Posted',
      idempotencyKey: key,
      notes: clean(notes),
      recordedBy,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } catch (error) {
    if (isDuplicateError(error)) throw new InvoiceError('Duplicate payment reference prevented', 409);
    throw error;
  }

  await recalculateInvoice(invoice);
  invoice.paymentDate = date;
  invoice.paymentMethod = clean(paymentMethod) || invoice.paymentMethod;
  invoice.receiptNumber = receipt;
  invoice.updatedBy = recordedBy;
  await invoice.save();

  const fee = await syncHistoryFromInvoice(invoice);
  if (receipt && !(await Receipt.findOne({ school: schoolId, feePayment: payment._id }))) {
    await Receipt.create({
      school: schoolId,
      student: invoice.student,
      feeHistory: fee._id,
      invoice: invoice._id,
      feePayment: payment._id,
      receiptNumber: receipt,
    });
  }

  return {
    invoice: serializeInvoice(invoice),
    feePayment: payment,
    feeHistory: serializeFeeHistory(fee),
    receiptNumber: receipt,
  };
}

async function payAllStudentInvoices({ schoolId, studentId, paymentMethod, transactionId, idempotencyKey, recordedBy, notes }) {
  let invoices = await Invoice.find({ school: schoolId, student: studentId, remainingAmount: { $gt: 0 } });
  if (!invoices.length) {
    await backfillLegacyInvoices({ schoolId });
    invoices = await Invoice.find({ school: schoolId, student: studentId, remainingAmount: { $gt: 0 } });
  }
  const baseKey = clean(idempotencyKey || transactionId || `pay-all-${objectIdString(studentId)}`);
  const results = [];
  for (const invoice of invoices) {
    const suffix = objectIdString(invoice._id);
    const result = await postPayment({
      schoolId,
      invoiceId: invoice._id,
      amount: Number(invoice.remainingAmount ?? invoice.balanceAmount ?? 0),
      paymentMethod,
      transactionId: clean(transactionId) ? `${clean(transactionId)}-${suffix}` : `${baseKey}-${suffix}`,
      idempotencyKey: `${baseKey}-${suffix}`,
      recordedBy,
      notes,
    });
    results.push(result);
  }
  return {
    message: 'All fees cleared',
    count: results.length,
    totalPaid: round(sumValues(results, (item) => item.feePayment.amount)),
    results,
  };
}

async function getFeeReport({ schoolId, month, year, skipBackfill = false }) {
  if (!skipBackfill) await backfillLegacyInvoices({ schoolId });
  const now = new Date();
  const period = validatePeriod(month ?? MONTHS[now.getMonth()], year ?? now.getFullYear());
  const [monthlyInvoices, allInvoices, payments] = await Promise.all([
    Invoice.find({ school: schoolId, month: period.month, year: period.year }),
    Invoice.find({ school: schoolId }),
    FeePayment.find({ school: schoolId, status: 'Posted' }),
  ]);
  const monthlyRows = monthlyInvoices.map((invoice) => serializeInvoice(invoice, now));
  const allRows = allInvoices.map((invoice) => serializeInvoice(invoice, now));
  const collected = payments.filter((payment) => {
    const periodOfPayment = monthKeyFrom(payment.paymentDate || payment.createdAt);
    return periodOfPayment.year === period.year && periodOfPayment.monthIndex === period.monthIndex;
  });
  const overdueRows = allRows.filter((row) => row.paymentStatus === 'Overdue');
  const paidCount = monthlyRows.filter((row) => row.paymentStatus === 'Paid').length;
  const partialCount = monthlyRows.filter((row) => row.paymentStatus === 'Partially Paid').length;
  const pendingCount = monthlyRows.filter((row) => row.paymentStatus === 'Pending').length;
  const overdueCount = monthlyRows.filter((row) => row.paymentStatus === 'Overdue').length;

  return {
    school: objectIdString(schoolId),
    month: period.month,
    monthIndex: period.monthIndex,
    year: period.year,
    invoiceCount: monthlyRows.length,
    totalInvoices: monthlyRows.length,
    expectedRevenue: round(sumValues(monthlyRows, (row) => row.basePayableAmount ?? row.payableAmount)),
    discountAmount: round(sumValues(monthlyRows, (row) => row.discountAmount)),
    previousDueAmount: round(sumValues(monthlyRows, (row) => row.previousDueAmount)),
    collectedAgainstInvoices: round(sumValues(monthlyRows, (row) => row.paidAmount)),
    collectedRevenue: round(sumValues(collected, (payment) => payment.amount)),
    paymentCount: collected.length,
    monthlyOutstanding: round(sumValues(monthlyRows, (row) => row.balanceAmount)),
    outstandingBalance: round(sumValues(allRows, (row) => row.balanceAmount)),
    overdueAmount: round(sumValues(overdueRows, (row) => row.balanceAmount)),
    paidCount,
    partialCount,
    pendingCount,
    overdueCount,
    outstandingCount: allRows.filter((row) => row.balanceAmount > 0).length,
    invoices: monthlyRows,
  };
}

async function getYearlyFeeReport({ schoolId, year, skipBackfill = false }) {
  if (!skipBackfill) await backfillLegacyInvoices({ schoolId });
  const selectedYear = Number(year) || new Date().getFullYear();
  const months = [];
  for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
    const report = await getFeeReport({
      schoolId,
      month: MONTHS[monthIndex],
      year: selectedYear,
      skipBackfill: true,
    });
    months.push({
      month: MONTHS[monthIndex],
      monthIndex,
      year: selectedYear,
      expectedRevenue: report.expectedRevenue,
      discountAmount: report.discountAmount,
      collectedRevenue: report.collectedRevenue,
      collectedAgainstInvoices: report.collectedAgainstInvoices,
      monthlyOutstanding: report.monthlyOutstanding,
      invoiceCount: report.invoiceCount,
      paymentCount: report.paymentCount,
    });
  }
  const allInvoices = (await Invoice.find({ school: schoolId })).map((invoice) => serializeInvoice(invoice));
  const totals = {
    expectedRevenue: round(sumValues(months, (row) => row.expectedRevenue)),
    discountAmount: round(sumValues(months, (row) => row.discountAmount)),
    collectedRevenue: round(sumValues(months, (row) => row.collectedRevenue)),
    collectedAgainstInvoices: round(sumValues(months, (row) => row.collectedAgainstInvoices)),
    outstandingBalance: round(sumValues(allInvoices, (row) => row.balanceAmount)),
    overdueAmount: round(sumValues(allInvoices.filter((row) => row.paymentStatus === 'Overdue'), (row) => row.balanceAmount)),
    invoiceCount: months.reduce((total, row) => total + row.invoiceCount, 0),
    paymentCount: months.reduce((total, row) => total + row.paymentCount, 0),
  };
  return { year: selectedYear, months, totals, outstandingCount: allInvoices.filter((row) => row.balanceAmount > 0).length };
}

async function getStudentInvoiceSummary({ schoolId, studentId }) {
  await backfillLegacyInvoices({ schoolId });
  const student = await Student.findById(studentId);
  if (!student || String(student.school) !== String(schoolId)) {
    throw new InvoiceError('Student not found', 404);
  }
  const invoices = (await Invoice.find({ school: schoolId, student: studentId }))
    .map((invoice) => serializeInvoice(invoice))
    .sort((left, right) => (Number(left.year) - Number(right.year)) || (Number(left.monthIndex) - Number(right.monthIndex)));
  return {
    student: toPlain(student),
    invoices,
    summary: {
      expectedRevenue: round(sumValues(invoices, (row) => row.basePayableAmount ?? row.payableAmount)),
      discountAmount: round(sumValues(invoices, (row) => row.discountAmount)),
      collectedRevenue: round(sumValues(invoices, (row) => row.paidAmount)),
      outstandingBalance: round(sumValues(invoices, (row) => row.balanceAmount)),
      overdueAmount: round(sumValues(invoices.filter((row) => row.paymentStatus === 'Overdue'), (row) => row.balanceAmount)),
      invoiceCount: invoices.length,
      paidCount: invoices.filter((row) => row.paymentStatus === 'Paid').length,
      partiallyPaidCount: invoices.filter((row) => row.paymentStatus === 'Partially Paid').length,
      pendingCount: invoices.filter((row) => row.paymentStatus === 'Pending' || row.paymentStatus === 'Overdue').length,
    },
  };
}

async function getInvoiceWithDetails({ schoolId, invoiceId }) {
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice || String(invoice.school) !== String(schoolId)) {
    throw new InvoiceError('Invoice not found', 404);
  }
  const [student, school, payments] = await Promise.all([
    Student.findById(invoice.student),
    School.findById(invoice.school),
    FeePayment.find({ school: schoolId, invoice: invoice._id, status: 'Posted' }).sort({ paymentDate: 1 }),
  ]);
  return {
    invoice: serializeInvoice(invoice),
    student: student ? toPlain(student) : null,
    school: school ? toPlain(school) : null,
    payments: payments.map((payment) => toPlain(payment)),
  };
}

async function listInvoices({ schoolId, month, year, studentId, paymentStatus, limit }) {
  await backfillLegacyInvoices({ schoolId });
  const query = { school: schoolId };
  if (month || year) {
    const period = validatePeriod(month ?? MONTHS[new Date().getMonth()], year ?? new Date().getFullYear());
    query.month = period.month;
    query.year = period.year;
  }
  if (studentId) query.student = studentId;
  const invoices = await Invoice.find(query)
    .populate('student', 'name fatherName studentId class section monthlyFee feeConcession')
    .sort({ year: -1, monthIndex: -1, createdAt: -1 });
  let rows = invoices.map((invoice) => serializeInvoice(invoice));
  if (paymentStatus) rows = rows.filter((row) => row.paymentStatus === paymentStatus);
  if (limit && Number.isFinite(Number(limit))) rows = rows.slice(0, Number(limit));
  return rows;
}

module.exports = {
  InvoiceError,
  backfillLegacyInvoices,
  createMonthlyInvoice,
  generateMonthlyInvoices,
  getFeeReport,
  getInvoiceWithDetails,
  getStudentInvoiceSummary,
  getYearlyFeeReport,
  listInvoices,
  payAllStudentInvoices,
  postPayment,
  recalculateInvoice,
  serializeFeeHistory,
  serializeInvoice,
  statusFor,
  syncHistoryFromInvoice,
};
