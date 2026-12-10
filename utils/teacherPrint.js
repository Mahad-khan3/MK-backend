const { escapeHtml, fileSafeName, MONTHS } = require('./http');
const { getLogoDataUri } = require('./studentPrint');

const text = (value, fallback = '—') => {
  const normalized = String(value ?? '').trim();
  return normalized || fallback;
};

const money = (value) => `PKR ${Number(value || 0).toLocaleString()}`;

const list = (values) => {
  if (!Array.isArray(values) || values.length === 0) return '—';
  return values.map((item) => escapeHtml(item)).join(', ');
};

const page = (title, school, body) => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, 'Segoe UI', sans-serif; color: #1E1B4B; margin: 0; background: #F5F3FF; }
    .toolbar { max-width: 960px; margin: 16px auto 0; display: flex; justify-content: flex-end; gap: 10px; }
    .toolbar button { background: linear-gradient(135deg, #2E1A87, #6D28D9); color: #fff; border: 0; border-radius: 999px; padding: 10px 22px; font-size: 14px; font-weight: 600; cursor: pointer; box-shadow: 0 6px 16px rgba(76,29,149,.25); }
    .sheet { max-width: 960px; margin: 16px auto 40px; background: #fff; border: 2px solid #6D28D9; border-radius: 18px; padding: 34px 40px; box-shadow: 0 12px 32px rgba(76,29,149,.12); }
    .head { display: flex; align-items: center; gap: 18px; border-bottom: 2px dashed #DDD6FE; padding-bottom: 18px; margin-bottom: 22px; }
    .head img { height: 66px; max-width: 120px; object-fit: contain; }
    .head h1 { margin: 0; color: #4C1D95; font-size: 27px; letter-spacing: -.02em; }
    .head p { margin: 5px 0 0; color: #6B7280; font-size: 12px; }
    .title { text-align: center; margin: 0 0 22px; }
    .title h2 { margin: 0; font-size: 20px; color: #2E1A87; letter-spacing: .04em; text-transform: uppercase; }
    .title span { display: inline-block; margin-top: 6px; background: #EDE9FE; color: #5B21B6; border-radius: 999px; padding: 3px 14px; font-size: 11px; font-weight: bold; }
    .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px 24px; }
    .field { display: flex; flex-direction: column; gap: 3px; }
    .label { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: #6B7280; font-weight: 700; }
    .value { font-size: 13px; font-weight: 700; border-bottom: 1px solid #E5E7EB; padding-bottom: 3px; min-height: 20px; }
    h3.section { margin: 24px 0 12px; font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: #5B21B6; border-left: 4px solid #7C3AED; padding-left: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th { background: #EDE9FE; color: #4C1D95; text-align: left; padding: 9px 10px; border: 1px solid #DDD6FE; }
    td { padding: 9px 10px; border: 1px solid #E5E7EB; }
    .total-row td { background: #F5F3FF; font-weight: bold; }
    .declaration { background: #F8F6FF; border: 1px solid #EDE9FE; border-radius: 12px; padding: 14px 18px; font-size: 12px; line-height: 1.7; color: #4B5563; }
    .footer { text-align: center; margin-top: 22px; font-size: 10px; color: #9CA3AF; }
    @media print {
      body { background: #fff; }
      .toolbar { display: none; }
      .sheet { border: 0; box-shadow: none; margin: 0; max-width: none; padding: 0; }
      * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <div class="toolbar"><button type="button" onclick="window.print()">Print Report</button></div>
  <div class="sheet">
    <div class="head">
      ${school?.logoDataUri ? `<img src="${escapeHtml(school.logoDataUri)}" alt="School logo" />` : ''}
      <div>
        <h1>${escapeHtml(text(school?.schoolName, 'School Name'))}</h1>
        <p>${escapeHtml(text(school?.address, 'School address'))}${school?.phone ? ` &nbsp;|&nbsp; ${escapeHtml(school.phone)}` : ''}</p>
        <p>Teacher Records Office</p>
      </div>
    </div>
    ${body}
    <div class="footer">Computer-generated from SchoolERP on ${new Date().toLocaleString('en-GB')}</div>
  </div>
</body>
</html>`;

const schoolView = (school) => ({
  schoolName: school?.schoolName || '',
  address: school?.address || '',
  phone: school?.phone || '',
  logoDataUri: getLogoDataUri(school?.logo),
});

function renderTeacherProfile({ teacher, school, salaryHistory = [], totals = {}, currentMonthStatus = {} }) {
  const s = teacher || {};
  const qualifications = Array.isArray(s.qualifications) ? s.qualifications : [];
  const qualificationRows = qualifications.length ? qualifications.map((q) => `
    <tr>
      <td>${escapeHtml(text(q.degree))}</td>
      <td>${escapeHtml(text(q.institute))}</td>
      <td>${escapeHtml(text(q.year, '—'))}</td>
      <td>${escapeHtml(text(q.result, '—'))}</td>
    </tr>`).join('') : '<tr><td colspan="4" style="text-align:center;color:#9CA3AF">No qualification records</td></tr>';

  const body = `
    <div class="title">
      <h2>Teacher Profile</h2>
      <span>${escapeHtml(text(s.teacherId, 'ID pending'))} &nbsp;·&nbsp; ${escapeHtml(s.status || 'Active')}</span>
    </div>
    <div class="grid">
      <div class="field"><span class="label">Teacher Name</span><span class="value">${escapeHtml(text(s.name))}</span></div>
      <div class="field"><span class="label">Joining Date</span><span class="value">${s.joiningDate ? escapeHtml(new Date(s.joiningDate).toLocaleDateString('en-GB')) : '—'}</span></div>
      <div class="field"><span class="label">Phone</span><span class="value">${escapeHtml(text(s.phone))}</span></div>
      <div class="field"><span class="label">Email</span><span class="value">${escapeHtml(text(s.email))}</span></div>
      <div class="field"><span class="label">Gender</span><span class="value">${escapeHtml(text(s.gender))}</span></div>
      <div class="field"><span class="label">Emergency Contact</span><span class="value">${escapeHtml(text(s.emergencyContact))}</span></div>
      <div class="field" style="grid-column:1/-1"><span class="label">Address</span><span class="value">${escapeHtml(text(s.address))}</span></div>
    </div>

    <h3 class="section">Qualification</h3>
    <table>
      <thead><tr><th>Degree</th><th>Institute</th><th>Year</th><th>Result</th></tr></thead>
      <tbody>${qualificationRows}</tbody>
    </table>

    <h3 class="section">Assignments &amp; Experience</h3>
    <div class="grid">
      <div class="field"><span class="label">Assigned Subjects</span><span class="value">${list(s.assignedSubjects?.length ? s.assignedSubjects : s.subjects)}</span></div>
      <div class="field"><span class="label">Assigned Classes</span><span class="value">${list(s.assignedClasses)}</span></div>
      <div class="field" style="grid-column:1/-1"><span class="label">Experience</span><span class="value">${escapeHtml(text(s.experience))}</span></div>
    </div>

    <h3 class="section">Salary Details</h3>
    <div class="grid">
      <div class="field"><span class="label">Monthly Salary</span><span class="value">${money(s.salary)}</span></div>
      <div class="field"><span class="label">Current Month Status</span><span class="value">${escapeHtml(text(currentMonthStatus?.paymentStatus, 'Unpaid'))}</span></div>
      <div class="field"><span class="label">Total Paid</span><span class="value">${money(totals.totalPaid)}</span></div>
      <div class="field"><span class="label">Total Due</span><span class="value">${money(totals.totalDue)}</span></div>
      <div class="field"><span class="label">Bank</span><span class="value">${escapeHtml(text(s.salaryDetails?.bankName))}</span></div>
      <div class="field"><span class="label">Account Number</span><span class="value">${escapeHtml(text(s.salaryDetails?.accountNumber))}</span></div>
      <div class="field"><span class="label">Allowances</span><span class="value">${money(s.salaryDetails?.allowances)}</span></div>
      <div class="field"><span class="label">Deductions</span><span class="value">${money(s.salaryDetails?.deductions)}</span></div>
    </div>

    <h3 class="section">Declaration</h3>
    <div class="declaration">This profile is an official record of the teacher's employment, contact, qualification, assignment and salary information. Please report any discrepancy to the school office.</div>`;

  return page(`${text(s.name, 'Teacher')} - Profile`, schoolView(school), body);
}

function renderMonthlyReport({ teacher, school, rows = [], month, year, totals = {} }) {
  const s = teacher || {};
  const reportRows = rows.length ? rows.map((row) => `
    <tr>
      <td>${escapeHtml(text(row.month))} ${escapeHtml(text(row.year))}</td>
      <td>${money(row.monthlySalary)}</td>
      <td>${money(row.paidAmount)}</td>
      <td>${money(row.remainingAmount)}</td>
      <td>${escapeHtml(text(row.paymentStatus))}</td>
      <td>${escapeHtml(text(row.receiptNumber))}</td>
    </tr>`).join('') : `<tr><td colspan="6" style="text-align:center;color:#9CA3AF">No salary records</td></tr>`;

  const body = `
    <div class="title">
      <h2>Teacher Monthly Salary Report</h2>
      <span>${escapeHtml(text(s.teacherId, 'ID pending'))} &nbsp;·&nbsp; ${escapeHtml(text(s.name))}</span>
    </div>
    <div class="grid">
      <div class="field"><span class="label">Report Month</span><span class="value">${escapeHtml(text(month))} ${escapeHtml(text(year))}</span></div>
      <div class="field"><span class="label">Monthly Salary</span><span class="value">${money(s.salary)}</span></div>
      <div class="field"><span class="label">Total Paid</span><span class="value">${money(totals.totalPaid)}</span></div>
      <div class="field"><span class="label">Total Due</span><span class="value">${money(totals.totalDue)}</span></div>
    </div>

    <h3 class="section">Salary Payment History</h3>
    <table>
      <thead><tr><th>Month</th><th>Monthly Salary</th><th>Paid</th><th>Due</th><th>Status</th><th>Receipt</th></tr></thead>
      <tbody>
        ${reportRows}
        <tr class="total-row"><td colspan="2">Total</td><td>${money(totals.totalPaid)}</td><td>${money(totals.totalDue)}</td><td colspan="2"></td></tr>
      </tbody>
    </table>

    <h3 class="section">Assigned Classes &amp; Subjects</h3>
    <div class="grid">
      <div class="field"><span class="label">Classes</span><span class="value">${list(s.assignedClasses)}</span></div>
      <div class="field"><span class="label">Subjects</span><span class="value">${list(s.assignedSubjects?.length ? s.assignedSubjects : s.subjects)}</span></div>
    </div>

    <h3 class="section">Certification</h3>
    <div class="declaration">This statement summarizes salary payments recorded for ${escapeHtml(text(s.name))} up to ${escapeHtml(text(month))} ${escapeHtml(text(year))}. Generated months: ${escapeHtml(String(rows.length))}.</div>`;

  return page(`${text(s.name, 'Teacher')} - Monthly Report`, schoolView(school), body);
}

function teacherFileName(teacher, label) {
  return `${fileSafeName(teacher?.name || 'teacher')}-${fileSafeName(label)}.html`;
}

module.exports = {
  MONTHS,
  renderTeacherProfile,
  renderMonthlyReport,
  teacherFileName,
  schoolView,
};
