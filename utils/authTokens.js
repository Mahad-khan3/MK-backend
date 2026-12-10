const jwt = require('jsonwebtoken');

const REFRESH_COOKIE = 'school_erp_refresh';
const REFRESH_MAX_AGE = 365 * 24 * 60 * 60 * 1000;

const accessSecret = () => process.env.JWT_SECRET || 'school-erp-access-secret';
const refreshSecret = () => process.env.REFRESH_TOKEN_SECRET || `${accessSecret()}:refresh`;

const tokenPayload = (account, accountType, type) => ({
  id: account._id,
  role: accountType === 'school' ? 'school_admin' : account.role,
  accountType,
  tokenVersion: Number(account.tokenVersion || 0),
  type,
});

const signAccessToken = (account, accountType) => jwt.sign(
  tokenPayload(account, accountType, 'access'),
  accessSecret(),
  { expiresIn: '1d' },
);

const signRefreshToken = (account, accountType) => jwt.sign(
  tokenPayload(account, accountType, 'refresh'),
  refreshSecret(),
  { expiresIn: '365d' },
);

const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/api/auth',
  maxAge: REFRESH_MAX_AGE,
});

const setRefreshCookie = (res, account, accountType) => {
  res.cookie(REFRESH_COOKIE, signRefreshToken(account, accountType), cookieOptions());
};

const clearRefreshCookie = (res) => {
  const { maxAge, ...options } = cookieOptions();
  res.clearCookie(REFRESH_COOKIE, options);
};

const readRefreshCookie = (req) => {
  const header = String(req.headers.cookie || '');
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (decodeURIComponent(part.slice(0, separator).trim()) === REFRESH_COOKIE) {
      return decodeURIComponent(part.slice(separator + 1).trim());
    }
  }
  return '';
};

const verifyRefreshToken = (token) => {
  const payload = jwt.verify(token, refreshSecret());
  if (payload?.type !== 'refresh') throw new Error('Invalid refresh token');
  return payload;
};

module.exports = {
  REFRESH_COOKIE,
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
  signAccessToken,
  verifyRefreshToken,
};
