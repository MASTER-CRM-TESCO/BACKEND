const mongoose = require('mongoose');
// In-app notifications for every module. One is for a person (`userName` / `employeeId`),
// for everyone holding one of `roles` in `module`, or both.
const S = new mongoose.Schema({
  module: { type: String, required: true, index: true },
  roles: { type: [String], default: [] }, userName: { type: String, default: '' }, employeeId: { type: String, default: '' },
  type: { type: String, default: 'info' }, title: { type: String, required: true }, message: { type: String, default: '' },
  link: { type: String, default: '' },                 // page to open, e.g. /design/design-requests
  onceKey: { type: String },                           // set on reminders, so each is sent once
  readBy: { type: [String], default: [] },             // user ids
}, { timestamps: true });
S.index({ createdAt: -1 });
S.index({ onceKey: 1 }, { unique: true, partialFilterExpression: { onceKey: { $type: 'string' } } });
module.exports = mongoose.model('MasterNotification', S, 'master_notifications');
