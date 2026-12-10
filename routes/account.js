const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const { protect, requireRole, invalidateSchoolCache } = require('../middleware/auth');
const School = require('../models/School');
const User = require('../models/User');
const Student = require('../models/Student');
const Employee = require('../models/Employee');
const FeeHistory = require('../models/FeeHistory');
const MarksEntry = require('../models/MarksEntry');
const AcademicTest = require('../models/AcademicTest');
const OnlineTest = require('../models/OnlineTest');
const OnlineAttempt = require('../models/OnlineAttempt');
const ClassConfig = require('../models/ClassConfig');
const StudentDiary = require('../models/StudentDiary');
const Notice = require('../models/Notice');
const { escapeHtml, fileSafeName } = require('../utils/http');
const { serializeFeeHistory } = require('../services/invoiceService');

const ROLE_LABELS = {
  employee: 'Employee',
  parent: 'Parent',
  principal: 'Principal',
  accountant: 'Accountant',
  receptionist: 'Receptionist',
};

const accountPayload = (account, accountType) => ({
  id: account._id,
  name: accountType === 'school' ? account.adminName || account.schoolName : account.name,
  username: account.username || '',
  email: account.email || '',
  phone: account.phone || '',
  role: accountType === 'school' ? 'school_admin' : account.role,
  roleLabel: accountType === 'school' ? 'School Admin' : ROLE_LABELS[account.role] || account.role,
  status: account.status,
  mustChangePassword: Boolean(account.mustChangePassword),
  passwordChangedAt: account.passwordChangedAt,
  lastLoginDate: account.lastLoginDate,
  lastLoginTime: account.lastLoginTime,
});

const getLinkedStudent = async (account, schoolId) => {
  if (!account || account.linkedModel !== 'Student' || !account.linkedId) return null;
  return Student.findOne({ _id: account.linkedId, school: schoolId, isDeleted: false })
    .select('name fatherName studentPhone parentPhone address studentId rollNumber admissionNumber class section gender photo monthlyFee feeConcession feeNotes academicInfo status admissionDate dateOfBirth previousSchool');
};

const getOwnStudent = async (req) => {
  if (req.accountType !== 'user' || req.role !== 'parent') return null;
  return getLinkedStudent(req.account, req.schoolId);
};

const round = (value) => Math.round((Number(value) || 0) * 10) / 10;

const noticeFilter = (schoolId, role, student) => {
  const audiences = ['All'];
  if (role === 'parent') audiences.push('Students', 'Student', 'Parents', 'Parent', 'Students & Parents');
  if (['employee', 'principal', 'accountant', 'receptionist'].includes(role)) audiences.push('Staff', 'Employees');
  if (student?.class) audiences.push(student.class);
  return { school: schoolId, isDeleted: false, isActive: true, audience: { $in: audiences } };
};

const buildStudentData = async (schoolId, student) => {
  const [tests, fees, attempts, diary, syllabusConfig] = await Promise.all([
    AcademicTest.find({
      school: schoolId,
      isDeleted: false,
      isPublished: true,
      class: student.class,
      ...(student.section ? { $or: [{ section: '' }, { section: student.section }] } : {}),
    }).sort({ testDate: -1 }).limit(24).select('name subject testDate totalMarks class section'),
    FeeHistory.find({ school: schoolId, student: student._id }).sort({ year: -1, monthIndex: -1 }).select('month monthIndex year dueDate monthlyFee discountAmount payableAmount paidAmount remainingAmount paymentStatus paymentDate paymentMethod receiptNumber voucherNumber'),
    OnlineAttempt.find({ school: schoolId, student: student._id }).sort({ submittedAt: -1 }).limit(24).select('attemptNumber percentage grade status obtainedMarks totalMarks submittedAt test').populate('test', 'title subject totalMarks'),
    StudentDiary.find({ school: schoolId, student: student._id }).sort({ date: -1, createdAt: -1 }).limit(20),
    ClassConfig.findOne({ school: schoolId, name: student.class, isActive: true }).select('name displayName syllabus'),
  ]);

  const feeRows = fees.map((fee) => serializeFeeHistory(fee));

  const testIds = tests.map((test) => test._id);
  const marks = testIds.length
    ? await MarksEntry.find({ school: schoolId, student: student._id, test: { $in: testIds } })
      .sort({ year: -1, monthIndex: -1 })
      .select('subject month monthIndex year marksObtained isAbsent percentage grade status rank remarks test')
      .populate('test', 'name subject testDate totalMarks')
    : [];

  const onlineTests = await OnlineTest.find({
    school: schoolId,
    isDeleted: false,
    isPublished: true,
    $or: [
      { enrolledStudents: student._id },
      { className: student.class, $or: [{ section: '' }, { section: student.section || '' }] },
    ],
  }).sort({ startsAt: -1, createdAt: -1 }).limit(24).select('title subject description durationMinutes totalMarks startsAt endsAt allowRetake className section');

  const attendanceModel = mongoose.models.StudentAttendance || mongoose.models.Attendance;
  let attendance = { available: false, records: [] };
  if (attendanceModel) {
    attendance = {
      available: true,
      records: await attendanceModel.find({ school: schoolId, student: student._id }).sort({ date: -1 }).limit(30).select('date status subject remarks className section'),
    };
  }

  const paidFees = feeRows.filter((fee) => fee.paymentStatus === 'Paid');
  const pendingFees = feeRows.filter((fee) => (Number(fee.remainingAmount) || 0) > 0);
  const totalPaid = feeRows.reduce((sum, fee) => sum + (Number(fee.paidAmount) || 0), 0);
  const totalDue = feeRows.reduce((sum, fee) => sum + (Number(fee.remainingAmount) || 0), 0);
  const averageMarks = marks.length ? round(marks.reduce((sum, mark) => sum + (Number(mark.percentage) || 0), 0) / marks.length) : 0;

  return {
    student,
    fees: feeRows,
    paidFees,
    pendingFees,
    receipts: feeRows.filter((fee) => fee.receiptNumber).map((fee) => ({
      _id: fee._id,
      receiptNumber: fee.receiptNumber,
      month: fee.month,
      year: fee.year,
      paidAmount: fee.paidAmount,
      paymentDate: fee.paymentDate,
    })),
    marks,
    tests,
    onlineTests,
    attempts,
    syllabus: syllabusConfig ? syllabusConfig.syllabus : [],
    diary,
    attendance,
    summary: {
      totalPaid,
      totalDue,
      paidCount: paidFees.length,
      pendingCount: pendingFees.length,
      previousDues: student.feeNotes || '',
      concession: Number(student.feeConcession) || 0,
      averageMarks,
      marksCount: marks.length,
      testsCount: onlineTests.length,
    },
  };
};

const sendPortalHtml = (res, filename, title, body) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `inline; filename="${fileSafeName(filename)}.html"`);
  res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${escapeHtml(title)}</title><style>body{font-family:Arial,sans-serif;margin:32px;color:#222}h1{color:#5e17eb;font-size:24px}h2{color:#5e17eb;font-size:16px;margin-top:28px}.card{border:2px solid #5e17eb;border-radius:14px;padding:24px;max-width:900px;margin:auto}.meta{color:#666;font-size:12px}table{width:100%;border-collapse:collapse;margin-top:14px;font-size:12px}th{background:#5e17eb;color:#fff;padding:8px;text-align:left}td{padding:8px;border-bottom:1px solid #eee}.right{text-align:right}.footer{margin-top:24px;text-align:center;color:#888;font-size:11px}@media print{.footer{display:none}}</style></head><body><div class="card">${body}</div><script>window.addEventListener('load', () => window.print(), { once: true });</script></body></html>`);
};

router.get('/me', protect, async (req, res) => {
  try {
    const school = await School.findById(req.schoolId)
      .select('schoolName adminName username email phone address logo profilePicture role status signUpDate signUpTime lastLoginDate lastLoginTime');

    res.json({
      account: accountPayload(req.account, req.accountType),
      accountType: req.accountType,
      school,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/dashboard', protect, async (req, res) => {
  try {
    const schoolId = req.schoolId;
    const role = req.role;
    const student = await getOwnStudent(req);
    const school = req.accountType === 'school'
      ? req.account
      : await School.findById(schoolId).select('schoolName adminName email phone address logo status');
    const notices = await Notice.find(noticeFilter(schoolId, role, student))
      .sort({ pinned: -1, publishedAt: -1, createdAt: -1 })
      .limit(20)
      .select('title category audience pinned publishedAt description expiryDate');

    const payload = {
      account: accountPayload(req.account, req.accountType),
      accountType: req.accountType,
      school,
      notices,
      student: null,
      studentData: null,
      fees: [],
      marks: [],
      attempts: [],
      employee: null,
    };

    if (student) {
      payload.studentData = await buildStudentData(schoolId, student);
      payload.student = payload.studentData.student;
      payload.fees = payload.studentData.fees;
      payload.marks = payload.studentData.marks;
      payload.attempts = payload.studentData.attempts;
      payload.summary = payload.studentData.summary;
    }

    if (req.accountType === 'user' && role === 'employee') {
      payload.employee = await Employee.findOne({ _id: req.account.linkedId, school: schoolId, isDeleted: false })
        .select('name employeeId designation department salary joiningDate status');
    }

    res.json(payload);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/profile', protect, requireRole('parent'), async (req, res) => {
  try {
    const allowed = ['studentPhone', 'address', 'photo', 'phone', 'email'];
    const body = req.body || {};
    const unexpected = Object.keys(body).filter((key) => !allowed.includes(key));
    if (unexpected.length) {
      return res.status(403).json({ message: 'Only authorized personal profile fields can be updated' });
    }

    const student = await getOwnStudent(req);
    if (!student) return res.status(404).json({ message: 'Linked student record not found' });

    const studentUpdates = {};
    ['studentPhone', 'address', 'photo'].forEach((field) => {
      if (Object.prototype.hasOwnProperty.call(body, field)) {
        const value = String(body[field] ?? '').trim();
        const limit = field === 'address' ? 500 : field === 'studentPhone' ? 30 : 5 * 1024 * 1024;
        if (value.length > limit) {
          throw new Error(`${field} is too long`);
        }
        if (field === 'photo' && value && !/^data:image\/[a-zA-Z0-9.+-]+;base64,[a-zA-Z0-9+/=]+$/.test(value)) {
          throw new Error('Invalid profile photo format');
        }
        studentUpdates[field] = value;
      }
    });

    const userUpdates = {};
    if (Object.prototype.hasOwnProperty.call(body, 'phone')) {
      const phone = String(body.phone ?? '').trim();
      if (phone.length > 30) return res.status(400).json({ message: 'Phone number is too long' });
      userUpdates.phone = phone;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'email')) {
      const email = String(body.email ?? '').toLowerCase().trim();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ message: 'Enter a valid email address' });
      }
      userUpdates.email = email;
    }

    if (Object.keys(studentUpdates).length) {
      Object.assign(student, studentUpdates);
      await student.save();
    }
    if (Object.keys(userUpdates).length) {
      const account = await User.findById(req.account._id);
      if (!account) return res.status(404).json({ message: 'Account not found' });
      Object.assign(account, userUpdates);
      await account.save();
    }

    res.json({
      message: 'Profile updated',
      account: accountPayload(req.accountType === 'school' ? req.account : await User.findById(req.account._id), req.accountType),
      student,
    });
  } catch (error) {
    console.error('Profile update error:', error);
    res.status(400).json({ message: error.message || 'Unable to update profile' });
  }
});

router.get('/receipt/:feeId', protect, requireRole('parent'), async (req, res) => {
  try {
    const student = await getOwnStudent(req);
    if (!student) return res.status(404).json({ message: 'Linked student record not found' });
    const fee = await FeeHistory.findOne({ _id: req.params.feeId, school: req.schoolId, student: student._id }).populate('school', 'schoolName address phone logo');
    if (!fee) return res.status(404).json({ message: 'Fee receipt not found' });

    const body = `
      <h1 style="text-align:center;margin-bottom:4px">${escapeHtml(fee.school?.schoolName || 'Fee Receipt')}</h1>
      <p class="meta" style="text-align:center">${escapeHtml(fee.school?.address || '')} ${fee.school?.phone ? '| ' + escapeHtml(fee.school.phone) : ''}</p>
      <h2 style="text-align:center">Fee Receipt #${escapeHtml(fee.receiptNumber || 'N/A')}</h2>
      <table>
        <tr><td>Student</td><td class="right">${escapeHtml(student.name)}</td></tr>
        <tr><td>Student ID</td><td class="right">${escapeHtml(student.studentId || '—')}</td></tr>
        <tr><td>Class / Section</td><td class="right">${escapeHtml(student.class)} / ${escapeHtml(student.section)}</td></tr>
        <tr><td>Month</td><td class="right">${escapeHtml(fee.month)} ${fee.year}</td></tr>
        <tr><td>Monthly Fee</td><td class="right">PKR ${(Number(fee.monthlyFee) || 0).toLocaleString()}</td></tr>
        <tr><td>Paid Amount</td><td class="right">PKR ${(Number(fee.paidAmount) || 0).toLocaleString()}</td></tr>
        <tr><td>Remaining</td><td class="right">PKR ${(Number(fee.remainingAmount) || 0).toLocaleString()}</td></tr>
        <tr><td>Payment Date</td><td class="right">${fee.paymentDate ? new Date(fee.paymentDate).toLocaleDateString() : '—'}</td></tr>
      </table>`;
    sendPortalHtml(res, `fee-receipt-${fee.receiptNumber || fee._id}`, 'Fee Receipt', body);
  } catch (error) {
    console.error('Receipt generation error:', error);
    res.status(500).json({ message: 'Unable to generate receipt' });
  }
});

router.get('/marksheet', protect, requireRole('parent'), async (req, res) => {
  try {
    const student = await getOwnStudent(req);
    if (!student) return res.status(404).json({ message: 'Linked student record not found' });
    const school = await School.findById(req.schoolId).select('schoolName address phone');
    const tests = await AcademicTest.find({ school: req.schoolId, isDeleted: false, isPublished: true, class: student.class }).select('name subject testDate totalMarks');
    const marks = tests.length
      ? await MarksEntry.find({ school: req.schoolId, student: student._id, test: { $in: tests.map((test) => test._id) } }).populate('test', 'name subject testDate totalMarks').sort({ createdAt: 1 })
      : [];
    const rows = marks.map((mark) => {
      const obtained = Number(mark.marksObtained) || 0;
      const total = Number(mark.test?.totalMarks) || 0;
      return `<tr><td>${escapeHtml(mark.test?.name || 'Test')}</td><td>${escapeHtml(mark.subject)}</td><td>${mark.test?.testDate ? new Date(mark.test.testDate).toLocaleDateString() : '—'}</td><td class="right">${obtained}/${total}</td><td class="right">${Number(mark.percentage) || 0}%</td><td class="right">${escapeHtml(mark.grade || '—')}</td><td class="right">${escapeHtml(mark.status)}</td></tr>`;
    }).join('');

    const body = `
      <h1 style="text-align:center">${escapeHtml(school?.schoolName || 'Student Marksheet')}</h1>
      <p class="meta" style="text-align:center">${escapeHtml(school?.address || '')} ${school?.phone ? '| ' + escapeHtml(school.phone) : ''}</p>
      <h2>Student Marksheet</h2>
      <table>
        <tr><td>Student</td><td class="right">${escapeHtml(student.name)}</td></tr>
        <tr><td>Student ID</td><td class="right">${escapeHtml(student.studentId || '—')}</td></tr>
        <tr><td>Roll Number</td><td class="right">${escapeHtml(student.rollNumber || '—')}</td></tr>
        <tr><td>Class / Section</td><td class="right">${escapeHtml(student.class)} / ${escapeHtml(student.section)}</td></tr>
      </table>
      <table><thead><tr><th>Test</th><th>Subject</th><th>Date</th><th class="right">Marks</th><th class="right">%</th><th class="right">Grade</th><th class="right">Status</th></tr></thead><tbody>${rows || '<tr><td colspan="7" style="text-align:center">No results available</td></tr>'}</tbody></table>`;
    sendPortalHtml(res, `marksheet-${student.studentId || student._id}`, 'Student Marksheet', body);
  } catch (error) {
    console.error('Marksheet generation error:', error);
    res.status(500).json({ message: 'Unable to generate marksheet' });
  }
});

router.post('/change-password', protect, async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: 'Current password and new password are required' });
    }
    if (String(newPassword).length < 8) {
      return res.status(400).json({ message: 'New password must be at least 8 characters' });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }

    const account = req.accountType === 'school'
      ? await School.findById(req.account._id)
      : await User.findById(req.account._id);
    if (!account) {
      return res.status(404).json({ message: 'Account not found' });
    }
    if (!(await account.matchPassword(currentPassword))) {
      return res.status(400).json({ message: 'Current password is incorrect' });
    }

    account.password = newPassword;
    account.passwordChangedAt = new Date();
    account.mustChangePassword = false;
    account.tokenVersion = Number(account.tokenVersion || 0) + 1;
    await account.save();
    if (req.accountType === 'school') invalidateSchoolCache(account._id);

    res.json({ message: 'Password changed successfully' });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ message: 'Failed to change password' });
  }
});

module.exports = router;
