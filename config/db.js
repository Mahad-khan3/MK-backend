const mongoose = require('mongoose');

let cached = global.mongoose;
if (!cached) {
  cached = global.mongoose = { conn: null, promise: null };
}

async function connectDB() {
  if (cached.conn) {
    return cached.conn;
  }
  if (!cached.promise) {
    cached.promise = mongoose.connect(process.env.MONGO_URI).then((m) => m);
  }
  cached.conn = await cached.promise;
  return cached.conn;
}

function ensureIndexes() {
  if (cached.indexes) return cached.indexes;
  cached.indexes = Promise.all(
    mongoose.modelNames().map((name) => mongoose.model(name).syncIndexes().catch((error) => {
      console.error(`Index sync warning for ${name}:`, error.message);
    }))
  ).then(() => true).catch((error) => {
    console.error('Index sync warning:', error.message);
    cached.indexes = null;
    return false;
  });
  return cached.indexes;
}

module.exports = connectDB;
module.exports.ensureIndexes = ensureIndexes;
