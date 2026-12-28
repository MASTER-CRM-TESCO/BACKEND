const express = require('express');
const router = express.Router();
const { protect, requireModule } = require('../middleware/auth');
const { MODULES } = require('../config/modules');
const { mount, signIn, connected } = require('../portals');

const authRoutes = require('./auth.routes');
const usersRoutes = require('./users.routes');
const teamRoutes = require('./team.routes');
const filesRoutes = require('./files.routes');
const notificationsRoutes = require('./notifications.routes');
const searchRoutes = require('./search.routes');
const overviewRoutes = require('./overview.routes');
const accountsRoutes = require('./accounts.routes');

const moduleRouters = {
  sales: require('./modules/sales.routes'),
  design: require('./modules/design.routes'),
  execution: require('./modules/execution.routes'),
  hrms: require('./modules/hrms.routes'),
  erm: require('./modules/erm.routes'),
  procurement: require('./modules/procurement.routes'),
};

router.get('/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

// Public-ish: the module catalog (names/roles) for building the Master CRM home grid.
router.get('/modules', (req, res) => res.json({ success: true, modules: MODULES, connected: connected() }));

router.use('/auth', authRoutes);
router.use('/users', usersRoutes);
router.use('/team', protect, teamRoutes);
router.get('/files/shared/:id/:key', filesRoutes.shared);
router.use('/files', protect, filesRoutes);
router.use('/notifications', protect, notificationsRoutes);
router.use('/search', protect, searchRoutes);
router.use('/overview', protect, overviewRoutes);
// View Individual Accounts, for the Managing Directors only.
router.use('/accounts', protect, accountsRoutes);
// Opened with its own key instead of a user login; must come before the sales module.
router.use('/sales/leads/intake', require('./intake.routes'));

// Handovers are made in the Sales Portal, which has login accounts of its own.
router.use('/handover', protect, requireModule('sales'), signIn('handover'));

// Each module router is protected (valid JWT) + gated (user has access to that module).
for (const [id, r] of Object.entries(moduleRouters)) {
  router.use(`/${id}`, protect, requireModule(id), ...mount(id), r);
}

module.exports = router;
