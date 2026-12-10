const express = require('express');
const router = express.Router();
const { protect, requireSchoolAccess } = require('../middleware/auth');
const {
  Backup,
  getCollectionStats,
  createBackup,
  inspectBackup,
  restoreBackup,
  decompressBackup,
} = require('../utils/backupRestore');
const clean = (value) => String(value ?? '').trim();

const denySuperadmin = (req, res) => {
  if (req.user.role === 'superadmin') {
    res.status(403).json({ message: 'Not authorized' });
    return true;
  }
  return false;
};

async function ownedBackup(req, res) {
  const backup = await Backup.findOne({ _id: req.params.id, school: req.user._id });
  if (!backup) {
    res.status(404).json({ message: 'Backup not found' });
    return null;
  }
  return backup;
}

const meta = (backup) => ({
  _id: backup._id,
  label: backup.label,
  type: backup.type,
  status: backup.status,
  fileName: backup.fileName,
  version: backup.version,
  collections: backup.collections,
  documentCount: backup.documentCount,
  size: backup.size,
  checksum: backup.checksum,
  compression: backup.compression,
  safetyBackupId: backup.safetyBackupId,
  restoredFrom: backup.restoredFrom,
  restoredAt: backup.restoredAt,
  failureReason: backup.failureReason,
  createdAt: backup.createdAt,
});

router.get('/stats', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const [collections, backups] = await Promise.all([
      getCollectionStats(req.user._id),
      Backup.countDocuments({ school: req.user._id }),
    ]);
    res.json({
      collections,
      backups,
      totalDocuments: collections.filter((item) => item.name !== 'Backup').reduce((sum, item) => sum + item.count, 0),
      generatedAt: new Date(),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const backups = await Backup.find({ school: req.user._id }).select('-content').sort({ createdAt: -1 });
    res.json(backups);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const backup = await createBackup({
      schoolId: req.user._id,
      type: 'Manual',
      label: clean(req.body?.label) || 'Manual backup',
      createdBy: req.user._id,
    });
    res.status(201).json(meta(backup));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || 'Failed to create backup' });
  }
});

router.get('/:id', protect, requireSchoolAccess, async (req, res) => {
  try {
    const backup = await ownedBackup(req, res);
    if (!backup) return;
    res.json(meta(backup));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/:id/download', protect, requireSchoolAccess, async (req, res) => {
  try {
    const backup = await ownedBackup(req, res);
    if (!backup) return;
    if (clean(req.query.format).toLowerCase() === 'json') {
      const json = decompressBackup(backup);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${backup.fileName.replace(/\.gz$/i, '')}"`);
      return res.send(json);
    }
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${backup.fileName}"`);
    res.send(Buffer.from(backup.content));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Failed to download backup' });
  }
});

router.post('/:id/validate', protect, requireSchoolAccess, async (req, res) => {
  try {
    const backup = await ownedBackup(req, res);
    if (!backup) return;
    const result = inspectBackup(backup, req.user._id);
    res.json({
      ok: true,
      backup: meta(backup),
      checksum: backup.checksum,
      documentCount: result.documentCount,
      size: result.size || backup.size,
      collections: result.stats,
      warnings: result.warnings,
      payloadCreatedAt: result.payload.createdAt,
      verifiedAt: new Date(),
    });
  } catch (error) {
    res.status(400).json({ ok: false, message: error.message || 'Backup safety checks failed' });
  }
});

router.post('/:id/restore', protect, requireSchoolAccess, async (req, res) => {
  try {
    if (denySuperadmin(req, res)) return;
    const backup = await ownedBackup(req, res);
    if (!backup) return;
    const body = req.body || {};
    if (body.confirm !== true) return res.status(400).json({ message: 'Explicit confirmation is required' });
    if (body.confirmationText !== 'RESTORE') return res.status(400).json({ message: 'Type RESTORE to confirm the restore' });
    if (clean(body.confirmationToken) !== String(backup._id)) return res.status(400).json({ message: 'Confirmation token does not match this backup' });
    if (backup.status === 'Restoring') return res.status(409).json({ message: 'This backup is already being restored' });
    if (backup.status === 'RolledBack') return res.status(409).json({ message: 'Rolled-back backups cannot be restored' });
    const checks = inspectBackup(backup, req.user._id);
    const safetyBackup = await createBackup({
      schoolId: req.user._id,
      type: 'PreRestore',
      label: `Safety backup before restoring ${backup.label || backup.fileName}`,
      createdBy: req.user._id,
    });
    const result = await restoreBackup({ schoolId: req.user._id, targetBackup: backup, safetyBackup });
    res.json({
      message: 'Backup restored successfully',
      restored: meta(backup),
      safetyBackup: meta(safetyBackup),
      checks: {
        documentCount: checks.documentCount,
        checksum: backup.checksum,
        warnings: checks.warnings,
      },
      applied: result.applied,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || 'Restore failed' });
  }
});

module.exports = router;
