const mongoose = require('mongoose');

const BackupSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  label: { type: String, default: '', trim: true },
  type: { type: String, enum: ['Manual', 'PreRestore', 'Scheduled'], default: 'Manual' },
  status: { type: String, enum: ['Completed', 'Restoring', 'Restored', 'Failed', 'RolledBack'], default: 'Completed' },
  fileName: { type: String, required: true },
  version: { type: Number, default: 1 },
  collections: { type: [{ name: String, count: Number }], default: [] },
  documentCount: { type: Number, default: 0 },
  size: { type: Number, default: 0 },
  checksum: { type: String, default: '' },
  compression: { type: String, default: 'gzip' },
  content: { type: Buffer, required: true },
  safetyBackupId: { type: mongoose.Schema.Types.ObjectId, ref: 'Backup' },
  restoredFrom: { type: mongoose.Schema.Types.ObjectId, ref: 'Backup' },
  restoredAt: { type: Date },
  failureReason: { type: String, default: '', trim: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'School' },
  createdAt: { type: Date, default: Date.now },
});

BackupSchema.index({ school: 1, createdAt: -1 });
BackupSchema.index({ school: 1, type: 1 });

module.exports = mongoose.model('Backup', BackupSchema);
