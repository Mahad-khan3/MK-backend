const Student = require('../models/Student');
const Teacher = require('../models/Teacher');
const Employee = require('../models/Employee');
const FeeHistory = require('../models/FeeHistory');
const SalaryHistory = require('../models/SalaryHistory');
const DashboardHistory = require('../models/DashboardHistory');
const Notice = require('../models/Notice');
const BirthdayNotification = require('../models/BirthdayNotification');
const CategoryNotification = require('../models/CategoryNotification');
const Inquiry = require('../models/Inquiry');
const AcademicTest = require('../models/AcademicTest');
const MarksEntry = require('../models/MarksEntry');
const OnlineTest = require('../models/OnlineTest');
const OnlineAttempt = require('../models/OnlineAttempt');
const Appraisal = require('../models/Appraisal');
const { MONTHS } = require('./http');
const { calculateFinanceSummary, calculateYearlyFinance } = require('./finance');

const num = (value) => Number(value) || 0;
const round = (value) => Math.round(num(value) * 100) / 100;

async function buildRoleDashboard({ schoolId, monthInput, yearInput }) {
  const now = new Date();
  const selectedMonth = Number(monthInput) || now.getMonth() + 1;
  const selectedYear = Number(yearInput) || now.getFullYear();
  const monthName = MONTHS[selectedMonth - 1] || MONTHS[now.getMonth()];
  const monthStart = new Date(Date.UTC(selectedYear, selectedMonth - 1, 1));
  const monthEnd = new Date(Date.UTC(selectedYear, selectedMonth, 1));

  const [
    studentAgg,
    expectedAgg,
    teacherRecords,
    employeeRecords,
    feeRows,
    salaryRows,
    pendingFeesAgg,
    finance,
    yearly,
    history,
    recentAdmissions,
    recentPayments,
    recentNotices,
    noticeCount,
    recentInquiries,
    newInquiryCount,
    academicTests,
    academicTestCount,
    publishedTestCount,
    upcomingTests,
    upcomingTestCount,
    marksSummary,
    marksByMonth,
    onlineTests,
    onlineTestCount,
    publishedOnlineTestCount,
    attemptSummary,
    recentAttempts,
    draftAppraisals,
    birthdayTotal,
    birthdayUnread,
    feeReminderActive,
    feeReminderUnread,
    salaryReminderActive,
    salaryReminderUnread,
    recentBirthdays,
    recentReminders,
  ] = await Promise.all([
    Student.aggregate([
      { $match: { school: schoolId, isDeleted: false } },
      { $group: {
        _id: null,
        total: { $sum: 1 },
        boys: { $sum: { $cond: [{ $eq: ['$gender', 'Male'] }, 1, 0] } },
        girls: { $sum: { $cond: [{ $eq: ['$gender', 'Female'] }, 1, 0] } },
        active: { $sum: { $cond: [{ $eq: ['$status', 'Active'] }, 1, 0] } },
        dropped: { $sum: { $cond: [{ $eq: ['$status', 'Dropped'] }, 1, 0] } },
        newAdmissions: { $sum: { $cond: [
          { $and: [
            { $gte: ['$admissionDate', monthStart] },
            { $lt: ['$admissionDate', monthEnd] },
          ] },
          1,
          0,
        ] } },
      } },
    ]),
    Student.aggregate([
      { $match: { school: schoolId, isDeleted: false, status: 'Active' } },
      { $group: { _id: null, total: { $sum: '$monthlyFee' } } },
    ]),
    Teacher.find({ school: schoolId, isDeleted: false }).select('name teacherId subjects assignedSubjects assignedClasses salary salaryStatus joiningDate'),
    Employee.find({ school: schoolId, isDeleted: false }).select('name employeeId designation department salary joiningDate status'),
    FeeHistory.find({ school: schoolId, month: monthName, year: selectedYear }).select('paidAmount remainingAmount paymentStatus'),
    SalaryHistory.find({ school: schoolId, month: monthName, year: selectedYear }).select('monthlySalary paidAmount remainingAmount paymentStatus'),
    FeeHistory.aggregate([
      { $match: { school: schoolId, remainingAmount: { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: '$remainingAmount' }, count: { $sum: 1 } } },
    ]),
    calculateFinanceSummary({ schoolId, month: monthName, year: selectedYear }),
    calculateYearlyFinance(schoolId, selectedYear),
    DashboardHistory.find({ school: schoolId }).sort({ year: 1, month: 1 }).limit(12),
    Student.find({ school: schoolId, isDeleted: false }).sort({ admissionDate: -1, createdAt: -1 }).limit(6).select('name studentId className class section admissionDate monthlyFee'),
    FeeHistory.find({ school: schoolId, paidAmount: { $gt: 0 } }).sort({ paymentDate: -1, createdAt: -1 }).limit(6).populate('student', 'name studentId class section'),
    Notice.find({ school: schoolId, isDeleted: false, isActive: true }).sort({ publishedAt: -1, createdAt: -1 }).limit(6).select('title category audience pinned publishedAt'),
    Notice.countDocuments({ school: schoolId, isDeleted: false, isActive: true }),
    Inquiry.find({ school: schoolId, isDeleted: false }).sort({ createdAt: -1 }).limit(6).select('studentName parentName phone classInterested status source createdAt'),
    Inquiry.countDocuments({ school: schoolId, isDeleted: false, status: 'New' }),
    AcademicTest.find({ school: schoolId, isDeleted: false }).sort({ testDate: -1 }).limit(6).select('name subject className section testDate totalMarks isPublished'),
    AcademicTest.countDocuments({ school: schoolId, isDeleted: false }),
    AcademicTest.countDocuments({ school: schoolId, isDeleted: false, isPublished: true }),
    AcademicTest.find({ school: schoolId, isDeleted: false, isPublished: true, testDate: { $gte: now } }).sort({ testDate: 1 }).limit(6).select('name subject className section testDate totalMarks'),
    AcademicTest.countDocuments({ school: schoolId, isDeleted: false, isPublished: true, testDate: { $gte: now } }),
    MarksEntry.aggregate([
      { $match: { school: schoolId, year: selectedYear } },
      { $group: {
        _id: null,
        entries: { $sum: 1 },
        avgPercentage: { $avg: '$percentage' },
        passed: { $sum: { $cond: [{ $eq: ['$status', 'Pass'] }, 1, 0] } },
        failed: { $sum: { $cond: [{ $eq: ['$status', 'Fail'] }, 1, 0] } },
        absent: { $sum: { $cond: [{ $eq: ['$status', 'Absent'] }, 1, 0] } },
      } },
    ]),
    MarksEntry.aggregate([
      { $match: { school: schoolId, year: selectedYear } },
      { $group: { _id: '$monthIndex', avgPercentage: { $avg: '$percentage' }, entries: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    OnlineTest.find({ school: schoolId, isDeleted: false }).sort({ createdAt: -1 }).limit(6).select('title subject className section totalMarks isPublished startsAt endsAt'),
    OnlineTest.countDocuments({ school: schoolId, isDeleted: false }),
    OnlineTest.countDocuments({ school: schoolId, isDeleted: false, isPublished: true }),
    OnlineAttempt.aggregate([
      { $match: { school: schoolId, year: selectedYear } },
      { $group: {
        _id: null,
        attempts: { $sum: 1 },
        avgPercentage: { $avg: '$percentage' },
        passed: { $sum: { $cond: [{ $eq: ['$status', 'Pass'] }, 1, 0] } },
        failed: { $sum: { $cond: [{ $eq: ['$status', 'Fail'] }, 1, 0] } },
      } },
    ]),
    OnlineAttempt.find({ school: schoolId }).sort({ submittedAt: -1, createdAt: -1 }).limit(6).populate('student', 'name studentId class section').populate('test', 'title subject'),
    Appraisal.countDocuments({ school: schoolId, isDeleted: false, status: 'Draft' }),
    BirthdayNotification.countDocuments({ school: schoolId }),
    BirthdayNotification.countDocuments({ school: schoolId, isRead: false }),
    CategoryNotification.countDocuments({ school: schoolId, category: 'Student Fee Reminder', status: 'Active' }),
    CategoryNotification.countDocuments({ school: schoolId, category: 'Student Fee Reminder', status: 'Active', isRead: false }),
    CategoryNotification.countDocuments({ school: schoolId, category: 'Teacher Salary Reminder', status: 'Active' }),
    CategoryNotification.countDocuments({ school: schoolId, category: 'Teacher Salary Reminder', status: 'Active', isRead: false }),
    BirthdayNotification.find({ school: schoolId }).sort({ createdAt: -1 }).limit(8),
    CategoryNotification.find({ school: schoolId, status: 'Active' }).sort({ reminderDate: -1 }).limit(8),
  ]);

  const sc = studentAgg[0] || { total: 0, boys: 0, girls: 0, active: 0, dropped: 0, newAdmissions: 0 };
  const marks = marksSummary[0] || { entries: 0, avgPercentage: 0, passed: 0, failed: 0, absent: 0 };
  const attempts = attemptSummary[0] || { attempts: 0, avgPercentage: 0, passed: 0, failed: 0 };
  const pendingFees = num(pendingFeesAgg[0]?.total);
  const pendingFeeCount = num(pendingFeesAgg[0]?.count);
  const salaryPaid = salaryRows.reduce((sum, row) => sum + num(row.paidAmount), 0);
  const salaryPending = salaryRows.reduce((sum, row) => sum + num(row.remainingAmount), 0);
  const pendingSalaryCount = salaryRows.filter((row) => num(row.remainingAmount) > 0).length;
  const newInquiryTotal = num(newInquiryCount);
  const upcomingTestTotal = num(upcomingTestCount);

  const pendingTasks = [
    { id: 'pending-fees', title: 'Follow up pending fees', detail: `${pendingFeeCount} records outstanding`, count: pendingFeeCount, tone: 'danger', route: '/fee-management' },
    { id: 'pending-salaries', title: 'Review pending salaries', detail: `${pendingSalaryCount} records outstanding`, count: pendingSalaryCount, tone: 'warning', route: '/finance' },
    { id: 'upcoming-tests', title: 'Prepare upcoming tests', detail: `${upcomingTestTotal} scheduled assessments`, count: upcomingTestTotal, tone: 'brand', route: '/academics' },
    { id: 'new-inquiries', title: 'Contact new inquiries', detail: `${newInquiryTotal} new admission leads`, count: newInquiryTotal, tone: 'success', route: '/students' },
    { id: 'draft-appraisals', title: 'Finalize draft appraisals', detail: `${num(draftAppraisals)} pending reviews`, count: num(draftAppraisals), tone: 'brand', route: '/appraisals' },
  ].filter((task) => task.count > 0);

  const assignedClasses = Array.from(new Set(teacherRecords.flatMap((teacher) => [
    ...(Array.isArray(teacher.assignedClasses) ? teacher.assignedClasses : []),
    ...(Array.isArray(teacher.assignedSubjects) ? teacher.assignedSubjects : []),
  ].map((value) => String(value).trim()).filter(Boolean))));
  const assignedSubjects = Array.from(new Set(teacherRecords.flatMap((teacher) => [
    ...(Array.isArray(teacher.subjects) ? teacher.subjects : []),
    ...(Array.isArray(teacher.assignedSubjects) ? teacher.assignedSubjects : []),
  ].map((value) => String(value).trim()).filter(Boolean))));

  const asPlain = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject() : { ...doc });
  const notificationCategories = {
    birthdays: { total: num(birthdayTotal), unread: num(birthdayUnread) },
    fees: { active: num(feeReminderActive), unread: num(feeReminderUnread) },
    salaries: { active: num(salaryReminderActive), unread: num(salaryReminderUnread) },
  };
  const notificationFeed = [
    ...recentBirthdays.map((item) => ({
      ...asPlain(item),
      _kind: 'birthday',
      _sortDate: new Date(item.createdAt || 0).getTime(),
    })),
    ...recentReminders.map((item) => ({
      ...asPlain(item),
      _kind: item.category === 'Student Fee Reminder' ? 'fee' : 'salary',
      _sortDate: new Date(item.reminderDate || item.createdAt || 0).getTime(),
    })),
  ].sort((left, right) => right._sortDate - left._sortDate).slice(0, 8).map(({ _sortDate, ...item }) => item);

  return {
    generatedAt: now,
    selectedMonth,
    selectedYear,
    monthName,
    overview: {
      totalStudents: sc.total,
      activeStudents: sc.active,
      droppedStudents: sc.dropped,
      boys: sc.boys,
      girls: sc.girls,
      newAdmissions: sc.newAdmissions,
      totalTeachers: teacherRecords.length,
      totalEmployees: employeeRecords.length,
      activeEmployees: employeeRecords.filter((row) => row.status === 'Active').length,
      activeNotices: num(noticeCount),
      birthdayNotifications: num(birthdayTotal),
      unreadBirthdayNotifications: num(birthdayUnread),
      pendingFeeReminders: num(feeReminderActive),
      pendingSalaryReminders: num(salaryReminderActive),
      expectedRevenue: num(expectedAgg[0]?.total),
      monthlyFeeCollection: num(finance.feeIncome),
      pendingFees,
      pendingFeeCount,
      monthlyIncome: num(finance.totalIncome),
      otherIncome: num(finance.otherIncome),
      totalExpenses: num(finance.totalExpenses),
      teacherExpenses: num(finance.teacherExpenses),
      employeeExpenses: num(finance.employeeExpenses),
      otherExpenses: num(finance.otherExpenses),
      netRevenue: num(finance.netRevenue),
      salaryRecords: salaryRows.length,
      salaryPaid,
      salaryPending,
      pendingSalaryCount,
      feeStatusCounts: {
        paid: num(finance.paidFeeCount),
        partial: num(finance.partialFeeCount),
        unpaid: num(finance.unpaidFeeCount),
      },
    },
    students: {
      overview: sc,
      recentAdmissions,
      classDistribution: Object.entries(studentAgg[0] || {}).filter(([key]) => key === 'boys' || key === 'girls').map(([key, value]) => ({ label: key === 'boys' ? 'Boys' : 'Girls', value: num(value) })),
    },
    finance: {
      summary: finance,
      yearly: yearly.months.map((row) => ({
        month: row.month,
        monthIndex: row.monthIndex,
        feeIncome: num(row.feeIncome),
        totalIncome: num(row.totalIncome),
        totalExpenses: num(row.totalExpenses),
        netRevenue: num(row.netRevenue),
      })),
      totals: yearly.totals,
    },
    academics: {
      totalTests: num(academicTestCount),
      publishedTests: num(publishedTestCount),
      recentTests: academicTests,
      upcomingTests,
      marks: {
        entries: marks.entries,
        averagePercentage: round(marks.avgPercentage),
        passed: marks.passed,
        failed: marks.failed,
        absent: marks.absent,
        passRate: marks.entries ? round((marks.passed / marks.entries) * 100) : 0,
      },
      monthlyPerformance: marksByMonth.map((row) => ({ month: MONTHS[row._id] || String(row._id + 1), monthIndex: row._id, averagePercentage: round(row.avgPercentage), entries: row.entries })),
    },
    examinations: {
      totalTests: num(onlineTestCount),
      publishedTests: num(publishedOnlineTestCount),
      recentTests: onlineTests,
      attempts: attempts.attempts,
      averagePercentage: round(attempts.avgPercentage),
      passed: attempts.passed,
      failed: attempts.failed,
      passRate: attempts.attempts ? round((attempts.passed / attempts.attempts) * 100) : 0,
      recentAttempts,
    },
    teacher: {
      assignedClasses,
      assignedSubjects,
      teacherCount: teacherRecords.length,
      teachers: teacherRecords,
    },
    receptionist: {
      recentInquiries,
      newInquiryCount: newInquiryTotal,
      recentAdmissions,
    },
    personnel: {
      teachers: teacherRecords,
      employees: employeeRecords,
    },
    notices: { recent: recentNotices },
    notificationCategories,
    notificationFeed,
    recentFeePayments: recentPayments,
    history,
    pendingTasks,
  };
}

module.exports = { buildRoleDashboard };
