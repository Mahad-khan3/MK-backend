const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const multer = require('multer');
const School = require('../models/School');
const Subscription = require('../models/Subscription');
const Payment = require('../models/Payment');
const { protect } = require('../middleware/auth');

// Subscription plans configuration
const PLANS = {
  basic: { price: 6000, durationMonths: 1, name: 'Basic Plan' },
  advanced: { price: 30000, durationMonths: 6, name: 'Advanced Plan' },
  premium: { price: 68000, durationMonths: 12, name: 'Premium Plan' }
};

// Configure multer for payment screenshot upload (memory storage for base64 in MongoDB)
const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = /jpeg|jpg|png|gif|webp/;
    const ext = allowed.test(require('path').extname(file.originalname).toLowerCase());
    const mime = allowed.test(file.mimetype);
    if (ext && mime) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (png, jpg, jpeg, gif, webp) are allowed'));
    }
  }
});

// Get payment plans (public)
router.get('/plans', (req, res) => {
  res.json({ plans: PLANS });
});

// Submit payment request
router.post('/payment', protect, (req, res, next) => {
  upload.single('screenshot')(req, res, (err) => {
    if (err) {
      console.error('Multer error:', err.message);
      return res.status(400).json({ message: err.message || 'File upload failed' });
    }
    next();
  });
}, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Super admin cannot make payments' });
    }

    const { plan, transactionId } = req.body;
    
    if (!plan || !transactionId) {
      return res.status(400).json({ message: 'Plan and transaction ID are required' });
    }
    
    if (!PLANS[plan]) {
      return res.status(400).json({ message: 'Invalid plan selected' });
    }

    const now = new Date();
    let screenshotBase64 = null;
    if (req.file) {
      screenshotBase64 = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
    }
    const payment = await Payment.create({
      school: req.user._id,
      plan: plan,
      amount: PLANS[plan].price,
      transactionId: transactionId,
      screenshot: screenshotBase64,
      paymentDate: now,
      paymentTime: now
    });

    res.status(201).json({
      message: 'Payment request submitted successfully',
      payment
    });
  } catch (error) {
    console.error('Payment request error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get payment history for a school
router.get('/payments/history', protect, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Super admin cannot access this' });
    }

    const payments = await Payment.find({ school: req.user._id }).sort({ createdAt: -1 });
    
    res.json({ payments });
  } catch (error) {
    console.error('Payment history error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Check pending payment
router.get('/payment/pending', protect, async (req, res) => {
  try {
    if (req.user.role === 'superadmin') {
      return res.status(403).json({ message: 'Super admin cannot access this' });
    }

    const pendingPayment = await Payment.findOne({ 
      school: req.user._id, 
      paymentStatus: 'pending' 
    });
    
    res.json({ pendingPayment });
  } catch (error) {
    console.error('Pending payment check error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// --- SUPER ADMIN ROUTES ---

// Get all schools with subscription info
router.get('/admin/schools', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const schools = await School.find().populate('subscription').sort({ createdAt: -1 });
    
    const schoolsWithStats = schools.map(school => {
      const now = new Date();
      let remainingTime = 0;
      let status = school.status || 'trial';
      
      // Ensure default fields exist
      const schoolObj = school.toObject();
      schoolObj.signUpDate = schoolObj.signUpDate || schoolObj.createdAt;
      schoolObj.signUpTime = schoolObj.signUpTime || schoolObj.createdAt;
      schoolObj.lastLoginDate = schoolObj.lastLoginDate || schoolObj.createdAt;
      schoolObj.lastLoginTime = schoolObj.lastLoginTime || schoolObj.createdAt;
      
      if (school.subscription) {
        if (school.subscription.plan === 'trial') {
          remainingTime = Math.max(0, (school.subscription.trialEndDate || new Date(now.getTime() + 3*24*60*60*1000)) - now);
          if (now > (school.subscription.trialEndDate || new Date()) && school.status !== 'suspended') {
            status = 'expired';
          }
        } else {
          remainingTime = school.subscription.subscriptionEndDate ? 
            Math.max(0, school.subscription.subscriptionEndDate - now) : 0;
          if (school.subscription.subscriptionEndDate && 
              now > school.subscription.subscriptionEndDate && 
              school.status !== 'suspended') {
            status = 'expired';
          }
        }
      }
      
      return {
        ...schoolObj,
        remainingTime,
        calculatedStatus: status
      };
    });

    res.json({ schools: schoolsWithStats });
  } catch (error) {
    console.error('Get schools error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get all payment requests
router.get('/admin/payments', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const payments = await Payment.find()
      .populate('school', 'schoolName adminName email')
      .sort({ createdAt: -1 });
    
    const paymentsWithFlags = payments.map(p => {
      const pObj = p.toObject();
      pObj.hasScreenshot = !!(pObj.screenshot && pObj.screenshot.startsWith('data:') && pObj.screenshot.length > 10);
      delete pObj.screenshot;
      return pObj;
    });
    
    res.json({ payments: paymentsWithFlags });
  } catch (error) {
    console.error('Get payments error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get payment screenshot by ID
router.get('/admin/payment/:paymentId/screenshot', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const payment = await Payment.findById(req.params.paymentId).select('screenshot');
    if (!payment) {
      return res.status(404).json({ message: 'Payment not found' });
    }

    if (!payment.screenshot || !payment.screenshot.startsWith('data:')) {
      return res.status(404).json({ message: 'No screenshot available' });
    }

    res.json({ screenshot: payment.screenshot });
  } catch (error) {
    console.error('Get screenshot error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Approve payment
router.post('/admin/payment/:paymentId/approve', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const payment = await Payment.findById(req.params.paymentId).populate('school');
    if (!payment) {
      return res.status(404).json({ message: 'Payment not found' });
    }
    
    if (payment.paymentStatus !== 'pending') {
      return res.status(400).json({ message: 'Payment already processed' });
    }

    // Update payment status
    payment.paymentStatus = 'approved';
    await payment.save();

    // Activate subscription
    const school = payment.school;
    let subscription = await Subscription.findOne({ school: school._id });
    if (!subscription) {
      subscription = new Subscription({ school: school._id });
    }

    const now = new Date();
    const planConfig = PLANS[payment.plan];
    const subscriptionEnd = new Date(now);
    subscriptionEnd.setMonth(subscriptionEnd.getMonth() + planConfig.durationMonths);

    subscription.plan = payment.plan;
    subscription.subscriptionStartDate = now;
    subscription.subscriptionEndDate = subscriptionEnd;
    subscription.isActive = true;
    await subscription.save();

    // Update school status
    school.status = 'active';
    school.subscription = subscription._id;
    await school.save();

    res.json({
      message: 'Payment approved and subscription activated',
      payment,
      subscription
    });
  } catch (error) {
    console.error('Approve payment error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Reject payment
router.post('/admin/payment/:paymentId/reject', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const { reason } = req.body;
    const payment = await Payment.findById(req.params.paymentId);
    if (!payment) {
      return res.status(404).json({ message: 'Payment not found' });
    }
    
    if (payment.paymentStatus !== 'pending') {
      return res.status(400).json({ message: 'Payment already processed' });
    }

    payment.paymentStatus = 'rejected';
    payment.rejectionReason = reason || 'Payment rejected';
    await payment.save();

    res.json({
      message: 'Payment rejected',
      payment
    });
  } catch (error) {
    console.error('Reject payment error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get school details by ID
router.get('/admin/school/:schoolId', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const school = await School.findById(req.params.schoolId).populate('subscription');
    if (!school) {
      return res.status(404).json({ message: 'School not found' });
    }

    // Ensure default fields
    const schoolObj = school.toObject();
    schoolObj.signUpDate = schoolObj.signUpDate || schoolObj.createdAt;
    schoolObj.signUpTime = schoolObj.signUpTime || schoolObj.createdAt;
    schoolObj.lastLoginDate = schoolObj.lastLoginDate || schoolObj.createdAt;
    schoolObj.lastLoginTime = schoolObj.lastLoginTime || schoolObj.createdAt;

    const payments = await Payment.find({ school: school._id }).sort({ createdAt: -1 });

    res.json({ school: schoolObj, payments });
  } catch (error) {
    console.error('Get school details error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Toggle school suspension status
router.post('/admin/school/:schoolId/toggle-suspend', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const school = await School.findById(req.params.schoolId);
    if (!school) {
      return res.status(404).json({ message: 'School not found' });
    }

    if (school.status === 'suspended') {
      // Check what status to revert to
      const subscription = await Subscription.findOne({ school: school._id });
      const now = new Date();
      
      if (subscription) {
        if (subscription.plan === 'trial') {
          school.status = now > subscription.trialEndDate ? 'expired' : 'trial';
        } else {
          school.status = (!subscription.subscriptionEndDate || now > subscription.subscriptionEndDate) ? 
            'expired' : 'active';
        }
      } else {
        school.status = 'trial';
      }
    } else {
      school.status = 'suspended';
    }

    await school.save();

    res.json({
      message: 'School status updated',
      school
    });
  } catch (error) {
    console.error('Toggle suspend error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get dashboard stats
router.get('/admin/stats', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const schools = await School.find().populate('subscription');
    const payments = await Payment.find();

    const now = new Date();
    const stats = {
      totalSchools: schools.length,
      trialSchools: 0,
      activeSchools: 0,
      expiredSchools: 0,
      suspendedSchools: 0,
      pendingPayments: 0,
      approvedPayments: 0,
      rejectedPayments: 0,
      totalRevenue: 0,
      monthlyRevenue: 0,
      recentSchools: [],
      expiringSoonSchools: []
    };

    schools.forEach(school => {
      let calculatedStatus = school.status || 'trial';
      let remainingTime = 0;
      
      if (school.subscription) {
        if (school.subscription.plan === 'trial') {
          remainingTime = Math.max(0, (school.subscription.trialEndDate || new Date(now.getTime() + 3*24*60*60*1000)) - now);
          if (now > (school.subscription.trialEndDate || new Date()) && school.status !== 'suspended') {
            calculatedStatus = 'expired';
          }
        } else {
          remainingTime = school.subscription.subscriptionEndDate ? 
            Math.max(0, school.subscription.subscriptionEndDate - now) : 0;
          if (school.subscription.subscriptionEndDate && 
              now > school.subscription.subscriptionEndDate && 
              school.status !== 'suspended') {
            calculatedStatus = 'expired';
          }
        }
        
        // Check if expiring soon (within 7 days)
        if (remainingTime > 0 && remainingTime < 7 * 24 * 60 * 60 * 1000) {
          stats.expiringSoonSchools.push({
            id: school._id,
            schoolName: school.schoolName || 'Unnamed School',
            remainingTime
          });
        }
      }

      switch (calculatedStatus) {
        case 'trial':
          stats.trialSchools++;
          break;
        case 'active':
          stats.activeSchools++;
          break;
        case 'expired':
          stats.expiredSchools++;
          break;
        case 'suspended':
          stats.suspendedSchools++;
          break;
      }
    });

    payments.forEach(payment => {
      if (payment.paymentStatus === 'pending') stats.pendingPayments++;
      if (payment.paymentStatus === 'approved') {
        stats.approvedPayments++;
        stats.totalRevenue += payment.amount || 0;
        
        // Check if payment was made this month
        const paymentDate = payment.paymentDate || payment.createdAt;
        if (paymentDate) {
          const paymentMonth = paymentDate.getMonth();
          const paymentYear = paymentDate.getFullYear();
          const currentMonth = now.getMonth();
          const currentYear = now.getFullYear();
          if (paymentMonth === currentMonth && paymentYear === currentYear) {
            stats.monthlyRevenue += payment.amount || 0;
          }
        }
      }
      if (payment.paymentStatus === 'rejected') stats.rejectedPayments++;
    });

    // Get 10 most recent schools
    stats.recentSchools = schools
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 10)
      .map(school => ({
        id: school._id,
        schoolName: school.schoolName || 'Unnamed School',
        email: school.email,
        signUpDate: school.signUpDate || school.createdAt
      }));

    stats.expiringSoonSchools.sort((a, b) => a.remainingTime - b.remainingTime);

    res.json({ stats });
  } catch (error) {
    console.error('Get stats error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
