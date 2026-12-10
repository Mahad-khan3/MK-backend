const mongoose = require('mongoose');

const CATEGORIES = ['Student Fee Reminder', 'Teacher Salary Reminder'];
const REFERENCE_TYPES = ['Invoice', 'Salary'];
const PERSON_TYPES = ['Student', 'Teacher'];
const STATUSES = ['Active', 'Resolved'];

const CategoryNotificationSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  category: { type: String, enum: CATEGORIES, required: true },
  referenceType: { type: String, enum: REFERENCE_TYPES, required: true },
  referenceId: { type: String, required: true },
  personType: { type: String, enum: PERSON_TYPES, required: true },
  personId: { type: mongoose.Schema.Types.ObjectId, required: true },
  personName: { type: String, required: true },
  title: { type: String, default: '' },
  message: { type: String, default: '' },
  monthLabel: { type: String, default: '' },
  dueDate: { type: Date },
  dueDateKey: { type: String, default: '' },
  amount: { type: Number, default: 0 },
  reminderDate: { type: Date, required: true },
  reminderKey: { type: String, required: true },
  cycle: { type: Number, default: 1 },
  isRead: { type: Boolean, default: false },
  status: { type: String, enum: STATUSES, default: 'Active' },
  metadata: { type: Object, default: {} },
  resolvedAt: { type: Date },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

CategoryNotificationSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

CategoryNotificationSchema.index({ school: 1, reminderKey: 1 }, { unique: true });
CategoryNotificationSchema.index({ school: 1, category: 1, status: 1, isRead: 1, reminderDate: -1 });
CategoryNotificationSchema.index({ school: 1, personId: 1 });

module.exports = mongoose.model('CategoryNotification', CategoryNotificationSchema);
