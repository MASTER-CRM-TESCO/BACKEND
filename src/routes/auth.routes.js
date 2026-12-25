const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { protect, signToken } = require('../middleware/auth');

// POST /api/auth/login  — Body: { email (or employeeId), password }
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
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

    user.lastLoginAt = new Date();
    await user.save({ validateBeforeSave: false });

    const token = signToken(user);
    return res.json({ success: true, message: 'Login successful', token, user: user.toSafeJSON() });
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

// PATCH /api/auth/profile  — Body: { name?, phone?, designation?, department? }
router.patch('/profile', protect, async (req, res) => {
  try {
    const { name, phone, designation, department } = req.body || {};
    if (typeof name === 'string' && name.trim()) req.user.name = name.trim();
    if (typeof phone === 'string') req.user.phone = phone.trim();
    if (typeof designation === 'string') req.user.designation = designation.trim();
    if (typeof department === 'string') req.user.department = department.trim();
    await req.user.save();
    return res.json({ success: true, user: req.user.toSafeJSON() });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/auth/change-password  — Body: { currentPassword, newPassword }
router.post('/change-password', protect, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Both current and new password are required.' });
    }
    if (String(newPassword).length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters.' });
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
