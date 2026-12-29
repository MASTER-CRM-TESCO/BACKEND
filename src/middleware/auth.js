const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const mongoose = require('mongoose');
const EndedSession = require('../models/master/EndedSession');
const mdActivity = require('./mdActivity');
const { ended } = require('../lib/employees');

// Without JWT_SECRET a random key is used, so logins end whenever the server restarts.
// Never fall back to a fixed key: this code is public, and anyone could sign a login with it.
let fallback = '';
const JWT_SECRET = () => {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  if (!fallback) {
    fallback = crypto.randomBytes(48).toString('hex');
    console.warn('[auth] JWT_SECRET is not set. Set it, or everyone is signed out at each restart.');
  }
  return fallback;
};

// `session` is added for people who signed in with the login of a portal (lib/portalLogin.js).
const signToken = (user, session) =>
  jwt.sign({ id: user._id, jti: crypto.randomUUID(), at: Date.now(), ...(session ? { session } : {}) }, JWT_SECRET(), { expiresIn: process.env.JWT_EXPIRES_IN || '1d' });

// Logging out ends the session here too, not only in the browser. (Tests run without a database.)
const stored = () => mongoose.connection.readyState === 1;
const wasEnded = async (jti) => !!jti && stored() && !!(await EndedSession.exists({ _id: jti }));
const endSession = async ({ jti, exp }) => { if (jti && stored()) await EndedSession.updateOne({ _id: jti }, { until: new Date(exp * 1000) }, { upsert: true }); };

// Verifies "Authorization: Bearer <token>" and attaches req.user.
const protect = async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.split(' ')[1] : null;
    if (!token) {
      return res.status(401).json({ success: false, message: 'Not authenticated. Please login.' });
    }
    const decoded = jwt.verify(token, JWT_SECRET());
    if (await wasEnded(decoded.jti)) throw new Error('ended');
    const user = decoded.session ? await require('../lib/portalLogin').userOf({ ...decoded.session, id: decoded.id, at: decoded.at || decoded.iat * 1000 }, req) : await User.findById(decoded.id);
    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'User no longer exists or is deactivated.' });
    }
    // A reset login or changed access ends the sign-ins from before.
    if (!decoded.session && ended(user, decoded.at || decoded.iat * 1000)) throw new Error('ended');
    // A session made with a Master CRM password, by someone whose departments all take the login of
    // their portal: it is not signed in to any of them, so it has to be made again.
    if (!decoded.session && !require('../lib/portalLogin').needsOwnPassword(user)) throw new Error('ended');
    req.user = user;
    req.session = decoded;
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Session expired or invalid. Please login again.' });
  }
  return mdActivity(req, res, next);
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

module.exports = { protect, requireModule, requireRole, signToken, endSession };
