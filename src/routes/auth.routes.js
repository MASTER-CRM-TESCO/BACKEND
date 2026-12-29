const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { protect, signToken, endSession } = require('../middleware/auth');
const { mainLimiter, addressLimiter } = require('../middleware/loginLimiter');
const portalLogin = require('../lib/portalLogin');
const { assertLoginFree, assertNameFree, renameEverywhere, assertAccount } = require('../lib/accounts');
const { fail, handle, HttpError } = require('../lib/crud');

// POST /api/auth/login  — Body: { email (or employeeId), password, role? }
// Managing Directors have their account in Master CRM. Everyone else uses the login they have in
// their Tesco portal, which decides who they are and what they may open (lib/portalLogin.js).
// `role`, chosen on the login page, must be one that the login has. It decides which dashboard opens
// and grants nothing.
router.post('/login', addressLimiter, mainLimiter, handle(async (req, res) => {
  const { email, password, role } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) throw new HttpError(400, 'Please provide email/ID and password.');
  if (role !== undefined && role !== null && typeof role !== 'string') throw new HttpError(400, 'Please choose a role from the list.');
  const identifier = email.trim();
  const user = await User.findOne({ $or: [{ email: identifier.toLowerCase() }, { employeeId: identifier }, { username: identifier.toLowerCase() }] }).select('+password');
  const right = !!user && await user.comparePassword(password);

  if (user && right && portalLogin.needsOwnPassword(user)) {
    if (!user.isActive) throw new HttpError(403, 'Account is deactivated. Contact admin.');
    if (role && !user.canSignInAs(role)) {
      const held = [...new Set([...user.access.map((g) => g.role), 'ERM'])].join(' or ');
      throw new HttpError(403, `This account does not have the ${String(role).slice(0, 40)} role. Choose ${held} to sign in.`);
    }
    user.lastLoginAt = new Date();
    await user.save({ validateBeforeSave: false });
    return res.json({ success: true, message: 'Login successful', token: signToken(user), home: user.homeModule(role), user: user.toSafeJSON() });
  }
  // The email of a Managing Director opens with that account's own password or not at all, so a
  // portal account made with the same email leads nowhere.
  if (user && user.isSuperAdmin) throw new HttpError(401, 'Invalid credentials.');

  let r;
  try { r = await portalLogin.signIn(identifier, password, user, role || undefined); } catch (e) {
    if (right && [401, 429].includes(e.status)) throw new HttpError(401, `Master CRM now uses your existing portal login. Sign in with your ${portalLogin.portalNames(user)} password.`);
    throw e;
  }
  if (!r) throw new HttpError(401, 'Invalid credentials.');
  const session = { user: r.user, via: r.via, account: r.account, grants: r.grants };
  const me = new portalLogin.PortalUser(r.person, session);
  return res.json({ success: true, message: 'Login successful', token: signToken(me, session), home: me.homeModule(role), user: me.toSafeJSON(), sessions: r.sessions, ...(r.unchecked.length ? { unchecked: r.unchecked } : {}), ...(r.other.length ? { other: r.other } : {}) });
}));

// POST /api/auth/logout  — the token is not accepted afterwards
router.post('/logout', protect, handle(async (req, res) => {
  await endSession(req.session);
  if (req.user.via) portalLogin.leave(req.user, req);
  res.json({ success: true, message: 'Logged out successfully.' });
}));

// GET /api/auth/me
router.get('/me', protect, (req, res) => {
  return res.json({ success: true, user: req.user.toSafeJSON() });
});

// Name, email and password of a portal login are changed in that portal.
const ownAccount = (req, res, next) => (req.user.via ? res.status(403).json({ success: false, message: `Your login belongs to ${req.user.toSafeJSON().viaName}. Change your details and password there.` }) : next());

// PATCH /api/auth/profile  — Body: { name?, email?, phone?, designation?, department? }
router.patch('/profile', protect, ownAccount, async (req, res) => {
  try {
    const { name, email, phone, designation, department } = req.body || {};
    assertAccount({ ...(name === undefined ? {} : { name }), ...(email === undefined ? {} : { email }) }, true);
    const old = req.user.name;
    if (typeof name === 'string' && name.trim() && name.trim() !== old) {
      await assertNameFree(name, req.user._id);
      req.user.name = name.trim();
    }
    if (typeof email === 'string') await assertLoginFree({ email }, req.user._id);
    if (typeof email === 'string') req.user.email = email.trim();
    if (typeof phone === 'string') req.user.phone = phone.trim();
    if (typeof designation === 'string') req.user.designation = designation.trim();
    if (typeof department === 'string') req.user.department = department.trim();
    await req.user.save();
    await renameEverywhere(old, req.user.name);
    return res.json({ success: true, user: req.user.toSafeJSON() });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ success: false, message: 'Another account already uses this email.' });
    return fail(res, err);
  }
});

// Settings belongs to the Managing Directors. Others may only switch the browser alerts, which
// HR does on the settings page of HRMS.
const OPEN_PREFERENCES = ['browserAlerts'];

// PATCH /api/auth/preferences  — Body: { key: true/false or a short text, … }
router.patch('/preferences', protect, async (req, res) => {
  try {
    if (!req.user.isSuperAdmin && Object.keys(req.body || {}).some((k) => !OPEN_PREFERENCES.includes(k))) {
      return res.status(403).json({ success: false, message: 'Only a Managing Director can change settings.' });
    }
    const next = { ...(req.user.preferences || {}) };
    for (const [k, v] of Object.entries(req.body || {})) {
      if (/^[a-zA-Z]{2,40}$/.test(k) && (typeof v === 'boolean' || (typeof v === 'string' && v.length <= 60))) next[k] = v;
    }
    if (Object.keys(next).length > 40) return res.status(400).json({ success: false, message: 'Too many preferences.' });
    req.user.preferences = next;
    await req.user.save();
    return res.json({ success: true, user: req.user.toSafeJSON() });
  } catch (err) {
    return fail(res, err);
  }
});

// POST /api/auth/change-password  — Body: { currentPassword, newPassword }
router.post('/change-password', protect, ownAccount, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Both current and new password are required.' });
    }
    if (String(newPassword).length < 8) {
      return res.status(400).json({ success: false, message: 'New password must be at least 8 characters.' });
    }
    const user = await User.findById(req.user._id).select('+password');
    if (!(await user.comparePassword(currentPassword))) {
      return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
    }
    user.password = newPassword;
    await user.save();
    return res.json({ success: true, message: 'Password changed successfully.' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
