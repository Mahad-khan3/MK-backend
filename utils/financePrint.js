const { escapeHtml, fileSafeName } = require('./http');

const money = (value) => `PKR ${Number(value || 0).toLocaleString()}`;
const dateLabel = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('en-GB');
};
const logoHtml = (school) => {
  const logo = typeof school?.logo === 'string' && school.logo.startsWith('data:image/') ? escapeHtml(school.logo) : '';
  return logo ? `<img src="${logo}" alt="School logo" />` : '';
};

const styles = `
  body { font-family: Arial, sans-serif; margin: 28px; color: #1e1b4b; }
  .sheet { max-width: 920px; margin: auto; border: 2px solid #5e17eb; border-radius: 18px; padding: 30px; }
  .top { text-align: center; border-bottom: 2px dashed #ddd; padding-bottom: 16px; }
  .top img { max-height: 64px; }
  .top h1 { color: #5e17eb; margin: 8px 0 4px; font-size: 24px; }
  .top p { margin: 3px 0; color: #666; font-size: 12px; }
  .cards { display: flex; flex-wrap: wrap; gap: 12px; margin: 22px 0; }
  .card { flex: 1 1 150px; border: 1px solid #ddd8f5; border-radius: 12px; padding: 13px; text-align: center; background: #faf8ff; }
  .card strong { display: block; font-size: 17px; color: #5e17eb; }
  .card span { font-size: 11px; color: #666; }
  .card.income strong { color: #047857; }
  .card.expense strong { color: #b91c1c; }
  h3 { margin-top: 24px; font-size: 15px; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 12px; }
  th { background: #5e17eb; color: white; padding: 9px; }
  td { padding: 9px; border-bottom: 1px solid #eee; text-align: center; }
  td.left, th.left { text-align: left; }
  .foot { margin-top: 24px; text-align: center; font-size: 11px; color: #777; }
  .voucher-box { margin-top: 24px; border: 2px solid #5e17eb; border-radius: 14px; padding: 20px; }
  .voucher-box h2 { margin: 0; color: #5e17eb; }
  .big { font-size: 22px; font-weight: bold; }
  @media print { body { margin: 0; } .sheet { border: 0; } }
`;

function renderMonthlyReport({ school, summary }) {
  const cards = [
    ['Fee Income', money(summary.feeIncome), 'income'],
    ['Other Income', money(summary.otherIncome), 'income'],
    ['Total Income', money(summary.totalIncome), 'income'],
    ['Teacher Salaries', money(summary.teacherExpenses), 'expense'],
    ['Employee Salaries', money(summary.employeeExpenses), 'expense'],
    ['Other Expenses', money(summary.otherExpenses), 'expense'],
    ['Total Expenses', money(summary.totalExpenses), 'expense'],
    ['Net Revenue', money(summary.netRevenue), summary.netRevenue >= 0 ? 'income' : 'expense'],
  ].map(([label, value, tone]) => `<div class="card ${tone}"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div>`).join('');
  const feeReport = summary.feeReport || null;
  const feeReportRows = feeReport ? `
      <tr><td class="left">Invoices generated</td><td>${feeReport.totalInvoices}</td></tr>
      <tr><td class="left">Monthly expected revenue</td><td>${money(feeReport.expectedRevenue)}</td></tr>
      <tr><td class="left">Collected this month</td><td>${money(feeReport.collectedRevenue)}</td></tr>
      <tr><td class="left">Outstanding this month</td><td>${money(feeReport.outstandingThisMonth)}</td></tr>
      <tr><td class="left">All-time outstanding balance</td><td>${money(feeReport.outstandingBalance)}</td></tr>
  ` : '';

  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Monthly Finance Report - ${escapeHtml(summary.selectedMonth)} ${summary.selectedYear}</title><style>${styles}</style></head><body><div class="sheet">
    <div class="top">${logoHtml(school)}<h1>${escapeHtml(school?.schoolName || 'School')}</h1><p>Monthly Financial Report</p><p><strong>${escapeHtml(summary.selectedMonth)} ${summary.selectedYear}</strong></p></div>
    <div class="cards">${cards}</div>
    <h3>Collection Summary</h3>
    <table><thead><tr><th class="left">Description</th><th>Amount / Count</th></tr></thead><tbody>
      <tr><td class="left">Paid fee records</td><td>${summary.paidFeeCount}</td></tr>
      <tr><td class="left">Unpaid fee records</td><td>${summary.unpaidFeeCount}</td></tr>
      <tr><td class="left">Partially paid fee records</td><td>${summary.partialFeeCount}</td></tr>
      <tr><td class="left">Monthly fee dues</td><td>${money(summary.monthlyFeeDue)}</td></tr>
      <tr><td class="left">All-time pending fees</td><td>${money(summary.pendingFees)}</td></tr>
      ${feeReportRows}
    </tbody></table>
    <p class="foot">Net Revenue = Total Income - Total Expenses · Computer-generated report</p>
  </div><script>window.print();</script></body></html>`;
}

function renderYearlyReport({ school, yearly }) {
  const { totals, months, year } = yearly;
  const rows = months.map((row) => `
    <tr>
      <td class="left">${escapeHtml(row.month)}</td>
      <td>${money(row.feeIncome)}</td>
      <td>${money(row.otherIncome)}</td>
      <td>${money(row.totalIncome)}</td>
      <td>${money(row.teacherExpenses)}</td>
      <td>${money(row.employeeExpenses)}</td>
      <td>${money(row.otherExpenses)}</td>
      <td>${money(row.totalExpenses)}</td>
      <td>${money(row.netRevenue)}</td>
    </tr>
  `).join('');

  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Yearly Finance Report - ${year}</title><style>${styles}</style></head><body><div class="sheet">
    <div class="top">${logoHtml(school)}<h1>${escapeHtml(school?.schoolName || 'School')}</h1><p>Yearly Financial Report</p><p><strong>${year}</strong></p></div>
    <div class="cards">
      <div class="card income"><strong>${money(totals.totalIncome)}</strong><span>Total Income</span></div>
      <div class="card expense"><strong>${money(totals.totalExpenses)}</strong><span>Total Expenses</span></div>
      <div class="card ${totals.netRevenue >= 0 ? 'income' : 'expense'}"><strong>${money(totals.netRevenue)}</strong><span>Net Revenue</span></div>
    </div>
    <table><thead><tr><th class="left">Month</th><th>Fees</th><th>Other Income</th><th>Income</th><th>Teacher Salaries</th><th>Employee Salaries</th><th>Other Expenses</th><th>Expenses</th><th>Net</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="foot">Net Revenue = Total Income - Total Expenses · Computer-generated report</p>
  </div><script>window.print();</script></body></html>`;
}

function renderVoucher({ school, voucherNumber, title, type, amount, referenceNumber, date, rows = [] }) {
  const details = rows.map(([label, value]) => `<tr><td class="left">${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Voucher ${escapeHtml(voucherNumber)}</title><style>${styles}</style></head><body><div class="sheet">
    <div class="top">${logoHtml(school)}<h1>${escapeHtml(school?.schoolName || 'School')}</h1><p>${escapeHtml(String(type).toUpperCase())} VOUCHER</p></div>
    <div class="voucher-box">
      <h2>${escapeHtml(title)}</h2>
      <p>Voucher No: <strong>${escapeHtml(voucherNumber || '—')}</strong></p>
      <p>Reference: <strong>${escapeHtml(referenceNumber || '—')}</strong></p>
      <p>Date: <strong>${escapeHtml(dateLabel(date))}</strong></p>
      <p class="big">${money(amount)}</p>
      ${details ? `<table><tbody>${details}</tbody></table>` : ''}
    </div>
    <p class="foot">Computer-generated voucher - School ERP</p>
  </div><script>window.print();</script></body></html>`;
}

const financeFileName = (prefix, ...parts) => `${fileSafeName([prefix, ...parts].filter(Boolean).join('-'))}.html`;

module.exports = { renderMonthlyReport, renderYearlyReport, renderVoucher, financeFileName };
