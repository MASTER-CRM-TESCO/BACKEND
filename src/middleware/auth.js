const jwt = require('jsonwebtoken');
const User = require('../models/User');

const JWT_SECRET = () => process.env.JWT_SECRET || 'dev-master-crm-secret-change-me';

const signToken = (user) =>
  jwt.sign({ id: user._id }, JWT_SECRET(), { expiresIn: process.env.JWT_EXPIRES_IN || '1d' });

// Verifies "Authorization: Bearer <token>" and attaches req.user.
const protect = async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.split(' ')[1] : null;
    if (!token) {
      return res.status(401).json({ success: false, message: 'Not authenticated. Please login.' });
    }
    const decoded = jwt.verify(token, JWT_SECRET());
    const user = await User.findById(decoded.id);
    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'User no longer exists or is deactivated.' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Session expired or invalid. Please login again.' });
  }
};

// Gate a whole module router: req.user must have access to `moduleId` (or be super admin).
const requireModule = (moduleId) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ success: false, message: 'Not authenticated.' });
  if (!req.user.canAccess(moduleId)) {
    return res.status(403).json({ success: false, message: `No access to the ${moduleId} module.` });
  }
  next();
};

// Gate an endpoint by role within a module: requireRole('sales', 'Sales Head').
const requireRole = (moduleId, ...roles) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ success: false, message: 'Not authenticated.' });
  if (req.user.isSuperAdmin) return next();
  const ok = roles.some((r) => req.user.canAccess(moduleId, r));
  if (!ok) {
    return res.status(403).json({ success: false, message: 'You do not have permission for this action.' });
  }
  next();
};

module.exports = { protect, requireModule, requireRole, signToken };
