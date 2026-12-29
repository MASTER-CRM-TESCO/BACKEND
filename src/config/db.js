const mongoose = require('mongoose');
const { assertOwnCollections } = require('./ownCollections');

// Connects to the Master CRM database. It may be shared with other applications, so every
// model names its own prefixed collection. Anything else stops the start, before connecting.
// Set MASTER_MONGO_URI in .env. Falls back to a local dev instance.
const connectDB = async (uri) => {
  // Accept MASTER_MONGO_URI (preferred) or a plain MONGO_URI, then fall back to local dev.
  const mongoUri = uri || process.env.MASTER_MONGO_URI || process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/tesco_master_crm';
  try {
    assertOwnCollections();
    // A small pool leaves the shared cluster's connections to the other applications.
    const conn = await mongoose.connect(mongoUri, { maxPoolSize: 10 });
    console.log(`[DB] MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);
    await require('../models/User').replaceOldIndex();
    return conn;
  } catch (err) {
    console.error(`[DB] connection error: ${err.message}`);
    process.exit(1);
  }
};

module.exports = connectDB;
