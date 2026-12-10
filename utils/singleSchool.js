const School = require('../models/School');

let inferredSchoolId = null;

const objectIdString = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value.trim();
  if (value._bsontype) return String(value);
  if (value._id) return objectIdString(value._id);
  return String(value);
};

const envSchoolId = () => String(process.env.SINGLE_SCHOOL_ID || '').trim();

const resetConfiguredSchoolCache = () => {
  inferredSchoolId = null;
};

const configuredSchoolId = async () => {
  const explicit = envSchoolId();
  if (explicit) return explicit;
  if (inferredSchoolId) return inferredSchoolId;

  const rows = await School.find({}).sort({ createdAt: 1, _id: 1 }).limit(1);
  if (!rows.length) return '';
  inferredSchoolId = objectIdString(rows[0]);
  return inferredSchoolId;
};

const isConfiguredSchool = async (schoolOrId) => {
  const configured = await configuredSchoolId();
  if (!configured) return true;
  return objectIdString(schoolOrId) === configured;
};

const accountInConfiguredSchool = async (account, accountType) => {
  if (!account) return false;
  if (accountType === 'school') return isConfiguredSchool(account);
  const configured = await configuredSchoolId();
  if (!configured) return true;
  return objectIdString(account.school) === configured;
};

module.exports = {
  accountInConfiguredSchool,
  configuredSchoolId,
  isConfiguredSchool,
  objectIdString,
  resetConfiguredSchoolCache,
};
