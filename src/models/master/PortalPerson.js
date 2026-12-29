const mongoose = require('mongoose');

// Someone who signs in to Master CRM with the login of an original portal. This is not an account:
// it holds no password and gives no rights. It gives the person a stable id for their own settings
// and read messages, and remembers which portals took their login, so the next sign-in asks those.
const S = new mongoose.Schema({
  key: { type: String, required: true, unique: true }, // their email, or portal and account id without one
  logins: { type: [String], index: true }, // what they type to sign in, in small letters
  name: String,
  email: String,
  links: { type: mongoose.Schema.Types.Mixed, default: {} }, // door → { role, at, id }: took this login
  absent: { type: mongoose.Schema.Types.Mixed, default: {} }, // door → when it did not know this login
  preferences: { type: mongoose.Schema.Types.Mixed, default: {} },
  lastLoginAt: Date,
}, { timestamps: true, minimize: false });

module.exports = mongoose.model('PortalPerson', S, 'master_portal_people');
