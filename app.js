const dns = require('dns');
try { dns.setServers(['8.8.8.8', '8.8.4.4']); } catch (e) {}
const path = require('path');
const fs = require('fs');

try { require('dotenv').config(); } catch (e) {}

try {
  const uploadsDir = path.join(__dirname, 'uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
} catch (e) {}

const express = require('express');
const cors = require('cors');
let compression;
try { compression = require('compression'); } catch (e) {}
const session = require('express-session');
const passport = require('passport');
const app = express();
app.set('trust proxy', true);

if (compression) {
  try { app.use(compression()); } catch (e) {}
}

try {
  require('./config/passport');
} catch (e) {
  // Passport config not available
}

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

app.use(session({
  secret: process.env.JWT_SECRET || 'your-secret-key',
  resave: false,
  saveUninitialized: false,
  cookie: { secure: process.env.NODE_ENV === 'production' }
}));

if (passport) {
  app.use(passport.initialize());
  app.use(passport.session());
}

app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'School ERP Backend is running' });
});

app.use('/api/auth', require('./routes/auth'));
app.use('/api/subscription', require('./routes/subscription'));
app.use('/api/schools', require('./routes/schools'));
app.use('/api/students', require('./routes/students'));
app.use('/api/teachers', require('./routes/teachers'));
app.use('/api/fees', require('./routes/fees'));
app.use('/api/salaries', require('./routes/salaries'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/fees', require('./routes/pdf'));

app.post('/api/contact', async (req, res) => {
  try {
    const { schoolName, issueDescription } = req.body;
    if (!schoolName || !issueDescription) {
      return res.status(400).json({ message: 'All fields are required' });
    }
    const sendEmail = require('./utils/sendEmail');
    await sendEmail({
      email: 'muhammadmahadkhan098@gmail.com',
      subject: `New Contact Form Submission from ${schoolName}`,
      message: `
        <h2>New Contact Form Submission</h2>
        <p><strong>School Name:</strong> ${schoolName}</p>
        <p><strong>Issue Description:</strong> ${issueDescription}</p>
      `
    });
    res.json({ message: 'Message sent successfully' });
  } catch (error) {
    console.error('Contact form error:', error);
    res.status(500).json({ message: 'Failed to send message' });
  }
});

const multer = require('multer');

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ message: 'File too large. Maximum size is 2MB.' });
    }
    return res.status(400).json({ message: 'File upload error: ' + err.message });
  }
  if (err.message && err.message.includes('Only image files')) {
    return res.status(400).json({ message: err.message });
  }
  next(err);
});

module.exports = app;
