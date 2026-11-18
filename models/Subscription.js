const mongoose = require('mongoose');

const SubscriptionSchema = new mongoose.Schema({
  school: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  plan: { 
    type: String, 
    enum: ['trial', 'basic', 'advanced', 'premium'], 
    default: 'trial' 
  },
  trialStartDate: { type: Date, default: Date.now },
  trialEndDate: {
    type: Date,
    default: function() {
      const d = new Date(this.trialStartDate || Date.now());
      d.setDate(d.getDate() + 3);
      return d;
    }
  },
  subscriptionStartDate: { type: Date },
  subscriptionEndDate: { type: Date },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
});

SubscriptionSchema.index({ school: 1 }, { unique: true });

module.exports = mongoose.model('Subscription', SubscriptionSchema);
