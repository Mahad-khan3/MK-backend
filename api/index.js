const mongoose = require('mongoose');
const app = require('../app');
const { ensureIndexes } = require('../config/db');

let cached = global.mongoose;
if (!cached) {
  cached = global.mongoose = { conn: null, promise: null };
}

module.exports = async (req, res) => {
  if (!cached.conn) {
    if (!cached.promise) {
      cached.promise = mongoose.connect(process.env.MONGO_URI).then((m) => m);
    }
    cached.conn = await cached.promise;
    ensureIndexes();
  }
  return app(req, res);
};
