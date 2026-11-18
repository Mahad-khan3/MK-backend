const mongoose = require('mongoose');

const SettingsSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  schoolName: { type: String },
  logo: { type: String },
  address: { type: String },
  phone: { type: String },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Settings', SettingsSchema);
