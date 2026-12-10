require('dotenv').config();
const dns = require('dns');
try { dns.setServers(['8.8.8.8', '8.8.4.4']); } catch (e) {}
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const School = require('../models/School');
const User = require('../models/User');
const modelsDir = path.join(__dirname, '..', 'models');
for (const file of fs.readdirSync(modelsDir)) {
  if (file.endsWith('.js')) require(path.join(modelsDir, file));
}

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const upsertEnvValue = (key, value) => {
  const envPath = path.join(__dirname, '..', '.env');
  const current = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, 'm');
  const next = pattern.test(current)
    ? current.replace(pattern, line)
    : `${current.trimEnd()}${current.trimEnd() ? '\n' : ''}${line}\n`;
  fs.writeFileSync(envPath, next);
};

const reportSchoolData = async (schoolId) => {
  const rows = await Promise.all(mongoose.modelNames().map(async (name) => {
    const Model = mongoose.model(name);
    if (!Model.schema.path('school')) return null;
    const groups = await Model.aggregate([{ $group: { _id: '$school', count: { $sum: 1 } } }]);
    const outside = groups
      .filter((group) => String(group._id) !== String(schoolId))
      .reduce((total, group) => total + group.count, 0);
    return outside > 0 ? { name, outside } : null;
  }));
  const found = rows.filter(Boolean);
  if (!found.length) return;
  console.warn('Warning: data was found for other school IDs and was preserved:');
  found.forEach((row) => console.warn(`  ${row.name}: ${row.outside} record(s)`));
  console.warn('These records are not accessible until they are migrated to the configured school.');
};

const backfillDeletedFlags = async () => {
  for (const name of mongoose.modelNames()) {
    const Model = mongoose.model(name);
    if (!Model.schema.path('isDeleted')) continue;
    const result = await Model.updateMany(
      { isDeleted: { $exists: false } },
      { $set: { isDeleted: false } },
    );
    if (result.modifiedCount) {
      console.log(`Backfilled isDeleted for ${result.modifiedCount} ${name} record(s)`);
    }
  }
};

(async () => {
  const username = String(process.env.INITIAL_ADMIN_USERNAME || '').trim().replace(/\s+/g, ' ');
  const password = String(process.env.INITIAL_ADMIN_PASSWORD || '');
  const schoolName = String(process.env.SCHOOL_NAME || '').trim();

  if (!username || !password) {
    fail('Set INITIAL_ADMIN_USERNAME and INITIAL_ADMIN_PASSWORD environment variables before running this setup.');
  }
  if (password.length < 8) {
    fail('INITIAL_ADMIN_PASSWORD must be at least 8 characters.');
  }
  if (!process.env.MONGO_URI) {
    fail('MONGO_URI is not configured.');
  }

  const explicitId = String(process.env.SINGLE_SCHOOL_ID || '').trim();
  if (explicitId && !mongoose.Types.ObjectId.isValid(explicitId)) {
    console.warn('Ignoring invalid SINGLE_SCHOOL_ID; resolving the admin school by username.');
  }

  await mongoose.connect(process.env.MONGO_URI);
  await backfillDeletedFlags();

  const normalizedUsername = username.toLowerCase();
  const now = new Date();

  let school = null;
  if (explicitId && mongoose.Types.ObjectId.isValid(explicitId)) {
    school = await School.findById(explicitId);
  }
  if (!school) school = await School.findOne({ username: normalizedUsername });
  if (!school && !explicitId) {
    const count = await School.countDocuments({});
    if (count > 1) {
      fail('Multiple School records were found. Set SINGLE_SCHOOL_ID to the ObjectId of the one school this installation should use.');
    }
    if (count === 1) school = await School.findOne({});
  }

  const resolvedName = schoolName || username;

  if (!school) {
    school = new School({
      schoolName: resolvedName,
      adminName: resolvedName,
      accountName: normalizedUsername,
      username: normalizedUsername,
      password,
      role: 'school_admin',
      isPrimaryAdmin: true,
      isVerified: true,
      signUpDate: now,
      signUpTime: now,
      lastLoginDate: now,
      lastLoginTime: now,
      status: 'active',
    });
  } else {
    const conflictingUser = await User.findOne({ school: school._id, username: normalizedUsername });
    if (conflictingUser) {
      fail('A non-admin user already uses that username in the configured school. Choose a different admin username.');
    }
    school.username = normalizedUsername;
    school.accountName = normalizedUsername;
    school.password = password;
    school.role = 'school_admin';
    school.isPrimaryAdmin = true;
    school.isVerified = true;
    school.status = 'active';
    if (schoolName) school.schoolName = schoolName;
    if (!school.schoolName) school.schoolName = resolvedName;
    if (!school.adminName) school.adminName = resolvedName;
  }

  await school.save();

  upsertEnvValue('SINGLE_SCHOOL_ID', String(school._id));
  await reportSchoolData(school._id);

  console.log('Single-school installation configured.');
  console.log(`School ID: ${String(school._id)}`);
  console.log(`Admin username: ${school.username}`);
  console.log('Admin role: school_admin');

  await mongoose.disconnect();
})().catch(async (error) => {
  console.error('SETUP_FAILED', error.message);
  try { await mongoose.disconnect(); } catch {}
  process.exit(1);
});
