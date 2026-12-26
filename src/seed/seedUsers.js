// Creates only the login accounts, without any sample module data.
// Safe to repeat: existing accounts and their passwords are left alone.
// Usage: SEED_PASSWORD=<first password> npm run seed:users
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');

const password = process.env.SEED_PASSWORD || '';
if (password.length < 8 || password === 'tesco123') {
  console.error('[seed] Set SEED_PASSWORD to a new password of at least 8 characters first.');
  process.exit(1);
}

const { seed } = require('./seed');

connectDB()
  .then(seed)
  .then((r) => {
    console.log(`[seed] users: created ${r.created}, already present ${r.skipped}.`);
    return mongoose.connection.close();
  })
  .catch((e) => { console.error('[seed] error:', e.message); process.exit(1); });
