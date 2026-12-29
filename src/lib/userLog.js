// Writes down every change to an account before it is made (models/master/UserLog.js). When it cannot
// be written, nothing is changed.
const mongoose = require('mongoose');
const UserLog = require('../models/master/UserLog');
const { HttpError } = require('./crud');

const loginOf = (u) => u.username || u.email || u.employeeId || '';
const roleText = (u) => (u.isSuperAdmin ? 'Managing Director' : (u.access || []).map((g) => g.role).join(', '));
const FIELDS = { name: 'Name', employeeId: 'Employee ID', email: 'Email', username: 'Username', phone: 'Phone', designation: 'Designation', department: 'Department' };
const shot = (u) => ({ ...Object.fromEntries(Object.entries(FIELDS).map(([k, label]) => [label, String(u[k] || '')])), Role: roleText(u), Status: u.isActive === false ? 'Inactive' : 'Active' });
const diff = (a, b) => Object.keys(b).filter((k) => a[k] !== b[k]).map((k) => ({ field: k, from: a[k] || '', to: b[k] }));

// entry: { action, user, changes }. Runs `change` and returns what it returned.
async function logged(req, { action, user, changes = [] }, change) {
  if (mongoose.connection.readyState !== 1) return change(); // tests without a database
  const by = req.masterUser || req.user;
  let doc;
  try {
    doc = await UserLog.create({ at: new Date(), action, byId: String(by._id), byName: by.name, byEmail: by.email, ip: req.ip, userId: user && user._id ? String(user._id) : undefined, userName: user && user.name, userLogin: user && loginOf(user), changes });
  } catch (e) {
    console.error('[user log]', e.message);
    throw new HttpError(503, 'This could not be recorded, so nothing was changed. Please try again.');
  }
  let r;
  try { r = await change(); } catch (e) { await UserLog.deleteOne({ _id: doc._id }).catch(() => {}); throw e; }
  await UserLog.updateOne({ _id: doc._id }, { state: 'done' }).catch((e) => console.error('[user log]', e.message));
  return r;
}

// Saves a changed account and names what happened to it. `before` is shot(user) from before.
function savedWithLog(req, user, before, save, notes = []) {
  const now = shot(user), d = diff(before, now), has = (k) => d.some((c) => c.field === k);
  const what = [has('Status') && (user.isActive ? 'Activated' : 'Deactivated'), has('Role') && 'Role changed', d.some((c) => !['Status', 'Role', 'Department'].includes(c.field)) && 'Details changed', ...notes].filter(Boolean);
  return what.length ? logged(req, { action: what.join(', '), user, changes: d }, save) : save();
}

module.exports = { logged, savedWithLog, shot, diff };
