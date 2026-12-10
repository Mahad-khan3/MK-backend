const mongoose = require('mongoose');

const BirthdayNotificationSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  personType: { type: String, enum: ['Student', 'Employee', 'Teacher'], required: true },
  personId: { type: mongoose.Schema.Types.ObjectId, required: true },
  name: { type: String, required: true, trim: true },
  code: { type: String, default: '', trim: true },
  designation: { type: String, default: '', trim: true },
  birthDate: { type: Date, required: true },
  notificationDate: { type: Date, required: true },
  ageTurning: { type: Number, default: 0 },
  message: { type: String, default: '', trim: true },
  isRead: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});

BirthdayNotificationSchema.index({ school: 1, notificationDate: 1 });
BirthdayNotificationSchema.index({ school: 1, personType: 1, personId: 1, notificationDate: 1 }, { unique: true });

module.exports = mongoose.model('BirthdayNotification', BirthdayNotificationSchema);
