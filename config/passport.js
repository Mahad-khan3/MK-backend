const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const School = require('../models/School');
const Subscription = require('../models/Subscription');

passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL: process.env.GOOGLE_CALLBACK_URL,
  },
  async (accessToken, refreshToken, profile, done) => {
    try {
      // Check if user already exists
      let school = await School.findOne({ 
        $or: [
          { googleId: profile.id },
          { email: profile.emails[0].value }
        ]
      });

      if (!school) {
        // Create new school account
        school = await School.create({
          email: profile.emails[0].value,
          adminName: profile.displayName,
          schoolName: profile.displayName + "'s School", // Default name
          googleId: profile.id,
          googleAccessToken: accessToken,
          googleRefreshToken: refreshToken,
          signUpTimestamp: new Date()
        });

        // Create subscription with 3-day free trial
        const subscription = await Subscription.create({
          school: school._id,
          plan: 'trial'
        });

        school.subscription = subscription._id;
        await school.save();
      } else {
        // Update tokens if needed
        school.googleAccessToken = accessToken;
        if (refreshToken) school.googleRefreshToken = refreshToken;
        await school.save();
      }

      return done(null, school);
    } catch (error) {
      return done(error, null);
    }
  }
));

passport.serializeUser((user, done) => {
  done(null, user.id);
});

passport.deserializeUser(async (id, done) => {
  try {
    const school = await School.findById(id).populate('subscription');
    done(null, school);
  } catch (error) {
    done(error, null);
  }
});

module.exports = passport;
