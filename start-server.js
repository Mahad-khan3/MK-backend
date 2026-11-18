const fs = require('fs');
const path = require('path');

const logFile = path.join(__dirname, 'server-log.txt');

// Clear previous log
fs.writeFileSync(logFile, '=== SERVER START ===\n');

// Override console.log to write to file
const originalLog = console.log;
const originalError = console.error;

console.log = function(...args) {
  const message = args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : arg).join(' ');
  fs.appendFileSync(logFile, message + '\n');
  originalLog(...args);
};

console.error = function(...args) {
  const message = args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : arg).join(' ');
  fs.appendFileSync(logFile, 'ERROR: ' + message + '\n');
  originalError(...args);
};

// Now start the server
console.log('Loading server.js...');
require('./server');
