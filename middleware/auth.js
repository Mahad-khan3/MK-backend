const jwt = require('jsonwebtoken');
const School = require('../models/School');
const User = require('../models/User');
const { accountInConfiguredSchool } = require('../utils/singleSchool');

const schoolCache = new Map();
const CACHE_TTL = Number(process.env.AUTH_CACHE_TTL_MS) || 10000;

const invalidateSchoolCache = (schoolId) => {
  if (!schoolId) return;
  schoolCache.delete(`school:${schoolId}`);
};

const setRequestAccount = (req, account, accountType) => {
  req.account = account;
  req.accountType = accountType;
  req.user = account;
  req.role = accountType === 'school' ? 'school_admin' : account.role;
  req.schoolId = accountType === 'school' ? account._id : account.school;
};

const protect = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !/^Bearer\s+\S+/i.test(authHeader)) {
    return res.status(401).json({ message: 'Not authorized, no token' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.role === 'superadmin') {
      return res.status(401).json({ message: 'Super Admin tokens are no longer supported' });
    }

    const isSchoolToken = decoded.accountType === 'school' || decoded.role === 'school_admin';
    if (isSchoolToken) {
      const cacheKey = `school:${decoded.id}`;
      const cached = schoolCache.get(cacheKey);
      let school;

      if (cached && Date.now() - cached.time < CACHE_TTL) {
        school = cached.school;
      } else {
        school = await School.findById(decoded.id).select('-password -logo -profilePicture');
        if (!school) {
          return res.status(401).json({ message: 'School account not found' });
        }
        schoolCache.set(cacheKey, { school, time: Date.now() });
      }

      if (['suspended', 'expired'].includes(String(school.status || '').toLowerCase())) {
        return res.status(403).json({ message: 'This school account is not active' });
      }
      if (Number(decoded.tokenVersion || 0) !== Number(school.tokenVersion || 0)) {
        return res.status(401).json({ message: 'Session has been revoked. Please login again.' });
      }
      if (!(await accountInConfiguredSchool(school, 'school'))) {
        return res.status(403).json({ message: 'This installation is configured for a single school only' });
      }
      setRequestAccount(req, school, 'school');
      return next();
    }

    const user = await User.findById(decoded.id).select('-password');
    if (!user) {
      return res.status(401).json({ message: 'Account not found' });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ message: 'This account is not active' });
    }
    if (Number(decoded.tokenVersion || 0) !== Number(user.tokenVersion || 0)) {
      return res.status(401).json({ message: 'Session has been revoked. Please login again.' });
    }
    if (!(await accountInConfiguredSchool(user, 'user'))) {
      return res.status(403).json({ message: 'This account does not belong to the configured school' });
    }
    setRequestAccount(req, user, 'user');
    return next();
  } catch (error) {
    console.error(error);
    return res.status(401).json({ message: 'Not authorized, token failed' });
  }
};

const requireAdmin = (req, res, next) => {
  if (req.accountType !== 'school' || req.role !== 'school_admin') {
    return res.status(403).json({ message: 'School Admin access required' });
  }
  return next();
};

const requireRole = (...roles) => (req, res, next) => {
  if (!req.role || !roles.includes(req.role)) {
    return res.status(403).json({ message: 'Not authorized for this role' });
  }
  return next();
};

const requireSchoolAccess = requireAdmin;

module.exports = { protect, requireAdmin, requireRole, requireSchoolAccess, invalidateSchoolCache };
