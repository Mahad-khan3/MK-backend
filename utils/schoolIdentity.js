const ROLE = 'school_admin';

const ensureSchoolIdentity = async (school) => {
  if (!school) return false;
  const accountName = String(school.username || school.accountName || '').trim().toLowerCase();
  let changed = false;

  if (accountName) {
    if (String(school.accountName || '').toLowerCase() !== accountName) {
      school.accountName = accountName;
      changed = true;
    }
    if (!String(school.schoolName || '').trim()) {
      school.schoolName = accountName;
      changed = true;
    }
    if (!String(school.adminName || '').trim()) {
      school.adminName = accountName;
      changed = true;
    }
  }
  if (String(school.role || '') !== ROLE) {
    school.role = ROLE;
    changed = true;
  }
  if (school.isPrimaryAdmin !== true) {
    school.isPrimaryAdmin = true;
    changed = true;
  }

  if (changed) await school.save();
  return changed;
};

module.exports = { ensureSchoolIdentity };
