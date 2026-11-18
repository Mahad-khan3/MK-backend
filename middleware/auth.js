const jwt = require('jsonwebtoken');
const School = require('../models/School');
const Subscription = require('../models/Subscription');

const schoolCache = new Map();
const CACHE_TTL = 30000;

const protect = async (req, res, next) => {
  let token;
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      token = req.headers.authorization.split(' ')[1];
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      
      if (decoded.role === 'superadmin') {
        req.user = { role: 'superadmin', id: 'superadmin' };
        next();
      } else {
        const cacheKey = decoded.id;
        const cached = schoolCache.get(cacheKey);
        let school, subscription;

        if (cached && Date.now() - cached.time < CACHE_TTL) {
          school = cached.school;
          subscription = cached.subscription;
        } else {
          school = await School.findById(decoded.id).select('-password');
          if (!school) {
            return res.status(401).json({ message: 'School not found' });
          }
          subscription = await Subscription.findOne({ school: school._id });
          schoolCache.set(cacheKey, { school, subscription, time: Date.now() });
        }
        
        let isSubscriptionActive = true;
        const now = new Date();
        
        if (subscription) {
          if (subscription.plan === 'trial') {
            if (now > subscription.trialEndDate) {
              isSubscriptionActive = false;
              if (school.status !== 'expired') {
                school.status = 'expired';
                await school.save();
                schoolCache.delete(cacheKey);
              }
            }
          } else {
            if (!subscription.subscriptionEndDate || now > subscription.subscriptionEndDate) {
              isSubscriptionActive = false;
              if (school.status !== 'expired') {
                school.status = 'expired';
                await school.save();
                schoolCache.delete(cacheKey);
              }
            }
          }
        }
        
        if (school.status === 'suspended') {
          isSubscriptionActive = false;
        }
        
        req.user = school;
        req.isSubscriptionActive = isSubscriptionActive;
        next();
      }
    } catch (error) {
      console.error(error);
      res.status(401).json({ message: 'Not authorized, token failed' });
    }
  }
  
  if (!token) {
    res.status(401).json({ message: 'Not authorized, no token' });
  }
};

const requireActiveSubscription = (req, res, next) => {
  if (req.user && req.user.role === 'superadmin') {
    return next();
  }
  // Subscription gating disabled: allow all school accounts full portal access.
  next();
};

module.exports = { protect, requireActiveSubscription };

