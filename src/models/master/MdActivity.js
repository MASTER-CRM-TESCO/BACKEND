const mongoose = require('mongoose');

// Everything a Managing Director changes through Master CRM, under the MD's own Master account,
// whichever portal the change goes to. Written by the server only; there is no way to change or
// delete a record through the API. What was typed is not kept, as it can hold passwords.
const S = new mongoose.Schema({
  userId: { type: String, required: true }, name: String, email: String,
  module: String, method: { type: String, required: true }, path: { type: String, required: true },
  at: { type: Date, required: true },
  status: Number, // the server's answer; missing when it stopped before answering
  ip: String,
});
S.index({ at: -1 });

module.exports = mongoose.model('MdActivity', S, 'master_md_activity');
