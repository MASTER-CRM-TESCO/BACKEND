const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const { isValidAccess } = require('../config/modules');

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

// POST /api/users  — create a user with module/role grants
router.post('/', protect, superAdminOnly, async (req, res) => {
  try {
    const { name, email, employeeId, password, access = [], phone, designation, department, isSuperAdmin } = req.body || {};
    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: 'name, email and password are required.' });
    }
    for (const g of access) {
      if (!isValidAccess(g.module, g.role)) {
        return res.status(400).json({ success: false, message: `Invalid access grant: ${g.module}/${g.role}` });
      }
    }
    const user = await User.create({ name, email, employeeId, password, access, phone, designation, department, isSuperAdmin: !!isSuperAdmin });
    res.status(201).json({ success: true, user: user.toSafeJSON() });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ success: false, message: 'Email or employee ID already exists.' });
    res.status(500).json({ success: false, message: err.message });
  }
});

// PATCH /api/users/:id  — update profile / access / active state
router.patch('/:id', protect, superAdminOnly, async (req, res) => {
  try {
    const allowed = ['name', 'email', 'employeeId', 'phone', 'designation', 'department', 'access', 'isActive', 'isSuperAdmin'];
    const update = {};
    for (const k of allowed) if (k in req.body) update[k] = req.body[k];
    const user = await User.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });
    res.json({ success: true, user: user.toSafeJSON() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
