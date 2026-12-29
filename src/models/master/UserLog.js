const mongoose = require('mongoose');

// Who added, changed or closed the access of whom, for Settings > User & Role Management. Written
// by the server before the change is made; there is no way to change or delete an entry through the
// API. It says that a password was set or checked, and never what it was.
const S = new mongoose.Schema({
  at: { type: Date, required: true }, action: { type: String, required: true },
  byId: String, byName: String, byEmail: String, ip: String,
  userId: String, userName: String, userLogin: String,
  changes: { type: [{ _id: false, field: String, from: String, to: String }], default: [] },
  state: { type: String, default: 'started' }, // done; stays 'started' when the server stopped in between
});
S.index({ at: -1 });

module.exports = mongoose.model('UserLog', S, 'master_user_log');
