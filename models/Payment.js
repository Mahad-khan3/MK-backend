const mongoose = require('mongoose');

const PaymentSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  plan: { 
    type: String, 
    enum: ['basic', 'advanced', 'premium'], 
    required: true 
  },
  amount: { type: Number, required: true },
  transactionId: { type: String, required: true },
  screenshot: { type: String },
  paymentStatus: { 
    type: String, 
    enum: ['pending', 'approved', 'rejected'], 
    default: 'pending' 
  },
  rejectionReason: { type: String },
  paymentDate: { type: Date, default: Date.now },
  paymentTime: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now }
});

PaymentSchema.index({ school: 1 });
PaymentSchema.index({ school: 1, paymentStatus: 1 });

module.exports = mongoose.model('Payment', PaymentSchema);
