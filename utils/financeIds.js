const Counter = require('../models/Counter');

const pad = (value, length = 4) => String(value).padStart(length, '0');

async function nextSequence(key) {
  const counter = await Counter.findOneAndUpdate(
    { key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  return counter.seq;
}

async function generateFeeVoucherNumber(schoolId, year = new Date().getFullYear()) {
  return `FV-${year}-${pad(await nextSequence(`fee-voucher:${schoolId}:${year}`))}`;
}

async function generateFeeReceiptNumber(schoolId, year = new Date().getFullYear()) {
  return `FRC-${year}-${pad(await nextSequence(`fee-receipt:${schoolId}:${year}`))}`;
}

async function generateInvoiceNumber(schoolId, year = new Date().getFullYear()) {
  return `INV-${year}-${pad(await nextSequence(`invoice:${schoolId}:${year}`))}`;
}

async function generateFinanceVoucherNumber(schoolId, type, year = new Date().getFullYear()) {
  const prefix = type === 'income' ? 'INC' : 'EXP';
  return `${prefix}-${year}-${pad(await nextSequence(`finance-voucher:${schoolId}:${type}:${year}`))}`;
}

module.exports = {
  generateFeeVoucherNumber,
  generateFeeReceiptNumber,
  generateInvoiceNumber,
  generateFinanceVoucherNumber,
};
