const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { protect, signToken } = require('../middleware/auth');
const loginLimiter = require('../middleware/loginLimiter');
const { assertNameFree, renameEverywhere, assertAccount } = require('../lib/accounts');
const { fail } = require('../lib/crud');

// POST /api/auth/login  — Body: { email (or employeeId), password, role? }
// A chosen role must be one the account holds; it never grants anything.
router.post('/login', loginLimiter, async (req, res) => {
  try {
    const { email, password, role } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Please provide email/ID and password.' });
    }
    const identifier = String(email).trim();
    const user = await User.findOne({
      $or: [{ email: identifier.toLowerCase() }, { employeeId: identifier }],
    }).select('+password');

    if (!user || !(await user.comparePassword(password))) {
      return res.status(401).json({ success: false, message: 'Invalid credentials.' });
    }
    if (!user.isActive) {
      return res.status(403).json({ success: false, message: 'Account is deactivated. Contact admin.' });
    }

    if (role && !user.canSignInAs(role)) {
      const held = [...new Set([...user.access.map((g) => g.role), 'ERM'])].join(' or ');
      return res.status(403).json({ success: false, message: `This account does not have the ${String(role).slice(0, 40)} role. Choose ${held} to sign in.` });
    }

    user.lastLoginAt = new Date();
    await user.save({ validateBeforeSave: false });

    const token = signToken(user);
    return res.json({ success: true, message: 'Login successful', token, home: user.homeModule(role), user: user.toSafeJSON() });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ success: false, message: 'Server error during login.' });
  }
});

// POST /api/auth/logout  (stateless JWT — client drops token; hook for audit)
router.post('/logout', protect, (req, res) => {
  return res.json({ success: true, message: 'Logged out successfully.' });
});

// GET /api/auth/me
router.get('/me', protect, (req, res) => {
  return res.json({ success: true, user: req.user.toSafeJSON() });
});

// PATCH /api/auth/profile  — Body: { name?, email?, phone?, designation?, department? }
router.patch('/profile', protect, async (req, res) => {
  try {
    const { name, email, phone, designation, department } = req.body || {};
    assertAccount({ ...(name === undefined ? {} : { name }), ...(email === undefined ? {} : { email }) }, true);
    const old = req.user.name;
    if (typeof name === 'string' && name.trim() && name.trim() !== old) {
      await assertNameFree(name, req.user._id);
      req.user.name = name.trim();
    }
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
router.post('/change-password', protect, async (req, res) => {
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
