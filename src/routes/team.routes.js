// Team & Logins: a department head manages the login accounts of their own department.
const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { MODULES } = require('../config/modules');
const { handle, HttpError } = require('../lib/crud');
const { holds } = require('../lib/access');
const { linked, portals, linkFor, within } = require('../portals/core');
const { assertNameFree, renameEverywhere, assertAccount, assertPassword, assertLoginFree } = require('../lib/accounts');
const { logged, savedWithLog, shot, diff } = require('../lib/userLog');

// Procurement and HRMS logins are created by the MD: in the original portals neither an
// Accounts Manager nor HR can create logins.
const HEADS = {
  sales: ['Sales Head'], design: ['Design Head'], execution: ['Execution Head'],
  procurement: [], hrms: [], erm: [],
};

const view = (moduleId) => (u) => ({
  _id: u._id, name: u.name, email: u.email, employeeId: u.employeeId || '', phone: u.phone || '',
  designation: u.designation || '', isActive: u.isActive, lastLoginAt: u.lastLoginAt || null, passwordSetAt: u.passwordSetAt || null, createdAt: u.createdAt,
  role: u.isSuperAdmin ? 'Managing Director' : (u.access.find((g) => g.module === moduleId) || {}).role,
});

router.param('module', (req, res, next, id) => {
  if (!MODULES[id]) return res.status(404).json({ success: false, message: 'Unknown module.' });
  if (!req.user.canAccess(id)) return res.status(403).json({ success: false, message: `No access to the ${id} module.` });
  next();
});

// A connected module uses the login accounts of its original portal: the people, roles and
// passwords are the ones they already have there.
const remote = (fn) => (req, res, next) => {
  const m = req.params.module;
  if (!linked(m) || !portals[m].team) return next();
  return handle(async () => {
    const L = await linkFor(req, m);
    if (!L) throw portals[m].api.ended();
    const out = await within(L, () => fn(L, portals[m].team, req));
    res.status(req.method === 'POST' && !req.params.id ? 201 : 200).json({ success: true, data: out });
  })(req, res);
};
const remoteHead = (L, t) => { if (!t.head(L)) throw new HttpError(403, 'Only the department head can manage accounts.'); };
const remoteUser = async (L, t, id) => {
  remoteHead(L, t);
  const u = (await t.list(L)).find((x) => x._id === id);
  if (!u) throw new HttpError(404, 'Account not found.');
  return u;
};
router.get('/:module/names', remote(async (L, t, req) => (await (t.names || t.list)(L)).filter((u) => u.isActive !== false && (!req.query.role || u.role === req.query.role))
  .map(({ _id, name, role, designation, employeeId }) => ({ _id, name, role, designation, employeeId })).sort((a, b) => a.name.localeCompare(b.name))));
router.get('/:module', remote((L, t) => { remoteHead(L, t); return t.list(L); }));
router.post('/:module', remote((L, t, req) => {
  remoteHead(L, t);
  const b = req.body || {};
  assertAccount(b); assertRole(req.params.module, b.role); assertPassword(b.password);
  return t.create(L, b);
}));
router.patch('/:module/:id', remote(async (L, t, req) => {
  const u = await remoteUser(L, t, req.params.id), b = req.body || {}, self = u._id === L.session.id;
  assertAccount(b, true);
  if (b.role !== undefined) assertRole(req.params.module, b.role);
  if (self && b.role !== undefined && b.role !== u.role) throw new HttpError(400, 'You cannot change your own role.');
  if (self && b.isActive === false) throw new HttpError(400, 'You cannot deactivate your own account.');
  return t.update(L, u, b);
}));
router.post('/:module/:id/password', remote(async (L, t, req) => {
  const u = await remoteUser(L, t, req.params.id);
  assertPassword(req.body && req.body.newPassword);
  await t.password(L, u, req.body.newPassword);
  return null;
}));
router.delete('/:module/:id', remote(async (L, t, req) => {
  const u = await remoteUser(L, t, req.params.id);
  if (u._id === L.session.id) throw new HttpError(400, 'You cannot delete your own account.');
  await t.remove(L, u);
  return null;
}));

// Names for "assign to" lists; open to everyone in the module.
router.get('/:module/names', handle(async (req, res) => {
  const { module: m } = req.params;
  const users = await User.find({ 'access.module': m, isActive: true }).sort({ name: 1 });
  const data = users.map(view(m)).map(({ _id, name, role, designation, employeeId }) => ({ _id, name, role, designation, employeeId }));
  res.json({ success: true, data: req.query.role ? data.filter((u) => u.role === req.query.role) : data });
}));

const headOnly = (req) => {
  if (!holds(req.user, req.params.module, ...HEADS[req.params.module])) throw new HttpError(403, 'Only the department head can manage accounts.');
};

router.get('/:module', handle(async (req, res) => {
  headOnly(req);
  const users = await User.find({ 'access.module': req.params.module }).sort({ createdAt: -1 });
  res.json({ success: true, data: users.map(view(req.params.module)) });
}));

function assertRole(moduleId, role) {
  if (!MODULES[moduleId].roles.includes(role)) throw new HttpError(400, `Choose a role: ${MODULES[moduleId].roles.join(', ')}.`);
}

router.post('/:module', handle(async (req, res) => {
  headOnly(req);
  const { module: m } = req.params;
  const { name, email, employeeId, phone, designation, role, password, isActive } = req.body || {};
  assertAccount({ name, email, phone });
  assertRole(m, role);
  assertPassword(password);
  await assertNameFree(name);
  await assertLoginFree({ email, employeeId });
  try {
    const user = new User({
      name, email, employeeId: String(employeeId || '').trim() || undefined, phone, designation: designation || role,
      department: MODULES[m].name.replace(/ CRM$/, ''), password, access: [{ module: m, role }], isActive: isActive !== false,
    });
    await logged(req, { action: 'Employee added', user, changes: diff({}, shot(user)).filter((c) => c.to) }, () => user.save());
    res.status(201).json({ success: true, data: view(m)(user) });
  } catch (e) {
    if (e.code === 11000) throw new HttpError(409, 'An account with this email or employee ID already exists.');
    throw e;
  }
}));

// A head may only change accounts that belong to their department alone. Someone who also
// works elsewhere (or an MD) is managed by the MD, so no head can take over other access.
async function load(req) {
  headOnly(req);
  const user = await User.findOne({ _id: req.params.id, 'access.module': req.params.module });
  if (!user) throw new HttpError(404, 'Account not found.');
  const outside = user.isSuperAdmin || user.access.some((g) => g.module !== req.params.module && g.module !== 'erm');
  if (outside && !req.user.isSuperAdmin) throw new HttpError(403, 'This person also has access to other modules. Ask a Managing Director to change the account.');
  return user;
}

router.patch('/:module/:id', handle(async (req, res) => {
  const user = await load(req);
  const { module: m } = req.params;
  const b = req.body || {};
  assertAccount(b, true);
  const self = String(user._id) === String(req.user._id);
  const old = user.name, before = shot(user);
  await assertLoginFree({ email: b.email, employeeId: b.employeeId }, user._id);
  if (b.name !== undefined && b.name.trim() !== old) { await assertNameFree(b.name, user._id); user.name = b.name.trim(); }
  if (b.email !== undefined) user.email = b.email;
  if (b.phone !== undefined) user.phone = b.phone;
  if (b.designation !== undefined) user.designation = b.designation;
  if (b.employeeId !== undefined) user.employeeId = String(b.employeeId).trim() || undefined;
  if (b.role !== undefined) {
    assertRole(m, b.role);
    if (self && !user.access.some((g) => g.module === m && g.role === b.role)) throw new HttpError(400, 'You cannot change your own role.');
    user.access = [...user.access.filter((g) => g.module !== m), { module: m, role: b.role }];
  }
  if (b.isActive !== undefined) {
    if (self && !b.isActive) throw new HttpError(400, 'You cannot deactivate your own account.');
    user.isActive = !!b.isActive;
  }
  try { await savedWithLog(req, user, before, () => user.save()); } catch (e) {
    if (e.code === 11000) throw new HttpError(409, 'Another account already uses this email or employee ID.');
    throw e;
  }
  await renameEverywhere(old, user.name);
  res.json({ success: true, data: view(m)(user) });
}));

router.post('/:module/:id/password', handle(async (req, res) => {
  const user = await load(req);
  assertPassword(req.body && req.body.newPassword);
  user.password = req.body.newPassword;
  await logged(req, { action: 'Password reset', user }, () => user.save());
  res.json({ success: true });
}));

router.delete('/:module/:id', handle(async (req, res) => {
  const user = await load(req);
  if (String(user._id) === String(req.user._id)) throw new HttpError(400, 'You cannot delete your own account.');
  await logged(req, { action: 'Employee deleted', user }, () => User.findByIdAndDelete(user._id));
  res.json({ success: true });
}));

module.exports = router;
