const FeeHistory = require('../models/FeeHistory');
const SalaryHistory = require('../models/SalaryHistory');
const FinanceTransaction = require('../models/FinanceTransaction');
const { MONTHS, normalizeMonth } = require('./http');

const sum = (rows, field) => rows.reduce((total, row) => total + (Number(row[field]) || 0), 0);

const indexOfMonth = (month) => {
  const byName = MONTHS.indexOf(month);
  return byName >= 0 ? byName : Number(month) - 1;
};

function emptyBucket(month, monthIndex, year) {
  return {
    month,
    monthIndex,
    year,
    feeIncome: 0,
    otherIncome: 0,
    totalIncome: 0,
    teacherExpenses: 0,
    employeeExpenses: 0,
    otherExpenses: 0,
    totalExpenses: 0,
    netRevenue: 0,
  };
}

function applyBucket(bucket, rows) {
  bucket.feeIncome = sum(rows.fees, 'paidAmount');
  bucket.otherIncome = sum(rows.transactions.filter((row) => row.type === 'income' && row.category === 'Other Income'), 'amount');
  bucket.teacherExpenses = sum(rows.salaries, 'paidAmount');
  bucket.employeeExpenses = sum(rows.transactions.filter((row) => row.type === 'expense' && row.category === 'Employee Salary'), 'amount');
  bucket.otherExpenses = sum(rows.transactions.filter((row) => row.type === 'expense' && row.category === 'Other Expense'), 'amount');
  bucket.totalIncome = bucket.feeIncome + bucket.otherIncome;
  bucket.totalExpenses = bucket.teacherExpenses + bucket.employeeExpenses + bucket.otherExpenses;
  bucket.netRevenue = bucket.totalIncome - bucket.totalExpenses;
  return bucket;
}

async function calculateFinanceSummary({ schoolId, month, year }) {
  const selectedMonth = normalizeMonth(month, MONTHS[new Date().getMonth()]);
  const selectedYear = Number(year) || new Date().getFullYear();
  const [fees, salaries, transactions, pendingResult] = await Promise.all([
    FeeHistory.find({ school: schoolId, month: selectedMonth, year: selectedYear }).select('paidAmount remainingAmount paymentStatus'),
    SalaryHistory.find({ school: schoolId, month: selectedMonth, year: selectedYear }).select('paidAmount remainingAmount'),
    FinanceTransaction.find({ school: schoolId, isDeleted: false, month: selectedMonth, year: selectedYear }),
    FeeHistory.aggregate([
      { $match: { school: schoolId, remainingAmount: { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: '$remainingAmount' } } },
    ]),
  ]);

  const bucket = applyBucket(emptyBucket(selectedMonth, indexOfMonth(selectedMonth), selectedYear), { fees, salaries, transactions });
  return {
    ...bucket,
    collectedFees: bucket.feeIncome,
    pendingFees: pendingResult[0]?.total || 0,
    monthlyFeeDue: sum(fees, 'remainingAmount'),
    paidFeeCount: fees.filter((fee) => fee.paymentStatus === 'Paid').length,
    unpaidFeeCount: fees.filter((fee) => (Number(fee.remainingAmount) || 0) > 0 && fee.paymentStatus !== 'Partially Paid').length,
    partialFeeCount: fees.filter((fee) => fee.paymentStatus === 'Partially Paid').length,
    transactionCount: transactions.length,
    salaryRecordCount: salaries.length,
  };
}

async function calculateYearlyFinance(schoolId, year) {
  const selectedYear = Number(year) || new Date().getFullYear();
  const [fees, salaries, transactions] = await Promise.all([
    FeeHistory.find({ school: schoolId, year: selectedYear }).select('month monthIndex paidAmount remainingAmount'),
    SalaryHistory.find({ school: schoolId, year: selectedYear }).select('month monthIndex paidAmount'),
    FinanceTransaction.find({ school: schoolId, year: selectedYear, isDeleted: false }),
  ]);

  const months = MONTHS.map((month, monthIndex) => applyBucket(emptyBucket(month, monthIndex, selectedYear), {
    fees: fees.filter((row) => (row.monthIndex ?? indexOfMonth(row.month)) === monthIndex),
    salaries: salaries.filter((row) => (row.monthIndex ?? indexOfMonth(row.month)) === monthIndex),
    transactions: transactions.filter((row) => (row.monthIndex ?? indexOfMonth(row.month)) === monthIndex),
  }));

  const totals = months.reduce((acc, row) => ({
    feeIncome: acc.feeIncome + row.feeIncome,
    otherIncome: acc.otherIncome + row.otherIncome,
    totalIncome: acc.totalIncome + row.totalIncome,
    teacherExpenses: acc.teacherExpenses + row.teacherExpenses,
    employeeExpenses: acc.employeeExpenses + row.employeeExpenses,
    otherExpenses: acc.otherExpenses + row.otherExpenses,
    totalExpenses: acc.totalExpenses + row.totalExpenses,
    netRevenue: acc.netRevenue + row.netRevenue,
  }), {
    feeIncome: 0,
    otherIncome: 0,
    totalIncome: 0,
    teacherExpenses: 0,
    employeeExpenses: 0,
    otherExpenses: 0,
    totalExpenses: 0,
    netRevenue: 0,
  });

  return { year: selectedYear, months, totals };
}

module.exports = { calculateFinanceSummary, calculateYearlyFinance, indexOfMonth, emptyBucket, applyBucket };
