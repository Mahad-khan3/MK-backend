const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { protect, requireSchoolAccess } = require('../middleware/auth');
const FeeHistory = require('../models/FeeHistory');
const Student = require('../models/Student');
const School = require('../models/School');
const SalaryHistory = require('../models/SalaryHistory');
const Teacher = require('../models/Teacher');
const { escapeHtml, fileSafeName } = require('../utils/http');

function getLogoDataUri(logoPath) {
  if (!logoPath) return '';
  if (typeof logoPath === 'string' && logoPath.startsWith('data:image/')) {
    return /^data:image\/[a-zA-Z0-9.+-]+;base64,[a-zA-Z0-9+/=]+$/.test(logoPath) ? logoPath : '';
  }
  try {
    const uploadDir = process.env.VERCEL ? '/tmp' : path.join(__dirname, '..', 'uploads');
    const filename = logoPath.replace('/uploads/', '');
    const filePath = path.join(uploadDir, filename);
    if (!fs.existsSync(filePath)) return '';
    const ext = path.extname(filename).toLowerCase().replace('.', '');
    const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
    const mime = mimeMap[ext] || 'image/png';
    const data = fs.readFileSync(filePath);
    return `data:${mime};base64,${data.toString('base64')}`;
  } catch (e) {
    return '';
  }
}

router.get('/receipt/:studentId', protect, requireSchoolAccess, async (req, res) => {
  try {
    const student = await Student.findById(req.params.studentId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (req.user.role !== 'superadmin' && student.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const school = await School.findById(student.school);
    const feeHistory = await FeeHistory.find({ school: student.school, student: req.params.studentId }).sort({ year: 1, monthIndex: 1 });
    const logoDataUri = getLogoDataUri(school?.logo);
    const totalPaid = feeHistory.reduce((sum, f) => sum + (f.paidAmount || 0), 0);
    const totalDue = feeHistory.reduce((sum, f) => sum + (f.remainingAmount || 0), 0);
    const now = new Date();
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const historyRows = feeHistory.map(f => `
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #eee;">${escapeHtml(f.month)} ${f.year}</td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center;">PKR ${(f.monthlyFee || 0).toLocaleString()}</td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center;">PKR ${(f.paidAmount || 0).toLocaleString()}</td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center;">PKR ${(f.remainingAmount || 0).toLocaleString()}</td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center;">
          <span style="padding: 2px 10px; border-radius: 10px; font-size: 11px; font-weight: bold; ${
            f.paymentStatus === 'Paid' ? 'background: #22c55e20; color: #22c55e;' :
            f.paymentStatus === 'Partially Paid' ? 'background: #f59e0b20; color: #f59e0b;' :
            'background: #ef444420; color: #ef4444;'
          }">${escapeHtml(f.paymentStatus)}</span>
        </td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center; font-size: 11px;">${f.paymentDate ? new Date(f.paymentDate).toLocaleDateString() : '-'}</td>
      </tr>
    `).join('');
    const receiptHTML = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>Student Fee Statement - ${escapeHtml(student.name)}</title>
        <style>
          body { font-family: Arial, sans-serif; margin: 30px; color: #333; }
          .receipt { max-width: 850px; margin: auto; border: 2px solid #5e17eb; border-radius: 16px; padding: 40px; }
          .header { text-align: center; border-bottom: 2px dashed #ddd; padding-bottom: 20px; margin-bottom: 20px; }
          .header h1 { color: #5e17eb; margin: 5px 0; font-size: 26px; }
          .header p { color: #666; margin: 3px 0; font-size: 13px; }
          .student-info { display: flex; justify-content: space-between; margin: 20px 0; padding: 15px; background: #f8f6ff; border-radius: 12px; }
          .student-info div { font-size: 13px; }
          .student-info .label { color: #666; }
          .student-info .value { color: #333; font-weight: bold; }
          table { width: 100%; border-collapse: collapse; margin: 15px 0; font-size: 12px; }
          th { background: #5e17eb; color: white; padding: 10px 8px; text-align: center; font-size: 12px; }
          .summary { display: flex; justify-content: space-between; margin: 15px 0; padding: 15px; background: #f0fdf4; border-radius: 12px; }
          .summary div { text-align: center; }
          .summary .amount { font-size: 20px; font-weight: bold; }
          .summary .label { font-size: 12px; color: #666; }
          .summary .green { color: #22c55e; }
          .summary .red { color: #ef4444; }
          .summary .purple { color: #5e17eb; }
          .footer { text-align: center; margin-top: 25px; font-size: 11px; color: #999; border-top: 1px solid #eee; padding-top: 15px; }
          .status-badge { text-align: center; margin: 15px 0; }
          .status-badge span { padding: 6px 24px; border-radius: 20px; font-weight: bold; font-size: 14px; display: inline-block; }
          .status-badge .paid { background: #22c55e; color: white; }
          .status-badge .unpaid { background: #ef4444; color: white; }
          .status-badge .partial { background: #f59e0b; color: white; }
          .receipt-no { text-align: right; font-size: 12px; color: #666; margin-bottom: 10px; }
          .receipt-no span { background: #5e17eb; color: white; padding: 3px 12px; border-radius: 12px; font-weight: bold; font-size: 11px; }
        </style>
      </head>
      <body>
        <div class="receipt">
          <div class="header">
            ${logoDataUri ? `<img src="${escapeHtml(logoDataUri)}" style="height: 60px; margin-bottom: 10px;" />` : ''}
            <h1>${school ? escapeHtml(school.schoolName) : 'School Name'}</h1>
            <p>${school ? escapeHtml(school.address) : ''} ${school && school.phone ? '| ' + escapeHtml(school.phone) : ''}</p>
          </div>
          <div class="receipt-no">
            <span>Statement Generated: ${days[now.getDay()]}, ${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear()}</span>
          </div>
          <div class="student-info">
            <div>
              <div class="label">Student Name</div>
              <div class="value">${escapeHtml(student.name)}</div>
            </div>
            <div>
              <div class="label">Father Name</div>
              <div class="value">${escapeHtml(student.fatherName)}</div>
            </div>
            <div>
              <div class="label">Class</div>
              <div class="value">${escapeHtml(student.class)} - ${escapeHtml(student.section)}</div>
            </div>
            <div>
              <div class="label">Monthly Fee</div>
              <div class="value">PKR ${(student.monthlyFee || 0).toLocaleString()}</div>
            </div>
          </div>
          <div class="status-badge">
            <span class="${totalDue > 0 ? (totalDue >= student.monthlyFee ? 'unpaid' : 'partial') : 'paid'}">
              ${totalDue > 0 ? (totalDue >= student.monthlyFee ? 'Dues Pending' : 'Partially Paid') : 'Fully Paid Student'}
            </span>
          </div>
          <div class="summary">
            <div>
              <div class="amount purple">PKR ${(student.monthlyFee || 0).toLocaleString()}</div>
              <div class="label">Monthly Fee</div>
            </div>
            <div>
              <div class="amount green">PKR ${totalPaid.toLocaleString()}</div>
              <div class="label">Total Paid</div>
            </div>
            <div>
              <div class="amount red">PKR ${totalDue.toLocaleString()}</div>
              <div class="label">Total Due</div>
            </div>
          </div>
          <h3 style="color: #5e17eb; margin-top: 20px; font-size: 16px;">Fee Payment History</h3>
          <table>
            <thead>
              <tr>
                <th>Month</th>
                <th>Fee</th>
                <th>Paid</th>
                <th>Remaining</th>
                <th>Status</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>
              ${historyRows || '<tr><td colspan="6" style="text-align: center; padding: 20px; color: #999;">No fee history found</td></tr>'}
            </tbody>
          </table>
          <div class="footer">
            <p>This is a computer-generated fee statement.</p>
            <p>SchoolCRM - School Management Portal</p>
          </div>
        </div>
        <script>window.print();</script>
      </body>
      </html>
    `;
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Disposition', `attachment; filename=fee-statement-${fileSafeName(student.name)}.html`);
    res.send(receiptHTML);
  } catch (error) {
    console.error('Receipt generation error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/receipt/month/:feeId', protect, requireSchoolAccess, async (req, res) => {
  try {
    const fee = await FeeHistory.findById(req.params.feeId)
      .populate('student')
      .populate('school');
    if (!fee) return res.status(404).json({ message: 'Fee record not found' });
    if (req.user.role !== 'superadmin' && fee.school._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const student = fee.student;
    const school = fee.school;
    const logoDataUri = getLogoDataUri(school?.logo);
    const now = new Date();
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const receiptHTML = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>Fee Receipt</title>
        <style>
          body { font-family: Arial, sans-serif; margin: 40px; color: #333; }
          .receipt { max-width: 700px; margin: auto; border: 2px solid #5e17eb; border-radius: 16px; padding: 40px; }
          .header { text-align: center; border-bottom: 2px dashed #ddd; padding-bottom: 20px; margin-bottom: 20px; }
          .header h1 { color: #5e17eb; margin: 0; font-size: 28px; }
          .header p { color: #666; margin: 5px 0; }
          .receipt-no { text-align: right; font-size: 14px; color: #666; margin-bottom: 20px; }
          .receipt-no span { background: #5e17eb; color: white; padding: 4px 12px; border-radius: 20px; font-weight: bold; }
          table { width: 100%; border-collapse: collapse; margin: 20px 0; }
          td { padding: 10px; border-bottom: 1px solid #eee; }
          td:last-child { text-align: right; font-weight: bold; }
          .label { color: #666; }
          .total { font-size: 18px; color: #5e17eb; border-top: 2px solid #5e17eb; border-bottom: 2px solid #5e17eb; }
          .status { text-align: center; margin: 20px 0; }
          .status .paid { background: #22c55e; color: white; padding: 8px 24px; border-radius: 20px; font-weight: bold; display: inline-block; }
          .status .unpaid { background: #ef4444; color: white; padding: 8px 24px; border-radius: 20px; font-weight: bold; display: inline-block; }
          .status .partial { background: #f59e0b; color: white; padding: 8px 24px; border-radius: 20px; font-weight: bold; display: inline-block; }
          .footer { text-align: center; margin-top: 30px; font-size: 12px; color: #999; border-top: 1px solid #eee; padding-top: 20px; }
          .date-info { text-align: center; font-size: 12px; color: #999; margin-top: 10px; }
        </style>
      </head>
      <body>
        <div class="receipt">
          <div class="header">
            ${logoDataUri ? `<img src="${escapeHtml(logoDataUri)}" style="height: 60px; margin-bottom: 10px;" />` : ''}
            <h1>${escapeHtml(school.schoolName || 'School Name')}</h1>
            <p>${escapeHtml(school.address)} | ${escapeHtml(school.phone)}</p>
          </div>
          <div class="receipt-no">
            <span>Receipt #${escapeHtml(fee.receiptNumber || 'N/A')}</span>
          </div>
          <table>
            <tr><td class="label">Student Name</td><td>${escapeHtml(student.name)}</td></tr>
            <tr><td class="label">Father Name</td><td>${escapeHtml(student.fatherName)}</td></tr>
            <tr><td class="label">Class / Section</td><td>${escapeHtml(student.class)} - ${escapeHtml(student.section)}</td></tr>
            <tr><td class="label">Month</td><td>${escapeHtml(fee.month)} ${fee.year}</td></tr>
            <tr><td class="label">Monthly Fee</td><td>PKR ${(fee.monthlyFee || 0).toLocaleString()}</td></tr>
            <tr><td class="label">Paid Amount</td><td>PKR ${(fee.paidAmount || 0).toLocaleString()}</td></tr>
            <tr><td class="label">Remaining Amount</td><td>PKR ${(fee.remainingAmount || 0).toLocaleString()}</td></tr>
            <tr class="total"><td>Balance</td><td>PKR ${(fee.remainingAmount || 0).toLocaleString()}</td></tr>
          </table>
          <div class="status">
            <span class="${fee.paymentStatus === 'Paid' ? 'paid' : fee.paymentStatus === 'Partially Paid' ? 'partial' : 'unpaid'}">
              ${escapeHtml(fee.paymentStatus)}
            </span>
          </div>
          <div class="date-info">
            Generated on: ${days[now.getDay()]}, ${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear()} at ${now.toLocaleTimeString()}
          </div>
          <div class="footer">
            <p>This is a computer-generated receipt.</p>
            <p>SchoolCRM - School Management Portal</p>
          </div>
        </div>
        <script>window.print();</script>
      </body>
      </html>
    `;
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Disposition', `attachment; filename=receipt-${fileSafeName(fee.receiptNumber || fee._id)}.html`);
    res.send(receiptHTML);
  } catch (error) {
    console.error('Receipt generation error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Teacher Salary Statement
router.get('/salary/receipt/:teacherId', protect, requireSchoolAccess, async (req, res) => {
  try {
    const teacher = await Teacher.findById(req.params.teacherId);
    if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
    if (req.user.role !== 'superadmin' && teacher.school.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const school = await School.findById(teacher.school);
    const logoDataUri = getLogoDataUri(school?.logo);
    const salaryHistory = await SalaryHistory.find({ school: teacher.school, teacher: req.params.teacherId }).sort({ year: 1, monthIndex: 1 });
    const totalPaid = salaryHistory.reduce((sum, f) => sum + (f.paidAmount || 0), 0);
    const totalDue = salaryHistory.reduce((sum, f) => sum + (f.remainingAmount || 0), 0);
    const now = new Date();
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const historyRows = salaryHistory.map(f => `
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #eee;">${escapeHtml(f.month)} ${f.year}</td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center;">PKR ${(f.monthlySalary || 0).toLocaleString()}</td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center;">PKR ${(f.paidAmount || 0).toLocaleString()}</td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center;">PKR ${(f.remainingAmount || 0).toLocaleString()}</td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center;">
          <span style="padding: 2px 10px; border-radius: 10px; font-size: 11px; font-weight: bold; ${
            f.paymentStatus === 'Paid' ? 'background: #22c55e20; color: #22c55e;' :
            f.paymentStatus === 'Partially Paid' ? 'background: #f59e0b20; color: #f59e0b;' :
            'background: #ef444420; color: #ef4444;'
          }">${escapeHtml(f.paymentStatus)}</span>
        </td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center; font-size: 11px;">${f.paymentDate ? new Date(f.paymentDate).toLocaleDateString() : '-'}</td>
      </tr>
    `).join('');
    const receiptHTML = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>Teacher Salary Statement - ${escapeHtml(teacher.name)}</title>
        <style>
          body { font-family: Arial, sans-serif; margin: 30px; color: #333; }
          .receipt { max-width: 850px; margin: auto; border: 2px solid #5e17eb; border-radius: 16px; padding: 40px; }
          .header { text-align: center; border-bottom: 2px dashed #ddd; padding-bottom: 20px; margin-bottom: 20px; }
          .header h1 { color: #5e17eb; margin: 5px 0; font-size: 26px; }
          .header p { color: #666; margin: 3px 0; font-size: 13px; }
          .teacher-info { display: flex; justify-content: space-between; margin: 20px 0; padding: 15px; background: #f8f6ff; border-radius: 12px; }
          .teacher-info div { font-size: 13px; }
          .teacher-info .label { color: #666; }
          .teacher-info .value { color: #333; font-weight: bold; }
          table { width: 100%; border-collapse: collapse; margin: 15px 0; font-size: 12px; }
          th { background: #5e17eb; color: white; padding: 10px 8px; text-align: center; font-size: 12px; }
          .summary { display: flex; justify-content: space-between; margin: 15px 0; padding: 15px; background: #f0fdf4; border-radius: 12px; }
          .summary div { text-align: center; }
          .summary .amount { font-size: 20px; font-weight: bold; }
          .summary .label { font-size: 12px; color: #666; }
          .summary .green { color: #22c55e; }
          .summary .red { color: #ef4444; }
          .summary .purple { color: #5e17eb; }
          .footer { text-align: center; margin-top: 25px; font-size: 11px; color: #999; border-top: 1px solid #eee; padding-top: 15px; }
          .status-badge { text-align: center; margin: 15px 0; }
          .status-badge span { padding: 6px 24px; border-radius: 20px; font-weight: bold; font-size: 14px; display: inline-block; }
          .status-badge .paid { background: #22c55e; color: white; }
          .status-badge .unpaid { background: #ef4444; color: white; }
          .status-badge .partial { background: #f59e0b; color: white; }
          .receipt-no { text-align: right; font-size: 12px; color: #666; margin-bottom: 10px; }
          .receipt-no span { background: #5e17eb; color: white; padding: 3px 12px; border-radius: 12px; font-weight: bold; font-size: 11px; }
        </style>
      </head>
      <body>
        <div class="receipt">
          <div class="header">
            ${logoDataUri ? `<img src="${escapeHtml(logoDataUri)}" style="height: 60px; margin-bottom: 10px;" />` : ''}
            <h1>${school ? escapeHtml(school.schoolName) : 'School Name'}</h1>
            <p>${school ? escapeHtml(school.address) : ''} ${school && school.phone ? '| ' + escapeHtml(school.phone) : ''}</p>
          </div>
          <div class="receipt-no">
            <span>Statement Generated: ${days[now.getDay()]}, ${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear()}</span>
          </div>
          <div class="teacher-info">
            <div>
              <div class="label">Teacher Name</div>
              <div class="value">${escapeHtml(teacher.name)}</div>
            </div>
            <div>
              <div class="label">Phone Number</div>
              <div class="value">${escapeHtml(teacher.phone)}</div>
            </div>
            <div>
              <div class="label">Subjects</div>
              <div class="value">${escapeHtml((teacher.subjects || []).join(', '))}</div>
            </div>
            <div>
              <div class="label">Monthly Salary</div>
              <div class="value">PKR ${(teacher.salary || 0).toLocaleString()}</div>
            </div>
          </div>
          <div class="status-badge">
            <span class="${totalDue > 0 ? (totalDue >= teacher.salary ? 'unpaid' : 'partial') : 'paid'}">
              ${totalDue > 0 ? (totalDue >= teacher.salary ? 'Dues Pending' : 'Partially Paid') : 'Fully Paid Teacher'}
            </span>
          </div>
          <div class="summary">
            <div>
              <div class="amount purple">PKR ${(teacher.salary || 0).toLocaleString()}</div>
              <div class="label">Monthly Salary</div>
            </div>
            <div>
              <div class="amount green">PKR ${totalPaid.toLocaleString()}</div>
              <div class="label">Total Paid</div>
            </div>
            <div>
              <div class="amount red">PKR ${totalDue.toLocaleString()}</div>
              <div class="label">Total Due</div>
            </div>
          </div>
          <h3 style="color: #5e17eb; margin-top: 20px; font-size: 16px;">Salary Payment History</h3>
          <table>
            <thead>
              <tr>
                <th>Month</th>
                <th>Salary</th>
                <th>Paid</th>
                <th>Remaining</th>
                <th>Status</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>
              ${historyRows || '<tr><td colspan="6" style="text-align: center; padding: 20px; color: #999;">No salary history found</td></tr>'}
            </tbody>
          </table>
          <div class="footer">
            <p>This is a computer-generated salary statement.</p>
            <p>SchoolCRM - School Management Portal</p>
          </div>
        </div>
        <script>window.print();</script>
      </body>
      </html>
    `;
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Disposition', `attachment; filename=salary-statement-${fileSafeName(teacher.name)}.html`);
    res.send(receiptHTML);
  } catch (error) {
    console.error('Receipt generation error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Single Month Salary Receipt
router.get('/salary/receipt/month/:salaryId', protect, requireSchoolAccess, async (req, res) => {
  try {
    const salary = await SalaryHistory.findById(req.params.salaryId)
      .populate('teacher')
      .populate('school');
    if (!salary) return res.status(404).json({ message: 'Salary record not found' });
    if (req.user.role !== 'superadmin' && salary.school._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    const teacher = salary.teacher;
    const school = salary.school;
    const logoDataUri = getLogoDataUri(school?.logo);
    const now = new Date();
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const receiptHTML = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>Salary Receipt</title>
        <style>
          body { font-family: Arial, sans-serif; margin: 40px; color: #333; }
          .receipt { max-width: 700px; margin: auto; border: 2px solid #5e17eb; border-radius: 16px; padding: 40px; }
          .header { text-align: center; border-bottom: 2px dashed #ddd; padding-bottom: 20px; margin-bottom: 20px; }
          .header h1 { color: #5e17eb; margin: 0; font-size: 28px; }
          .header p { color: #666; margin: 5px 0; }
          .receipt-no { text-align: right; font-size: 14px; color: #666; margin-bottom: 20px; }
          .receipt-no span { background: #5e17eb; color: white; padding: 4px 12px; border-radius: 20px; font-weight: bold; }
          table { width: 100%; border-collapse: collapse; margin: 20px 0; }
          td { padding: 10px; border-bottom: 1px solid #eee; }
          td:last-child { text-align: right; font-weight: bold; }
          .label { color: #666; }
          .total { font-size: 18px; color: #5e17eb; border-top: 2px solid #5e17eb; border-bottom: 2px solid #5e17eb; }
          .status { text-align: center; margin: 20px 0; }
          .status .paid { background: #22c55e; color: white; padding: 8px 24px; border-radius: 20px; font-weight: bold; display: inline-block; }
          .status .unpaid { background: #ef4444; color: white; padding: 8px 24px; border-radius: 20px; font-weight: bold; display: inline-block; }
          .status .partial { background: #f59e0b; color: white; padding: 8px 24px; border-radius: 20px; font-weight: bold; display: inline-block; }
          .footer { text-align: center; margin-top: 30px; font-size: 12px; color: #999; border-top: 1px solid #eee; padding-top: 20px; }
          .date-info { text-align: center; font-size: 12px; color: #999; margin-top: 10px; }
        </style>
      </head>
      <body>
        <div class="receipt">
          <div class="header">
            ${logoDataUri ? `<img src="${escapeHtml(logoDataUri)}" style="height: 60px; margin-bottom: 10px;" />` : ''}
            <h1>${escapeHtml(school.schoolName || 'School Name')}</h1>
            <p>${escapeHtml(school.address)} | ${escapeHtml(school.phone)}</p>
          </div>
          <div class="receipt-no">
            <span>Receipt #${escapeHtml(salary.receiptNumber || 'N/A')}</span>
          </div>
          <table>
            <tr><td class="label">Teacher Name</td><td>${escapeHtml(teacher.name)}</td></tr>
            <tr><td class="label">Phone Number</td><td>${escapeHtml(teacher.phone)}</td></tr>
            <tr><td class="label">Subjects</td><td>${escapeHtml((teacher.subjects || []).join(', '))}</td></tr>
            <tr><td class="label">Month</td><td>${escapeHtml(salary.month)} ${salary.year}</td></tr>
            <tr><td class="label">Monthly Salary</td><td>PKR ${(salary.monthlySalary || 0).toLocaleString()}</td></tr>
            <tr><td class="label">Paid Amount</td><td>PKR ${(salary.paidAmount || 0).toLocaleString()}</td></tr>
            <tr><td class="label">Remaining Amount</td><td>PKR ${(salary.remainingAmount || 0).toLocaleString()}</td></tr>
            <tr class="total"><td>Balance</td><td>PKR ${(salary.remainingAmount || 0).toLocaleString()}</td></tr>
          </table>
          <div class="status">
            <span class="${salary.paymentStatus === 'Paid' ? 'paid' : salary.paymentStatus === 'Partially Paid' ? 'partial' : 'unpaid'}">
              ${escapeHtml(salary.paymentStatus)}
            </span>
          </div>
          <div class="date-info">
            Generated on: ${days[now.getDay()]}, ${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear()} at ${now.toLocaleTimeString()}
          </div>
          <div class="footer">
            <p>This is a computer-generated receipt.</p>
            <p>SchoolCRM - School Management Portal</p>
          </div>
        </div>
        <script>window.print();</script>
      </body>
      </html>
    `;
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Disposition', `attachment; filename=salary-receipt-${fileSafeName(salary.receiptNumber || salary._id)}.html`);
    res.send(receiptHTML);
  } catch (error) {
    console.error('Receipt generation error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
