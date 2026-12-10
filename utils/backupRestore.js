const mongoose = require('mongoose');
const zlib = require('zlib');
const crypto = require('crypto');
const { EJSON } = require('bson');
const Backup = require('../models/Backup');

const MODEL_NAMES = [
  'Student', 'StudentDiary', 'AcademicTest', 'MarksEntry', 'Teacher', 'Employee',
  'SalaryHistory', 'FeeHistory', 'FinanceTransaction', 'DashboardHistory', 'Receipt',
  'Invoice', 'FeePayment',
  'Settings', 'ClassConfig', 'Notice', 'Appraisal', 'OnlineTest', 'OnlineAttempt',
  'BirthdayNotification', 'CategoryNotification', 'Subscription', 'Payment', 'Counter',
];

const MODELS = MODEL_NAMES.map((name) => {
  try {
    return mongoose.model(name);
  } catch (error) {
    return require(`../models/${name}`);
  }
});

const BACKUP_VERSION = 1;
const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const objectId = (value) => new mongoose.Types.ObjectId(String(value));
const schoolKeyMatches = (key, schoolId) => String(key || '').includes(String(schoolId));

function filterForModel(Model, schoolId) {
  if (Model.modelName === 'Counter') return { key: { $regex: String(schoolId) } };
  if (Model.schema.path('school')) return { school: objectId(schoolId) };
  return null;
}

async function getCollectionStats(schoolId) {
  const stats = [];
  for (const Model of MODELS) {
    const filter = filterForModel(Model, schoolId);
    if (!filter) continue;
    stats.push({
      name: Model.modelName,
      collection: Model.collection.collectionName,
      count: await Model.countDocuments(filter),
    });
  }
  stats.push({ name: 'Backup', collection: Backup.collection.collectionName, count: await Backup.countDocuments({ school: objectId(schoolId) }) });
  return stats;
}

async function buildBackupPayload(schoolId, type = 'Manual', label = '') {
  const collections = {};
  const collectionStats = [];
  let documentCount = 0;
  for (const Model of MODELS) {
    const filter = filterForModel(Model, schoolId);
    if (!filter) continue;
    const docs = await Model.find(filter).lean();
    collections[Model.modelName] = docs;
    collectionStats.push({ name: Model.modelName, count: docs.length });
    documentCount += docs.length;
  }
  return {
    version: BACKUP_VERSION,
    school: String(schoolId),
    type,
    label,
    createdAt: new Date().toISOString(),
    documentCount,
    collections,
  };
}

function serializePayload(payload) {
  const json = Buffer.from(EJSON.stringify(payload, { relaxed: false }), 'utf8');
  const compressed = zlib.gzipSync(json, { level: 6 });
  return { json, compressed };
}

function decompressBackup(backup) {
  return zlib.gunzipSync(Buffer.from(backup.content));
}

async function createBackup({ schoolId, type = 'Manual', label = '', createdBy = null }) {
  const payload = await buildBackupPayload(schoolId, type, label);
  const { json, compressed } = serializePayload(payload);
  if (compressed.length > MAX_BACKUP_BYTES) throw new Error('Backup size exceeds the 100 MB safety limit');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const suffix = crypto.randomBytes(4).toString('hex');
  const backup = await Backup.create({
    school: objectId(schoolId),
    label,
    type,
    status: 'Completed',
    fileName: `school-backup-${stamp}-${type.toLowerCase()}-${suffix}.json.gz`,
    version: BACKUP_VERSION,
    collections: payload.collections && Object.entries(payload.collections).map(([name, docs]) => ({ name, count: docs.length })),
    documentCount: payload.documentCount,
    size: compressed.length,
    checksum: sha256(compressed),
    compression: 'gzip',
    content: compressed,
    createdBy: createdBy ? objectId(createdBy) : null,
  });
  return backup;
}

function parseBackup(backup) {
  const compressed = Buffer.isBuffer(backup.content) ? backup.content : Buffer.from(backup.content || '');
  if (!compressed.length) throw new Error('Backup file is empty');
  if (compressed.length > MAX_BACKUP_BYTES) throw new Error('Backup file exceeds the 100 MB safety limit');
  const checksum = sha256(compressed);
  if (backup.checksum && checksum !== backup.checksum) throw new Error('Backup checksum mismatch — file may be corrupted');
  if (backup.size && compressed.length !== Number(backup.size)) throw new Error('Backup size mismatch — file may be corrupted');
  const json = zlib.gunzipSync(compressed);
  const payload = EJSON.parse(json.toString('utf8'), { relaxed: false });
  return payload;
}

function inspectPayload(payload, schoolId, backup = null) {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid backup payload');
  if (Number(payload.version) !== BACKUP_VERSION) throw new Error(`Unsupported backup version: ${payload.version || 'unknown'}`);
  if (String(payload.school) !== String(schoolId)) throw new Error('Backup belongs to a different school');
  if (!payload.collections || typeof payload.collections !== 'object') throw new Error('Backup has no collections');
  const warnings = [];
  const stats = [];
  let documentCount = 0;
  for (const [name, docs] of Object.entries(payload.collections)) {
    if (!Array.isArray(docs)) throw new Error(`Invalid collection data: ${name}`);
    const Model = MODELS.find((item) => item.modelName === name);
    if (!Model) throw new Error(`Unknown collection in backup: ${name}`);
    if (Model.modelName === 'Counter') {
      if (docs.some((doc) => !schoolKeyMatches(doc?.key, schoolId))) throw new Error(`Counter collection contains unrelated records`);
    } else {
      if (docs.some((doc) => String(doc?.school) !== String(schoolId))) throw new Error(`Collection ${name} contains unrelated school records`);
    }
    stats.push({ name, count: docs.length });
    documentCount += docs.length;
  }
  if (payload.collections.Subscription?.length || payload.collections.Payment?.length) warnings.push('Backup includes subscription or payment records; restoring will replace them.');
  if (backup && Number(backup.documentCount || 0) !== documentCount) throw new Error('Backup document count does not match stored metadata');
  return { stats, documentCount, warnings };
}

function inspectBackup(backup, schoolId) {
  const payload = parseBackup(backup);
  return { payload, ...inspectPayload(payload, schoolId, backup) };
}

async function restorePayload(schoolId, payload) {
  const applied = [];
  for (const Model of MODELS) {
    const docs = payload.collections?.[Model.modelName];
    if (!Array.isArray(docs)) continue;
    const filter = filterForModel(Model, schoolId);
    await Model.collection.deleteMany(filter);
    if (docs.length) await Model.collection.insertMany(docs, { ordered: true });
    applied.push({ name: Model.modelName, restored: docs.length });
  }
  return applied;
}

async function restoreBackup({ schoolId, targetBackup, safetyBackup }) {
  const target = inspectBackup(targetBackup, schoolId);
  const safety = inspectBackup(safetyBackup, schoolId);
  targetBackup.status = 'Restoring';
  targetBackup.failureReason = '';
  targetBackup.safetyBackupId = safetyBackup._id;
  await targetBackup.save();
  try {
    const applied = await restorePayload(schoolId, target.payload);
    targetBackup.status = 'Restored';
    targetBackup.restoredAt = new Date();
    await targetBackup.save();
    return { applied, safetyBackupId: safetyBackup._id };
  } catch (error) {
    targetBackup.status = 'Failed';
    targetBackup.failureReason = String(error.message || error).slice(0, 500);
    await targetBackup.save();
    try {
      await restorePayload(schoolId, safety.payload);
      safetyBackup.status = 'RolledBack';
      await safetyBackup.save();
    } catch (rollbackError) {
      safetyBackup.status = 'Failed';
      safetyBackup.failureReason = String(rollbackError.message || rollbackError).slice(0, 500);
      await safetyBackup.save();
      throw new Error(`Restore failed and rollback failed: ${rollbackError.message || rollbackError}`);
    }
    throw new Error(`${error.message || error}. Current data was restored from the automatic safety backup.`);
  }
}

module.exports = {
  BACKUP_VERSION,
  Backup,
  getCollectionStats,
  buildBackupPayload,
  createBackup,
  parseBackup,
  inspectBackup,
  inspectPayload,
  restoreBackup,
  decompressBackup,
  sha256,
};
