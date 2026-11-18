const dns = require('dns');
const fs = require('fs');
const path = require('path');

// Set custom DNS servers to Google's public DNS
dns.setServers(['8.8.8.8', '8.8.4.4']);

const logFile = path.join(__dirname, 'mongo-test-log.txt');

if (fs.existsSync(logFile)) {
  fs.unlinkSync(logFile);
}

function log(message) {
  const timestamp = new Date().toLocaleString();
  const logMessage = `[${timestamp}] ${message}\n`;
  console.log(logMessage.trim());
  fs.appendFileSync(logFile, logMessage);
}

log('Testing MongoDB connection with custom DNS servers...');
require('dotenv').config();
const mongoose = require('mongoose');

log('MONGO_URI: ' + process.env.MONGO_URI);
log('Starting connection...');

mongoose.set('debug', (collectionName, method, query, doc) => {
  log(`Mongoose Debug: ${collectionName}.${method}`);
});

mongoose.connect(process.env.MONGO_URI, {
  serverSelectionTimeoutMS: 30000
})
  .then(() => {
    log('✅ SUCCESS: MongoDB connected!');
    process.exit(0);
  })
  .catch(err => {
    log('❌ FAILURE: MongoDB connection error!');
    log('Error code: ' + err.code);
    log('Error message: ' + err.message);
    log('Error stack: ' + err.stack);
    process.exit(1);
  });
