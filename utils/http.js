const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const pickFields = (source, fields) => fields.reduce((result, field) => {
  if (Object.prototype.hasOwnProperty.call(source, field)) {
    result[field] = source[field];
  }
  return result;
}, {});

const normalizeMonth = (month, fallback) => {
  if (month === undefined || month === null || month === '') {
    return fallback ?? MONTHS[new Date().getMonth()];
  }
  const numeric = Number(month);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= 12) {
    return MONTHS[numeric - 1];
  }
  if (typeof month === 'string') {
    const match = MONTHS.find((name) => name.toLowerCase() === month.trim().toLowerCase());
    if (match) return match;
    const index = MONTHS.findIndex((name) => name.toLowerCase().startsWith(month.trim().toLowerCase().slice(0, 3)));
    if (index >= 0) return MONTHS[index];
  }
  return null;
};

const isPositiveAmount = (value) => {
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0;
};

const fileSafeName = (value) => String(value || 'document')
  .replace(/[^a-zA-Z0-9_-]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .toLowerCase() || 'document';

module.exports = { MONTHS, escapeHtml, pickFields, normalizeMonth, isPositiveAmount, fileSafeName };
