require('dotenv').config();
const sendEmail = require('./utils/sendEmail');

sendEmail({
  email: 'mf7466454@gmail.com',
  subject: 'SchoolCRM OTP Code',
  message: '<h1>Test OTP</h1><p>Your code is: <b>307895</b></p>'
}).then(r => console.log('RESULT:', r)).catch(e => console.error('FAILED:', e));
