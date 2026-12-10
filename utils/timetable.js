const PERIODS = ['First Period', 'Second Period', 'Third Period', 'Fourth Period', 'Fifth Period'];

const normalizePeriod = (value) => {
  const clean = String(value || '').trim().toLowerCase();
  if (!clean) return null;
  const match = PERIODS.find((period) => period.toLowerCase() === clean);
  if (match) return match;
  const numberMatch = clean.match(/^(?:period\s*)?([1-5])(?:st|nd|rd|th)?(?:\s+period)?$/);
  if (numberMatch) return PERIODS[Number(numberMatch[1]) - 1];
  return null;
};

const periodOrder = (period) => {
  const index = PERIODS.indexOf(period);
  return index < 0 ? PERIODS.length : index;
};

module.exports = { PERIODS, normalizePeriod, periodOrder };
