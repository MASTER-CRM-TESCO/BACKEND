const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const { isValidAccess } = require('../config/modules');
const { handle, HttpError } = require('../lib/crud');
const { assertNameFree, renameEverywhere, assertAccount, assertPassword } = require('../lib/accounts');

// Only super admins (MDs) manage the central user directory.
const superAdminOnly = (req, res, next) => {
  if (!req.user.isSuperAdmin) {
    return res.status(403).json({ success: false, message: 'Admin access required.' });
  }
  next();
};

// GET /api/users?module=sales  — list users (optionally filtered by module access)
router.get('/', protect, superAdminOnly, async (req, res) => {
  const { module } = req.query;
  const filter = module ? { 'access.module': module } : {};
  const users = await User.find(filter).sort({ createdAt: -1 });
  res.json({ success: true, users: users.map((u) => u.toSafeJSON()) });
});

const checkAccess = (access) => {
  if (!Array.isArray(access)) throw new HttpError(400, 'access must be a list of module roles.');
  for (const g of access) if (!g || !isValidAccess(g.module, g.role)) throw new HttpError(400, 'Choose a valid module and role.');
};
const taken = (e) => (e.code === 11000 ? new HttpError(409, 'Email or employee ID already exists.') : e);

// POST /api/users  — create a user with module/role grants
router.post('/', protect, superAdminOnly, handle(async (req, res) => {
  const { name, email, employeeId, password, access = [], phone, designation, department, isSuperAdmin } = req.body || {};
  assertAccount({ name, email, phone });
  assertPassword(password);
  checkAccess(access);
  await assertNameFree(name);
  const user = await User.create({ name, email, employeeId: employeeId || undefined, password, access, phone, designation, department, isSuperAdmin: !!isSuperAdmin })
    .catch((e) => { throw taken(e); });
  res.status(201).json({ success: true, user: user.toSafeJSON() });
}));

// PATCH /api/users/:id  — update profile / access / active state
router.patch('/:id', protect, superAdminOnly, handle(async (req, res) => {
  const b = req.body || {};
  const self = String(req.params.id) === String(req.user._id);
  if (self && (b.isActive === false || b.isSuperAdmin === false)) throw new HttpError(400, 'You cannot remove your own access.');
  assertAccount(b, true);
  if ('access' in b) checkAccess(b.access);
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'User not found.');
  const old = user.name;
  if (b.name !== undefined && b.name !== old) await assertNameFree(b.name, user._id);
  for (const k of ['name', 'email', 'phone', 'designation', 'department', 'access', 'isActive', 'isSuperAdmin']) if (k in b) user[k] = b[k];
  if ('employeeId' in b) user.employeeId = b.employeeId || undefined;
  await user.save().catch((e) => { throw taken(e); });
  await renameEverywhere(old, user.name);
  res.json({ success: true, user: user.toSafeJSON() });
}));

// POST /api/users/:id/password  — set a new password for someone
router.post('/:id/password', protect, superAdminOnly, handle(async (req, res) => {
  assertPassword(req.body && req.body.newPassword);
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'User not found.');
  user.password = req.body.newPassword;
  await user.save();
  res.json({ success: true });
}));

module.exports = router;
