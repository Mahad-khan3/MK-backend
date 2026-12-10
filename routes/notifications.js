const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const Notice = require('../models/Notice');
const BirthdayNotification = require('../models/BirthdayNotification');
const CategoryNotification = require('../models/CategoryNotification');
const School = require('../models/School');
const {
  processSchoolNotifications,
  processBirthdayNotifications,
  getSchoolDateInfo,
} = require('../services/notificationProcessor');

const denySuperadmin = (req, res) => {
  if (req.user.role === 'superadmin') {
    res.status(403).json({ message: 'Not authorized' });
    return true;
  }
  return false;
};
const clean = (value) => String(value ?? '').trim();
const isDuplicateError = (error) => Boolean(error && error.code === 11000);

function parseNoticeInput(body) {
  const source = body || {};
  const title = clean(source.title);
  const description = clean(source.description);
  if (!title || !description) return { error: 'Title and description are required' };
  const publishedAt = source.publishedAt ? new Date(source.publishedAt) : new Date();
  const expiryDate = source.expiryDate ? new Date(source.expiryDate) : null;
  if (Number.isNaN(publishedAt.getTime())) return { error: 'Invalid published date' };
  if (expiryDate && Number.isNaN(expiryDate.getTime())) return { error: 'Invalid expiry date' };
  return {
    value: {
      title,
      description,
      category: clean(source.category) || 'General',
      audience: clean(source.audience) || 'All',
      pinned: Boolean(source.pinned),
      isActive: source.isActive === undefined ? true : Boolean(source.isActive),
      publishedAt,
      expiryDate,
    },
  };
}

function revisionPayload(notice, action, note = '') {
  return {
    title: notice.title || '',
    description: notice.description || '',
    category: notice.category || 'General',
    audience: notice.audience || 'All',
    pinned: Boolean(notice.pinned),
    publishedAt: notice.publishedAt,
    expiryDate: notice.expiryDate,
    action,
    note,
    date: new Date(),
  };
}

function utcMidnight(value) {
  const date = new Date(value);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

async function ensureBirthdays(req, date) {
  const result = await processBirthdayNotifications(req.user._id, date);
  return result.date || utcMidnight(date);
}

router.get('/notices', protect, requireSchoolAccess, async (req, res) => {
  try {
    const filter = { school: req.user._id, isDeleted: req.query.archived === 'true' };
    if (req.query.category) filter.category = req.query.category;
    if (req.query.audience) filter.audience = req.query.audience;
    const term = clean(req.query.search).toLowerCase();
    const notices = await Notice.find(filter).sort({ pinned: -1, publishedAt: -1 });
    res.json(term ? notices.filter((notice) => `${notice.title} ${notice.description} ${notice.category}`.toLowerCase().includes(term)) : notices);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/notices', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const parsed = parseNoticeInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    const notice = await Notice.create({
      ...parsed.value,
      school: req.user._id,
      createdBy: req.user._id,
      idempotencyKey: clean(req.body?.idempotencyKey) || crypto.randomUUID(),
      revisions: [],
    });
    notice.revisions.push(revisionPayload(notice, 'Created', 'Notice published'));
    await notice.save();
    res.status(201).json(notice);
  } catch (error) {
    if (isDuplicateError(error)) return res.status(409).json({ message: 'Duplicate notice prevented', duplicate: true });
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/notices/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    const notice = await Notice.findOne({ _id: req.params.id, school: req.user._id });
    if (!notice) return res.status(404).json({ message: 'Notice not found' });
    res.json(notice);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/notices/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const notice = await Notice.findOne({ _id: req.params.id, school: req.user._id });
    if (!notice) return res.status(404).json({ message: 'Notice not found' });
    const parsed = parseNoticeInput(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    notice.revisions.push(revisionPayload(notice, 'Updated', clean(req.body?.changeReason) || 'Notice details updated'));
    Object.assign(notice, parsed.value);
    await notice.save();
    res.json(notice);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/notices/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const notice = await Notice.findOne({ _id: req.params.id, school: req.user._id });
    if (!notice) return res.status(404).json({ message: 'Notice not found' });
    notice.revisions.push(revisionPayload(notice, 'Deleted', clean(req.body?.reason) || 'Notice archived'));
    notice.isDeleted = true;
    notice.isActive = false;
    notice.deletedAt = new Date();
    await notice.save();
    res.json({ message: 'Notice archived' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/notices/:id/history', protect, requireSchoolAccess, async (req, res) => {
  try {
    const notice = await Notice.findOne({ _id: req.params.id, school: req.user._id }).select('title revisions');
    if (!notice) return res.status(404).json({ message: 'Notice not found' });
    res.json({ noticeTitle: notice.title, revisions: [...notice.revisions].sort((a, b) => new Date(b.date) - new Date(a.date)) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/birthdays', protect, requireSchoolAccess, async (req, res) => {
  try {
    const target = req.query.date ? new Date(`${clean(req.query.date)}T00:00:00Z`) : new Date();
    if (Number.isNaN(target.getTime())) return res.status(400).json({ message: 'Invalid date' });
    const notificationDate = await ensureBirthdays(req, target);
    const notifications = await BirthdayNotification.find({ school: req.user._id, notificationDate }).sort({ isRead: 1, name: 1 });
    res.json({ date: notificationDate, notifications });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/birthdays/:id/read', protect, requireSchoolAccess, async (req, res) => {
  try {
    const notification = await BirthdayNotification.findOne({ _id: req.params.id, school: req.user._id });
    if (!notification) return res.status(404).json({ message: 'Birthday notification not found' });
    notification.isRead = Boolean(req.body?.isRead ?? true);
    await notification.save();
    res.json(notification);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reminders', protect, requireSchoolAccess, async (req, res) => {
  try {
    await processSchoolNotifications(req.user._id);
    const requested = String(req.query.category || 'all').toLowerCase();
    const filter = { school: req.user._id };
    if (requested === 'fee') filter.category = 'Student Fee Reminder';
    else if (requested === 'salary') filter.category = 'Teacher Salary Reminder';
    else if (requested !== 'all') return res.status(400).json({ message: 'Invalid category' });
    const status = String(req.query.status || 'active').toLowerCase();
    if (status === 'active') filter.status = 'Active';
    else if (status === 'all') delete filter.status;
    else if (status !== 'resolved') return res.status(400).json({ message: 'Invalid status' });
    else filter.status = 'Resolved';
    const notifications = await CategoryNotification.find(filter).sort({ isRead: 1, reminderDate: -1 });
    res.json({ category: requested, notifications });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/reminders/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    const notification = await CategoryNotification.findOne({ _id: req.params.id, school: req.user._id });
    if (!notification) return res.status(404).json({ message: 'Reminder not found' });
    res.json(notification);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/reminders/:id/read', protect, requireSchoolAccess, async (req, res) => {
  try {
    const notification = await CategoryNotification.findOne({ _id: req.params.id, school: req.user._id });
    if (!notification) return res.status(404).json({ message: 'Reminder not found' });
    notification.isRead = Boolean(req.body?.isRead ?? true);
    await notification.save();
    res.json(notification);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/summary', protect, requireSchoolAccess, async (req, res) => {
  try {
    await processSchoolNotifications(req.user._id);
    const school = await School.findById(req.user._id);
    const { todayDate } = getSchoolDateInfo(school, new Date());
    const [
      activeNotices,
      birthdayTotal,
      unreadBirthdays,
      todayBirthdays,
      feeActive,
      feeUnread,
      salaryActive,
      salaryUnread,
    ] = await Promise.all([
      Notice.countDocuments({ school: req.user._id, isDeleted: false, isActive: true }),
      BirthdayNotification.countDocuments({ school: req.user._id }),
      BirthdayNotification.countDocuments({ school: req.user._id, isRead: false }),
      BirthdayNotification.countDocuments({ school: req.user._id, notificationDate: todayDate }),
      CategoryNotification.countDocuments({ school: req.user._id, category: 'Student Fee Reminder', status: 'Active' }),
      CategoryNotification.countDocuments({ school: req.user._id, category: 'Student Fee Reminder', status: 'Active', isRead: false }),
      CategoryNotification.countDocuments({ school: req.user._id, category: 'Teacher Salary Reminder', status: 'Active' }),
      CategoryNotification.countDocuments({ school: req.user._id, category: 'Teacher Salary Reminder', status: 'Active', isRead: false }),
    ]);
    res.json({
      activeNotices,
      unreadBirthdays,
      todayBirthdays,
      categories: {
        birthdays: { total: birthdayTotal, unread: unreadBirthdays },
        fees: { active: feeActive, unread: feeUnread },
        salaries: { active: salaryActive, unread: salaryUnread },
      },
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/feed', protect, requireSchoolAccess, async (req, res) => {
  try {
    await processSchoolNotifications(req.user._id);
    const school = await School.findById(req.user._id);
    const { todayDate } = getSchoolDateInfo(school, new Date());
    const [notices, birthdays, reminders] = await Promise.all([
      Notice.find({ school: req.user._id, isDeleted: false, isActive: true }).sort({ pinned: -1, publishedAt: -1 }).limit(20),
      BirthdayNotification.find({ school: req.user._id, notificationDate: todayDate }).sort({ isRead: 1, name: 1 }),
      CategoryNotification.find({ school: req.user._id, status: 'Active' }).sort({ reminderDate: -1 }).limit(20),
    ]);
    res.json({ notices, birthdays, reminders });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
