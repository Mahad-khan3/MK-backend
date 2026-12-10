const mongoose = require('mongoose');
const app = require('./app');
const { MONTHS } = require('./utils/http');
const { generateMonthlyInvoices } = require('./services/invoiceService');
const { processAllSchoolNotifications } = require('./services/notificationProcessor');
const { ensureIndexes } = require('./config/db');

function nextDailyRun() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 5, 0, 0);
  return Math.max(next.getTime() - now.getTime(), 60_000);
}

async function autoGenerateMonthlyFees() {
  try {
    const School = require('./models/School');
    const now = new Date();
    const schools = await School.find({ 'feeConfig.autoGenerate': { $ne: false } }).select('_id');
    for (const school of schools) {
      await generateMonthlyInvoices({
        schoolId: school._id,
        month: MONTHS[now.getMonth()],
        year: now.getFullYear(),
      });
    }
    console.log(`Monthly fee generation checked for ${schools.length} school(s)`);
  } catch (error) {
    console.error('Monthly fee generation failed:', error.message);
  }
}

function scheduleMonthlyFeeGeneration() {
  setTimeout(autoGenerateMonthlyFees, 30_000);
  setTimeout(() => {
    setInterval(autoGenerateMonthlyFees, 24 * 60 * 60 * 1000);
  }, nextDailyRun());
}

function scheduleNotificationProcessing() {
  setTimeout(() => {
    processAllSchoolNotifications().catch((error) => {
      console.error('Notification processing failed:', error.message);
    });
    setInterval(() => {
      processAllSchoolNotifications().catch((error) => {
        console.error('Notification processing failed:', error.message);
      });
    }, 24 * 60 * 60 * 1000);
  }, 45_000);
}

mongoose.connect(process.env.MONGO_URI)
  .then(async () => {
    console.log('MongoDB connected!');

    // Drop stale unique index on receiptNumber if it exists
    try {
      const SalaryHistory = require('./models/SalaryHistory');
      const indexes = await SalaryHistory.collection.indexes();
      const receiptIndex = indexes.find(i => i.key.receiptNumber === 1 && i.unique);
      if (receiptIndex) {
        await SalaryHistory.collection.dropIndex(receiptIndex.name);
        console.log('Dropped old unique index on SalaryHistory receiptNumber');
      }
    } catch (e) {
      // index may not exist, ignore
    }

    try {
      const FeeHistory = require('./models/FeeHistory');
      const indexes = await FeeHistory.collection.indexes();
      const receiptIndex = indexes.find(i => i.key.receiptNumber === 1 && i.unique);
      if (receiptIndex) {
        await FeeHistory.collection.dropIndex(receiptIndex.name);
        console.log('Dropped old unique index on FeeHistory receiptNumber');
      }
    } catch (e) {
      // index may not exist, ignore
    }

    try {
      const School = require('./models/School');
      const indexes = await School.collection.indexes();
      const emailIndex = indexes.find(i => i.key.email === 1 && i.unique);
      if (emailIndex && !emailIndex.sparse) {
        await School.collection.dropIndex(emailIndex.name);
        console.log('Dropped old unique index on School email');
      }
      await School.collection.createIndex({ email: 1 }, { unique: true, sparse: true });
    } catch (e) {
      console.error('School email index setup warning:', e.message);
    }

    try {
      await Promise.all([
        require('./models/Invoice').syncIndexes(),
        require('./models/FeePayment').syncIndexes(),
        require('./models/Receipt').syncIndexes(),
      ]);
    } catch (e) {
      console.error('Invoice index setup warning:', e.message);
    }

    ensureIndexes();

    if (process.env.DISABLE_FEE_SCHEDULER !== 'true') {
      scheduleMonthlyFeeGeneration();
    }

    if (process.env.DISABLE_NOTIFICATION_SCHEDULER !== 'true') {
      scheduleNotificationProcessing();
    }

    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => console.log(`Server running on port ${PORT}!`));
  })
  .catch(err => {
    console.error('MongoDB connection error:', err);
    process.exit(1);
  });
