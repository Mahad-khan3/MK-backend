console.log('Testing backend...');

try {
  require('dotenv').config();
  console.log('dotenv loaded');
  
  const express = require('express');
  console.log('express loaded');
  
  const mongoose = require('mongoose');
  console.log('mongoose loaded');
  
  const cors = require('cors');
  console.log('cors loaded');
  
  const session = require('express-session');
  console.log('session loaded');
  
  const passport = require('passport');
  console.log('passport loaded');
  
  require('./config/passport');
  console.log('passport config loaded');
  
  console.log('All modules loaded successfully!');
} catch (err) {
  console.error('Error:', err);
  process.exit(1);
}
