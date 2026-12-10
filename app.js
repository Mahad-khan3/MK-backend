const dns = require('dns');
try { dns.setServers(['8.8.8.8', '8.8.4.4']); } catch (e) {}
const crypto = require('crypto');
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
const { escapeHtml } = require('./utils/http');
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');

if (compression) {
  try { app.use(compression()); } catch (e) {}
}

try {
  require('./config/passport');
} catch (e) {
  // Passport config not available
}

const allowedOrigins = (process.env.CLIENT_URL || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const corsOptions = process.env.NODE_ENV === 'production' && allowedOrigins.length
  ? {
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
        return callback(new Error('Not allowed by CORS'));
      },
      credentials: true,
      exposedHeaders: ['X-Total-Count', 'X-Page', 'X-Limit', 'X-Total-Pages'],
    }
  : { origin: true, credentials: true, exposedHeaders: ['X-Total-Count', 'X-Page', 'X-Limit', 'X-Total-Pages'] };

app.use(cors(corsOptions));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

app.use(session({
  secret: process.env.SESSION_SECRET || process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { secure: process.env.NODE_ENV === 'production', httpOnly: true, sameSite: 'lax' }
}));

if (passport) {
  app.use(passport.initialize());
  app.use(passport.session());
}

app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'School ERP Backend is running' });
});

app.use('/api/auth', require('./routes/auth'));
app.use('/api/account', require('./routes/account'));
app.use('/api/users', require('./routes/users'));
app.use('/api/students', require('./routes/students'));
app.use('/api/academics', require('./routes/academics'));
app.use('/api/online-tests', require('./routes/onlineTests'));
app.use('/api/appraisals', require('./routes/appraisals'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/backups', require('./routes/backups'));
app.use('/api/inquiries', require('./routes/inquiries'));
app.use('/api/teachers', require('./routes/teachers'));
app.use('/api/timetable', require('./routes/timetable'));
app.use('/api/fees', require('./routes/fees'));
app.use('/api/invoices', require('./routes/invoices'));
app.use('/api/finance', require('./routes/finance'));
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
      email: process.env.CONTACT_EMAIL || 'muhammadmahadkhan098@gmail.com',
      subject: `New Contact Form Submission from ${escapeHtml(schoolName)}`,
      message: `
        <h2>New Contact Form Submission</h2>
        <p><strong>School Name:</strong> ${escapeHtml(schoolName)}</p>
        <p><strong>Issue Description:</strong> ${escapeHtml(issueDescription)}</p>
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
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Invalid JSON payload' });
  }
  console.error(err);
  if (process.env.NODE_ENV === 'production') {
    return res.status(err.status || 500).json({ message: err.status ? err.message : 'Server error' });
  }
  return res.status(err.status || 500).json({ message: err.message || 'Server error' });
});

module.exports = app;
