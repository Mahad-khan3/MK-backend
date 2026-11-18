const mongoose = require('mongoose');
const app = require('./app');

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

    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => console.log(`Server running on port ${PORT}!`));
  })
  .catch(err => {
    console.error('MongoDB connection error:', err);
    process.exit(1);
  });
