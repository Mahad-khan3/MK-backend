const School = require('../models/School');
const Student = require('../models/Student');
const Employee = require('../models/Employee');
const Teacher = require('../models/Teacher');
const Invoice = require('../models/Invoice');
const SalaryHistory = require('../models/SalaryHistory');
const BirthdayNotification = require('../models/BirthdayNotification');
const CategoryNotification = require('../models/CategoryNotification');
const { MONTHS } = require('../utils/http');

const DEFAULT_TIMEZONE = 'Asia/Karachi';
const FEE_CATEGORY = 'Student Fee Reminder';
const SALARY_CATEGORY = 'Teacher Salary Reminder';
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const pad = (value) => String(value).padStart(2, '0');
const toNumber = (value) => Number(value) || 0;
const stringId = (value) => String(value ?? '');
const isDuplicateError = (error) => Boolean(error && error.code === 11000);

function resolveTimeZone(value) {
  const timeZone = String(value || '').trim() || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch (error) {
    return DEFAULT_TIMEZONE;
  }
}

function dateKeyInTimeZone(value, timeZone) {
  const date = value instanceof Date ? value : new Date(value);
  if (!date || Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = {};
  parts.forEach((part) => {
    if (part.type !== 'literal') values[part.type] = part.value;
  });
  return `${values.year}-${values.month}-${values.day}`;
}

function dateKeyToDate(key) {
  const match = String(key || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function dateKeyOfUTC(date) {
  if (!date || Number.isNaN(date.getTime())) return '';
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function addDaysToKey(key, days) {
  const date = dateKeyToDate(key);
  if (!date) return '';
  date.setUTCDate(date.getUTCDate() + days);
  return dateKeyOfUTC(date);
}

function daysBetweenKeys(fromKey, toKey) {
  const from = dateKeyToDate(fromKey);
  const to = dateKeyToDate(toKey);
  if (!from || !to) return -1;
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
}

function getSchoolDateInfo(school, now = new Date()) {
  const timeZone = resolveTimeZone(school?.timezone);
  const todayKey = dateKeyInTimeZone(now, timeZone) || dateKeyInTimeZone(now, DEFAULT_TIMEZONE);
  return { timeZone, todayKey, todayDate: dateKeyToDate(todayKey) };
}

function salaryDueDateSnapshot({ school, teacher, year, monthIndex }) {
  const timeZone = resolveTimeZone(school?.timezone);
  const resolvedYear = Number(year);
  const resolvedMonthIndex = Number(monthIndex);
  if (!Number.isInteger(resolvedYear) || !Number.isInteger(resolvedMonthIndex) || resolvedMonthIndex < 0 || resolvedMonthIndex > 11) {
    return { dueDate: null, dueDateKey: '' };
  }
  const lastDay = new Date(Date.UTC(resolvedYear, resolvedMonthIndex + 1, 0)).getUTCDate();
  const joiningDate = teacher?.joiningDate ? new Date(teacher.joiningDate) : null;
  const joiningDay = joiningDate && !Number.isNaN(joiningDate.getTime()) ? joiningDate.getUTCDate() : 1;
  const configuredDay = toNumber(teacher?.salaryDueDay) || toNumber(school?.salaryConfig?.dueDay) || joiningDay || 1;
  const clampedDay = Math.min(Math.max(Math.trunc(configuredDay), 1), Math.min(lastDay, 28));
  const dueDateKey = `${resolvedYear}-${pad(resolvedMonthIndex + 1)}-${pad(clampedDay)}`;
  return { dueDate: dateKeyToDate(dueDateKey), dueDateKey };
}

function monthSequence(startYear, startMonthIndex, endYear, endMonthIndex, limit = 24) {
  const total = (Number(endYear) - Number(startYear)) * 12 + (Number(endMonthIndex) - Number(startMonthIndex));
  if (!Number.isFinite(total) || total < 0) return [];
  const offset = Math.max(0, total - limit + 1);
  const months = [];
  for (let index = offset; index <= total; index += 1) {
    const date = new Date(Date.UTC(Number(startYear), Number(startMonthIndex) + index, 1));
    months.push({ year: date.getUTCFullYear(), monthIndex: date.getUTCMonth() });
  }
  return months;
}

function candidateCycles(dueDateKey, todayKey) {
  const elapsed = daysBetweenKeys(dueDateKey, todayKey);
  const cycles = [];
  for (let offset = 2; offset <= elapsed; offset += 2) {
    cycles.push({ cycleDateKey: addDaysToKey(dueDateKey, offset), cycle: offset / 2 });
  }
  return cycles;
}

async function createCategoryIfMissing(payload) {
  const existing = await CategoryNotification.findOne({ school: payload.school, reminderKey: payload.reminderKey });
  if (existing) return false;
  try {
    await CategoryNotification.create(payload);
    return true;
  } catch (error) {
    if (isDuplicateError(error)) return false;
    throw error;
  }
}

async function createBirthdayIfMissing(payload) {
  const existing = await BirthdayNotification.findOne({
    school: payload.school,
    personType: payload.personType,
    personId: payload.personId,
    notificationDate: payload.notificationDate,
  });
  if (existing) return false;
  try {
    await BirthdayNotification.create(payload);
    return true;
  } catch (error) {
    if (isDuplicateError(error)) return false;
    throw error;
  }
}

async function resolveNotifications(notifications, now) {
  let resolved = 0;
  for (const notification of notifications) {
    if (String(notification.status || 'Active') !== 'Active') continue;
    notification.status = 'Resolved';
    notification.resolvedAt = now;
    await notification.save();
    resolved += 1;
  }
  return resolved;
}

async function processBirthdayNotifications(schoolId, now = new Date(), school = null, dateInfo = null) {
  const schoolDoc = school || await School.findById(schoolId);
  if (!schoolDoc) return { date: null, created: 0 };
  const context = dateInfo || getSchoolDateInfo(schoolDoc, now);
  const { timeZone, todayKey, todayDate } = context;
  if (!todayDate) return { date: null, created: 0 };

  const [students, employees, teachers] = await Promise.all([
    Student.find({ school: schoolId, isDeleted: false, status: 'Active', dateOfBirth: { $exists: true, $ne: null } }),
    Employee.find({ school: schoolId, isDeleted: false, status: 'Active', dateOfBirth: { $exists: true, $ne: null } }),
    Teacher.find({ school: schoolId, isDeleted: false, status: 'Active', dateOfBirth: { $exists: true, $ne: null } }),
  ]);

  const candidates = [
    ...students.map((item) => ({ personType: 'Student', item, code: item.studentId || item.rollNumber || '', designation: item.class || '' })),
    ...employees.map((item) => ({ personType: 'Employee', item, code: item.employeeId || '', designation: item.designation || '' })),
    ...teachers.map((item) => ({ personType: 'Teacher', item, code: item.teacherId || '', designation: 'Teacher' })),
  ];

  let created = 0;
  for (const candidate of candidates) {
    const birthKey = dateKeyInTimeZone(candidate.item.dateOfBirth, timeZone);
    if (!birthKey || birthKey.slice(5) !== todayKey.slice(5)) continue;
    const name = String(candidate.item.name || '').trim() || 'Unknown';
    const ageTurning = Number(todayKey.slice(0, 4)) - Number(birthKey.slice(0, 4));
    const didCreate = await createBirthdayIfMissing({
      school: schoolId,
      personType: candidate.personType,
      personId: candidate.item._id,
      name,
      code: candidate.code,
      designation: candidate.designation,
      birthDate: candidate.item.dateOfBirth,
      notificationDate: todayDate,
      ageTurning: ageTurning > 0 ? ageTurning : 0,
      message: `Today is ${name}'s Birthday!`,
      isRead: false,
      createdAt: now,
    });
    if (didCreate) created += 1;
  }

  return { date: todayDate, created };
}

async function processFeeNotifications(schoolId, now, schoolDoc, dateInfo) {
  const { timeZone, todayKey } = dateInfo;
  const invoices = await Invoice.find({ school: schoolId });
  const outstanding = invoices.filter((invoice) => toNumber(invoice.remainingAmount) > 0);
  const studentIds = [...new Set(outstanding.map((invoice) => stringId(invoice.student)).filter(Boolean))];
  const students = studentIds.length
    ? await Student.find({ school: schoolId, _id: { $in: studentIds } })
    : [];
  const studentById = new Map(students.map((student) => [stringId(student._id), student]));

  let created = 0;
  for (const invoice of outstanding) {
    const remaining = toNumber(invoice.remainingAmount);
    const dueSource = invoice.dueDate || invoice.issueDate || dateKeyToDate(
      `${invoice.year || now.getUTCFullYear()}-${pad(invoice.monthIndex || 1)}-${pad(schoolDoc?.feeConfig?.dueDay || 1)}`
    );
    const dueDateKey = dateKeyInTimeZone(dueSource, timeZone);
    if (!dueDateKey || dueDateKey > todayKey) continue;

    const student = studentById.get(stringId(invoice.student));
    const studentName = String(student?.name || '').trim() || 'Unknown';
    const dueDate = dateKeyToDate(dueDateKey);
    const cycles = candidateCycles(dueDateKey, todayKey);

    for (const { cycleDateKey, cycle } of cycles) {
      const didCreate = await createCategoryIfMissing({
        school: schoolId,
        category: FEE_CATEGORY,
        referenceType: 'Invoice',
        referenceId: stringId(invoice._id),
        personType: 'Student',
        personId: invoice.student,
        personName: studentName,
        title: FEE_CATEGORY,
        message: `${studentName}'s monthly fee is still unpaid. Please collect the pending fee. Remaining balance: PKR ${remaining.toLocaleString()}.`,
        monthLabel: `${invoice.month || ''} ${invoice.year || ''}`.trim(),
        dueDate,
        dueDateKey,
        amount: remaining,
        reminderDate: dateKeyToDate(cycleDateKey),
        reminderKey: `fee:${stringId(invoice._id)}:${cycleDateKey}`,
        cycle,
        isRead: false,
        status: 'Active',
        metadata: {
          invoiceNumber: invoice.invoiceNumber || '',
          payableAmount: toNumber(invoice.payableAmount),
          paidAmount: toNumber(invoice.paidAmount),
          studentId: stringId(invoice.student),
          year: invoice.year,
          monthIndex: invoice.monthIndex,
        },
        resolvedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      if (didCreate) created += 1;
    }
  }

  let resolved = 0;
  const paidInvoices = invoices.filter((invoice) => toNumber(invoice.remainingAmount) <= 0);
  for (const invoice of paidInvoices) {
    const active = await CategoryNotification.find({
      school: schoolId,
      category: FEE_CATEGORY,
      referenceType: 'Invoice',
      referenceId: stringId(invoice._id),
      status: 'Active',
    });
    resolved += await resolveNotifications(active, now);
  }

  return { created, resolved };
}

async function processSalaryNotifications(schoolId, now, schoolDoc, dateInfo) {
  const { timeZone, todayKey } = dateInfo;
  const [teachers, salaryRecords] = await Promise.all([
    Teacher.find({ school: schoolId, isDeleted: false, status: 'Active' }),
    SalaryHistory.find({ school: schoolId }),
  ]);
  const salaryByKey = new Map(salaryRecords.map((salary) => [
    `${stringId(salary.teacher)}|${salary.year}|${salary.monthIndex}`,
    salary,
  ]));

  const [currentYear, currentMonth] = todayKey.split('-').map(Number);
  let created = 0;
  let resolved = 0;

  for (const teacher of teachers) {
    const joiningKey = dateKeyInTimeZone(teacher.joiningDate, timeZone) || todayKey;
    const [joiningYear, joiningMonth] = joiningKey.split('-').map(Number);
    const months = monthSequence(joiningYear, joiningMonth - 1, currentYear, currentMonth - 1);
    const teacherId = stringId(teacher._id);
    const monthlySalary = toNumber(teacher.salary);

    for (const { year, monthIndex } of months) {
      const snapshot = salaryDueDateSnapshot({ school: schoolDoc, teacher, year, monthIndex });
      const dueDateKey = snapshot.dueDateKey || `${year}-${pad(monthIndex + 1)}-01`;
      const dueDate = snapshot.dueDate || dateKeyToDate(dueDateKey);
      if (dueDateKey > todayKey) continue;

      const salary = salaryByKey.get(`${teacherId}|${year}|${monthIndex}`) || null;
      const remaining = salary ? toNumber(salary.remainingAmount) : monthlySalary;
      const amount = remaining > 0 ? remaining : monthlySalary;

      if (salary && remaining <= 0) {
        const active = await CategoryNotification.find({ school: schoolId, category: SALARY_CATEGORY, status: 'Active' });
        const matching = active.filter((notification) => (
          stringId(notification.referenceId) === stringId(salary._id)
          || (
            stringId(notification.metadata?.teacherId) === teacherId
            && toNumber(notification.metadata?.year) === year
            && toNumber(notification.metadata?.monthIndex) === monthIndex
          )
        ));
        resolved += await resolveNotifications(matching, now);
        continue;
      }

      if (remaining <= 0) continue;
      const referenceId = salary ? stringId(salary._id) : `teacher:${teacherId}:${year}-${monthIndex}`;
      const cycles = candidateCycles(dueDateKey, todayKey);

      for (const { cycleDateKey, cycle } of cycles) {
        const didCreate = await createCategoryIfMissing({
          school: schoolId,
          category: SALARY_CATEGORY,
          referenceType: 'Salary',
          referenceId,
          personType: 'Teacher',
          personId: teacher._id,
          personName: String(teacher.name || '').trim() || 'Unknown',
          title: SALARY_CATEGORY,
          message: `${teacher.name}'s salary for ${MONTHS[monthIndex]} is still unpaid. Please process the salary payment. Remaining balance: PKR ${amount.toLocaleString()}.`,
          monthLabel: `${MONTHS[monthIndex]} ${year}`,
          dueDate,
          dueDateKey,
          amount,
          reminderDate: dateKeyToDate(cycleDateKey),
          reminderKey: `salary:${referenceId}:${cycleDateKey}`,
          cycle,
          isRead: false,
          status: 'Active',
          metadata: {
            teacherId,
            salaryRecordId: salary ? stringId(salary._id) : '',
            monthlySalary,
            paidAmount: salary ? toNumber(salary.paidAmount) : 0,
            year,
            monthIndex,
          },
          resolvedAt: null,
          createdAt: now,
          updatedAt: now,
        });
        if (didCreate) created += 1;
      }
    }
  }

  return { created, resolved };
}

async function processSchoolNotifications(schoolId, now = new Date()) {
  const schoolDoc = await School.findById(schoolId);
  if (!schoolDoc) return { birthdays: 0, fees: 0, salaries: 0, resolvedFees: 0, resolvedSalaries: 0 };
  const dateInfo = getSchoolDateInfo(schoolDoc, now);
  const birthdays = await processBirthdayNotifications(schoolId, now, schoolDoc, dateInfo);
  const fees = await processFeeNotifications(schoolId, now, schoolDoc, dateInfo);
  const salaries = await processSalaryNotifications(schoolId, now, schoolDoc, dateInfo);
  return {
    birthdays: birthdays.created,
    fees: fees.created,
    salaries: salaries.created,
    resolvedFees: fees.resolved,
    resolvedSalaries: salaries.resolved,
  };
}

async function processAllSchoolNotifications(now = new Date()) {
  const schools = await School.find({});
  const results = [];
  for (const school of schools) {
    results.push({ schoolId: school._id, ...await processSchoolNotifications(school._id, now) });
  }
  return results;
}

module.exports = {
  processSchoolNotifications,
  processAllSchoolNotifications,
  processBirthdayNotifications,
  getSchoolDateInfo,
  dateKeyInTimeZone,
  dateKeyToDate,
  salaryDueDateSnapshot,
};
