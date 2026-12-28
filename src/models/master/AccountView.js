const mongoose = require('mongoose');

// Who looked at whose account: one record for each time a Managing Director opens an employee's
// account. Written by the server only; there is no way to change or delete one through the API.
const S = new mongoose.Schema({
  viewerId: { type: String, required: true }, viewerName: String, viewerEmail: String,
  module: { type: String, required: true }, source: String,  // 'Master CRM' or the name of the original portal
  accountId: { type: String, required: true }, accountName: String, employeeId: String, role: String,
  startedAt: { type: Date, required: true }, lastAt: { type: Date, required: true }, endedAt: Date,
  pages: { type: [String], default: [] },                    // the kinds of record that were read
  blocked: { type: Number, default: 0 },                     // attempts to change something, all refused
  ip: String,
}, { timestamps: true });
S.index({ module: 1, startedAt: -1 });

module.exports = mongoose.model('AccountView', S, 'master_account_views');
