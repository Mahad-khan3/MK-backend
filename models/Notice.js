const mongoose = require('mongoose');

const revisionSchema = new mongoose.Schema({
  entryId: { type: mongoose.Schema.Types.ObjectId, default: () => new mongoose.Types.ObjectId() },
  title: { type: String, default: '' },
  description: { type: String, default: '' },
  category: { type: String, default: 'General' },
  audience: { type: String, default: 'All' },
  pinned: { type: Boolean, default: false },
  publishedAt: { type: Date },
  expiryDate: { type: Date },
  action: { type: String, enum: ['Created', 'Updated', 'Deleted', 'Restored'], required: true },
  note: { type: String, default: '' },
  date: { type: Date, default: Date.now },
}, { _id: false });

const NoticeSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  title: { type: String, required: true, trim: true },
  description: { type: String, required: true, trim: true },
  category: { type: String, default: 'General', trim: true },
  audience: { type: String, default: 'All', trim: true },
  pinned: { type: Boolean, default: false },
  publishedAt: { type: Date, default: Date.now },
  expiryDate: { type: Date },
  isActive: { type: Boolean, default: true },
  revisions: { type: [revisionSchema], default: [] },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'School' },
  idempotencyKey: { type: String, default: '', trim: true },
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Date },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

NoticeSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

NoticeSchema.index({ school: 1, isDeleted: 1, pinned: 1, publishedAt: -1 });
NoticeSchema.index({ school: 1, category: 1 });
NoticeSchema.index(
  { school: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $gt: '' } } }
);

module.exports = mongoose.model('Notice', NoticeSchema);
