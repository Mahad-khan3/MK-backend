const express = require('express');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const Student = require('../models/Student');
const Teacher = require('../models/Teacher');
const FeeHistory = require('../models/FeeHistory');
const SalaryHistory = require('../models/SalaryHistory');
const DashboardHistory = require('../models/DashboardHistory');
const School = require('../models/School');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { MONTHS, normalizeMonth, escapeHtml, fileSafeName } = require('../utils/http');
const { calculateFinanceSummary } = require('../utils/finance');
const { buildRoleDashboard } = require('../utils/dashboardOverview');

router.get('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const now = new Date();
    const currentMonth = now.getMonth() + 1;
    const currentYear = now.getFullYear();
    const selMonth = req.query.month ? parseInt(req.query.month) : currentMonth;
    const selYear = req.query.year ? parseInt(req.query.year) : currentYear;
    const schoolId = req.user._id;
    const monthName = getMonthName(selMonth);

    const [studentCounts, expectedRevenueResult, currentFeeAgg, pendingDuesResult, currentSalaryAgg, pendingSalariesResult, history] = await Promise.all([
      Student.aggregate([
        { $match: { school: schoolId } },
        { $group: { _id: null, total: { $sum: 1 }, boys: { $sum: { $cond: [{ $eq: ['$gender', 'Male'] }, 1, 0] } }, girls: { $sum: { $cond: [{ $eq: ['$gender', 'Female'] }, 1, 0] } } } }
      ]),
      Student.aggregate([
        { $match: { school: schoolId } },
        { $group: { _id: null, total: { $sum: '$monthlyFee' } } }
      ]),
      FeeHistory.aggregate([
        { $match: { school: schoolId, month: monthName, year: selYear } },
        { $group: { _id: null, collected: { $sum: '$paidAmount' } } }
      ]),
      FeeHistory.aggregate([
        { $match: { school: schoolId } },
        { $group: { _id: null, total: { $sum: '$remainingAmount' } } }
      ]),
      SalaryHistory.aggregate([
        { $match: { school: schoolId, month: monthName, year: selYear } },
        { $group: { _id: null, totalSalary: { $sum: '$monthlySalary' }, paidSalary: { $sum: '$paidAmount' }, remainingSalary: { $sum: '$remainingAmount' } } }
      ]),
      SalaryHistory.aggregate([
        { $match: { school: schoolId } },
        { $group: { _id: null, total: { $sum: '$remainingAmount' } } }
      ]),
      DashboardHistory.find({
        school: schoolId,
        $or: [
          { year: currentYear, month: { $gte: currentMonth - 5, $lte: currentMonth } },
          { year: currentYear - 1, month: { $gte: currentMonth + 7 } }
        ]
      }).sort({ year: 1, month: 1 })
    ]);

    const sc = studentCounts[0] || { total: 0, boys: 0, girls: 0 };
    const totalStudents = sc.total;
    const boys = sc.boys;
    const girls = sc.girls;
    const totalTeachers = await Teacher.countDocuments({ school: schoolId });
    const expectedRevenue = expectedRevenueResult[0]?.total || 0;
    const collectedFees = currentFeeAgg[0]?.collected || 0;
    const remainingFees = Math.max(expectedRevenue - collectedFees, 0);
    const pendingDues = Math.max(pendingDuesResult[0]?.total || 0, 0);
    const cs = currentSalaryAgg[0] || { totalSalary: 0, paidSalary: 0, remainingSalary: 0 };
    const finance = await calculateFinanceSummary({ schoolId, month: monthName, year: selYear });
    const totalTeacherSalaries = cs.totalSalary;
    const paidTeacherSalaries = finance.teacherExpenses;
    const remainingTeacherSalaries = Math.max(cs.remainingSalary, 0);
    const totalPendingSalaries = Math.max(pendingSalariesResult[0]?.total || 0, 0);

    res.json({
      totalStudents, boys, girls, totalTeachers,
      expectedRevenue, collectedFees, remainingFees, pendingDues,
      totalTeacherSalaries, paidTeacherSalaries, remainingTeacherSalaries, totalPendingSalaries,
      otherIncome: finance.otherIncome,
      employeeExpenses: finance.employeeExpenses,
      otherExpenses: finance.otherExpenses,
      totalIncome: finance.totalIncome,
      totalExpenses: finance.totalExpenses,
      netRevenue: finance.netRevenue,
      history,
      selectedMonth: selMonth, selectedYear: selYear,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/overview', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const overview = await buildRoleDashboard({
      schoolId: req.user._id,
      monthInput: req.query.month,
      yearInput: req.query.year,
    });
    res.json(overview);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reports', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const report = await buildMonthlyReport(req.user._id, req.query.month, req.query.year);
    res.json(report);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/save-history', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const { month, year } = req.body;
    const existing = await DashboardHistory.findOne({
      school: req.user._id,
      month,
      year,
    });
    if (existing) {
      return res.status(400).json({ message: 'History already exists for this month' });
    }
    const totalStudents = await Student.countDocuments({ school: req.user._id });
    const boys = await Student.countDocuments({ school: req.user._id, gender: 'Male' });
    const girls = await Student.countDocuments({ school: req.user._id, gender: 'Female' });
    const totalTeachers = await Teacher.countDocuments({ school: req.user._id });
    
    const fees = await FeeHistory.find({
      school: req.user._id,
      month: getMonthName(month),
      year,
    });
    const expectedRevenue = fees.reduce((acc, fee) => acc + fee.monthlyFee, 0);
    const collectedFees = fees.reduce((acc, fee) => acc + fee.paidAmount, 0);
    const remainingFees = fees.reduce((acc, fee) => acc + fee.remainingAmount, 0);
    const allFees = await FeeHistory.find({ school: req.user._id });
    const pendingDues = allFees.reduce((acc, fee) => acc + fee.remainingAmount, 0);

    const salaries = await SalaryHistory.find({
      school: req.user._id,
      month: getMonthName(month),
      year,
    });
    const totalTeacherSalaries = salaries.reduce((acc, salary) => acc + salary.monthlySalary, 0);
    const paidTeacherSalaries = salaries.reduce((acc, salary) => acc + salary.paidAmount, 0);
    const remainingTeacherSalaries = salaries.reduce((acc, salary) => acc + salary.remainingAmount, 0);
    const allSalaries = await SalaryHistory.find({ school: req.user._id });
    const totalPendingSalaries = allSalaries.reduce((acc, salary) => acc + salary.remainingAmount, 0);
    const finance = await calculateFinanceSummary({ schoolId: req.user._id, month: getMonthName(month), year });

    const history = await DashboardHistory.create({
      school: req.user._id,
      month,
      year,
      totalStudents,
      boys,
      girls,
      totalTeachers,
      expectedRevenue,
      collectedFees,
      remainingFees,
      pendingDues,
      totalTeacherSalaries,
      paidTeacherSalaries,
      remainingTeacherSalaries,
      totalPendingSalaries,
      otherIncome: finance.otherIncome,
      employeeExpenses: finance.employeeExpenses,
      otherExpenses: finance.otherExpenses,
      totalIncome: finance.totalIncome,
      totalExpenses: finance.totalExpenses,
      netRevenue: finance.netRevenue,
    });
    res.status(201).json(history);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

async function buildMonthlyReport(schoolId, monthInput, yearInput) {
  const selectedMonth = normalizeMonth(monthInput, MONTHS[new Date().getMonth()]);
  const selectedYear = Number(yearInput) || new Date().getFullYear();

  const [totalStudents, totalTeachers, expectedResult, feesResult, duesResult, salaryResult, pendingSalaryResult, history] = await Promise.all([
    Student.countDocuments({ school: schoolId }),
    Teacher.countDocuments({ school: schoolId, isDeleted: false }),
    Student.aggregate([
      { $match: { school: schoolId } },
      { $group: { _id: null, total: { $sum: '$monthlyFee' } } }
    ]),
    FeeHistory.aggregate([
      { $match: { school: schoolId, month: selectedMonth, year: selectedYear } },
      { $group: { _id: null, generatedRevenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$paidAmount', 0] } }, collected: { $sum: '$paidAmount' } } }
    ]),
    FeeHistory.aggregate([
      { $match: { school: schoolId } },
      { $group: { _id: null, total: { $sum: '$remainingAmount' } } }
    ]),
    SalaryHistory.aggregate([
      { $match: { school: schoolId, month: selectedMonth, year: selectedYear } },
      { $group: { _id: null, totalSalary: { $sum: '$monthlySalary' }, paidSalary: { $sum: '$paidAmount' }, remainingSalary: { $sum: '$remainingAmount' } } }
    ]),
    SalaryHistory.aggregate([
      { $match: { school: schoolId } },
      { $group: { _id: null, total: { $sum: '$remainingAmount' } } }
    ]),
    DashboardHistory.find({ school: schoolId }).sort({ year: -1, month: -1 }).limit(6)
  ]);

  const expectedRevenue = expectedResult[0]?.total || 0;
  const generatedRevenue = feesResult[0]?.generatedRevenue || 0;
  const salary = salaryResult[0] || { totalSalary: 0, paidSalary: 0, remainingSalary: 0 };
  const finance = await calculateFinanceSummary({ schoolId, month: selectedMonth, year: selectedYear });
  return {
    expectedRevenue,
    generatedRevenue,
    remainingRevenue: Math.max(expectedRevenue - generatedRevenue, 0),
    pendingDues: duesResult[0]?.total || 0,
    totalStudents,
    totalTeachers,
    totalTeacherSalaries: salary.totalSalary,
    paidTeacherSalaries: finance.teacherExpenses,
    remainingTeacherSalaries: salary.remainingSalary,
    totalPendingSalaries: pendingSalaryResult[0]?.total || 0,
    otherIncome: finance.otherIncome,
    employeeExpenses: finance.employeeExpenses,
    otherExpenses: finance.otherExpenses,
    totalIncome: finance.totalIncome,
    totalExpenses: finance.totalExpenses,
    netRevenue: finance.netRevenue,
    selectedMonth,
    selectedYear,
    history,
  };
}

router.get('/reports/pdf', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const report = await buildMonthlyReport(req.user._id, req.query.month, req.query.year);
    const school = await School.findById(req.user._id).select('schoolName address phone');
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage([595.28, 841.89]);
    const { width, height } = page.getSize();
    const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
    const accent = rgb(0.37, 0.09, 0.92);
    const ink = rgb(0.12, 0.10, 0.20);
    const muted = rgb(0.42, 0.42, 0.48);
    const ascii = (value) => String(value ?? '').replace(/[^\x20-\x7E]/g, '');
    const money = (value) => `PKR ${Number(value || 0).toLocaleString('en-US')}`;

    page.drawRectangle({ x: 0, y: height - 96, width, height: 96, color: accent });
    page.drawText('MONTHLY REVENUE REPORT', { x: 42, y: height - 42, size: 20, font: bold, color: rgb(1, 1, 1) });
    page.drawText(`${report.selectedMonth} ${report.selectedYear}`, { x: 42, y: height - 68, size: 11, font: regular, color: rgb(1, 1, 1) });

    page.drawText(ascii(school?.schoolName || 'School'), { x: 42, y: height - 132, size: 15, font: bold, color: ink });
    page.drawText(ascii([school?.address, school?.phone].filter(Boolean).join(' | ')), { x: 42, y: height - 152, size: 9, font: regular, color: muted });
    page.drawText(`Generated: ${new Date().toLocaleDateString('en-GB')}`, { x: width - 190, y: height - 132, size: 9, font: regular, color: muted });

    const cards = [
      ['Expected Revenue', money(report.expectedRevenue)],
      ['Collected Revenue', money(report.generatedRevenue)],
      ['Remaining Revenue', money(report.remainingRevenue)],
      ['Pending Dues', money(report.pendingDues)],
      ['Active Students', String(report.totalStudents)],
      ['Total Teachers', String(report.totalTeachers || 0)],
      ['Teacher Salaries', money(report.totalTeacherSalaries)],
      ['Other Income', money(report.otherIncome)],
      ['Employee Salaries', money(report.employeeExpenses)],
      ['Total Expenses', money(report.totalExpenses)],
      ['Net Revenue', money(report.netRevenue)],
    ];
    cards.forEach(([label, value], index) => {
      const x = 42 + (index % 2) * 260;
      const y = height - 220 - Math.floor(index / 2) * 74;
      page.drawRectangle({ x, y, width: 240, height: 60, borderColor: accent, borderWidth: 1, color: rgb(0.98, 0.97, 1) });
      page.drawText(ascii(label), { x: x + 14, y: y + 36, size: 9, font: regular, color: muted });
      page.drawText(ascii(value), { x: x + 14, y: y + 15, size: 15, font: bold, color: ink });
    });

    let tableY = height - 520;
    page.drawText('Recent Monthly History', { x: 42, y: tableY, size: 12, font: bold, color: ink });
    tableY -= 22;
    page.drawLine({ start: { x: 42, y: tableY }, end: { x: width - 42, y: tableY }, thickness: 1, color: accent });
    tableY -= 18;
    page.drawText('Month', { x: 42, y: tableY, size: 9, font: bold, color: ink });
    page.drawText('Expected', { x: 200, y: tableY, size: 9, font: bold, color: ink });
    page.drawText('Collected', { x: 310, y: tableY, size: 9, font: bold, color: ink });
    page.drawText('Pending', { x: 430, y: tableY, size: 9, font: bold, color: ink });
    tableY -= 8;
    (report.history || []).forEach((entry) => {
      tableY -= 20;
      page.drawText(ascii(`${MONTHS[entry.month - 1] || entry.month} ${entry.year}`), { x: 42, y: tableY, size: 9, font: regular, color: ink });
      page.drawText(ascii(money(entry.expectedRevenue)), { x: 200, y: tableY, size: 9, font: regular, color: ink });
      page.drawText(ascii(money(entry.collectedFees)), { x: 310, y: tableY, size: 9, font: regular, color: ink });
      page.drawText(ascii(money(entry.pendingDues)), { x: 430, y: tableY, size: 9, font: regular, color: ink });
      page.drawLine({ start: { x: 42, y: tableY - 6 }, end: { x: width - 42, y: tableY - 6 }, thickness: 0.4, color: muted });
    });
    if (!report.history?.length) {
      tableY -= 20;
      page.drawText('No saved snapshots yet. Save a snapshot from the Reports page to see history.', { x: 42, y: tableY, size: 9, font: regular, color: muted });
    }

    page.drawText('Computer-generated report - School ERP', { x: 42, y: 40, size: 8, font: regular, color: muted });
    const bytes = await pdfDoc.save();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=monthly-report-${fileSafeName(report.selectedMonth)}-${report.selectedYear}.pdf`);
    return res.send(Buffer.from(bytes));
  } catch (error) {
    console.error('PDF report error:', error);
    return res.status(500).json({ message: 'Failed to generate PDF report' });
  }
});

router.get('/reports/print', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const report = await buildMonthlyReport(req.user._id, req.query.month, req.query.year);
    const school = await School.findById(req.user._id).select('schoolName address phone logo');
    const logo = typeof school?.logo === 'string' && school.logo.startsWith('data:image/') ? escapeHtml(school.logo) : '';
    const rows = (report.history || []).map((entry) => `
      <tr>
        <td>${escapeHtml(MONTHS[entry.month - 1] || entry.month)} ${entry.year}</td>
        <td>PKR ${Number(entry.expectedRevenue || 0).toLocaleString()}</td>
        <td>PKR ${Number(entry.collectedFees || 0).toLocaleString()}</td>
        <td>PKR ${Number(entry.pendingDues || 0).toLocaleString()}</td>
        <td>PKR ${Number(entry.totalTeacherSalaries || 0).toLocaleString()}</td>
        <td>PKR ${Number(entry.paidTeacherSalaries || 0).toLocaleString()}</td>
        <td>PKR ${Number(entry.netRevenue || 0).toLocaleString()}</td>
      </tr>
    `).join('');

    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Disposition', 'inline; filename="monthly-report.html"');
    return res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>Monthly Report - ${escapeHtml(report.selectedMonth)} ${report.selectedYear}</title>
        <style>
          body { font-family: Arial, sans-serif; margin: 30px; color: #1e1b4b; }
          .sheet { max-width: 850px; margin: auto; border: 2px solid #5e17eb; border-radius: 16px; padding: 32px; }
          .top { text-align: center; border-bottom: 2px dashed #ddd; padding-bottom: 16px; }
          .top img { max-height: 60px; }
          .top h1 { color: #5e17eb; margin: 8px 0 4px; }
          .cards { display: flex; flex-wrap: wrap; gap: 12px; margin: 20px 0; }
          .card { flex: 1 1 150px; border: 1px solid #ddd8f5; border-radius: 12px; padding: 14px; text-align: center; }
          .card strong { display: block; font-size: 18px; color: #5e17eb; }
          table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 12px; }
          th { background: #5e17eb; color: white; padding: 8px; }
          td { padding: 8px; border-bottom: 1px solid #eee; text-align: center; }
          .foot { margin-top: 24px; text-align: center; font-size: 11px; color: #777; }
        </style>
      </head>
      <body>
        <div class="sheet">
          <div class="top">
            ${logo ? `<img src="${logo}" />` : ''}
            <h1>${escapeHtml(school?.schoolName || 'School')}</h1>
            <p>${escapeHtml(school?.address || '')} ${school?.phone ? '| ' + escapeHtml(school.phone) : ''}</p>
            <p><strong>Monthly Revenue Report - ${escapeHtml(report.selectedMonth)} ${report.selectedYear}</strong></p>
          </div>
          <div class="cards">
            <div class="card"><strong>PKR ${report.expectedRevenue.toLocaleString()}</strong>Expected</div>
            <div class="card"><strong>PKR ${report.generatedRevenue.toLocaleString()}</strong>Collected</div>
            <div class="card"><strong>PKR ${report.remainingRevenue.toLocaleString()}</strong>Remaining</div>
            <div class="card"><strong>PKR ${report.pendingDues.toLocaleString()}</strong>Pending Dues</div>
            <div class="card"><strong>${report.totalStudents}</strong>Students</div>
            <div class="card"><strong>${report.totalTeachers || 0}</strong>Teachers</div>
            <div class="card"><strong>PKR ${Number(report.totalTeacherSalaries || 0).toLocaleString()}</strong>Teacher Salaries</div>
            <div class="card"><strong>PKR ${Number(report.otherIncome || 0).toLocaleString()}</strong>Other Income</div>
            <div class="card"><strong>PKR ${Number(report.employeeExpenses || 0).toLocaleString()}</strong>Employee Salaries</div>
            <div class="card"><strong>PKR ${Number(report.totalExpenses || 0).toLocaleString()}</strong>Total Expenses</div>
            <div class="card"><strong>PKR ${Number(report.netRevenue || 0).toLocaleString()}</strong>Net Revenue</div>
          </div>
          <h3>Recent Monthly History</h3>
          <table>
            <thead><tr><th>Month</th><th>Expected</th><th>Collected</th><th>Pending</th><th>Salaries</th><th>Salary Paid</th><th>Net</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="7">No saved snapshots yet</td></tr>'}</tbody>
          </table>
          <div class="foot">Computer-generated report - School ERP</div>
        </div>
        <script>window.print();</script>
      </body>
      </html>
    `);
  } catch (error) {
    console.error('Print report error:', error);
    return res.status(500).json({ message: 'Failed to generate printable report' });
  }
});

function getMonthName(monthNumber) {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return months[monthNumber - 1];
}

module.exports = router;
