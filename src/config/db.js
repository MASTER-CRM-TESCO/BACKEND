const mongoose = require('mongoose');

// Connects to the Master CRM database. It may be shared with other applications, so every
// model names its own prefixed collection (enforced by test/collections.test.js).
// Set MASTER_MONGO_URI in .env. Falls back to a local dev instance.
const connectDB = async (uri) => {
  // Accept MASTER_MONGO_URI (preferred) or a plain MONGO_URI, then fall back to local dev.
  const mongoUri = uri || process.env.MASTER_MONGO_URI || process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/tesco_master_crm';
  try {
    const conn = await mongoose.connect(mongoUri);
    console.log(`[DB] MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);
    return conn;
  } catch (err) {
    console.error(`[DB] connection error: ${err.message}`);
    process.exit(1);
  }
};

module.exports = connectDB;
