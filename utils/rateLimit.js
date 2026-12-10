const buckets = new Map();

const clientIp = (req) => String(req.ip || req.connection?.remoteAddress || 'unknown');

const cleanup = (now) => {
  if (buckets.size < 1000) return;
  for (const [key, entry] of buckets.entries()) {
    if (entry.resetAt <= now) buckets.delete(key);
  }
};

const createRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  max = 10,
  keyPrefix = 'rate',
  keyFrom = () => '',
  message = 'Too many attempts. Please try again later.',
} = {}) => (req, res, next) => {
  const now = Date.now();
  const key = `${keyPrefix}:${clientIp(req)}:${String(keyFrom(req) || '').toLowerCase()}`;
  let entry = buckets.get(key);

  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
  }

  entry.count += 1;
  buckets.set(key, entry);
  cleanup(now);

  if (entry.count > max) {
    res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
    return res.status(429).json({ message });
  }

  return next();
};

module.exports = { createRateLimiter };
