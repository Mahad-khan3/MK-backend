const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const School = require('../models/School');

passport.use(new GoogleStrategy({
  clientID: process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  callbackURL: process.env.GOOGLE_CALLBACK_URL,
},
async (accessToken, refreshToken, profile, done) => {
  try {
    const email = profile.emails?.[0]?.value?.toLowerCase();
    let school = await School.findOne({
      $or: [
        { googleId: profile.id },
        ...(email ? [{ email }] : []),
      ],
    });

    if (!school) {
      return done(null, false, { message: 'No primary School Admin account is registered for this Google email.' });
    }

    school.googleId = profile.id;
    school.googleAccessToken = accessToken;
    if (refreshToken) school.googleRefreshToken = refreshToken;
    await school.save();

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
    const school = await School.findById(id);
    done(null, school);
  } catch (error) {
    done(error, null);
  }
});

module.exports = passport;
