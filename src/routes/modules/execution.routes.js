const express = require('express');
const router = express.Router();
const Project = require('../../models/execution/Project');
const Handover = require('../../models/execution/Handover');
const Material = require('../../models/execution/MaterialRequest');
const DailyReport = require('../../models/execution/DailyReport');
const Engineer = require('../../models/execution/Engineer');
const { nextId } = require('../../models/sales/Counter');

// Execution Team members see only their own sites/updates; Head/MD see everything.
function isTeamOnly(user) {
  if (user.isSuperAdmin) return false;
  const roles = user.rolesIn('execution');
  return roles.includes('Execution Team') && !roles.includes('Execution Head');
}
function scope(req, field = 'engineerName') { return isTeamOnly(req.user) ? { [field]: req.user.name } : {}; }

router.get('/context', (req, res) => res.json({ success: true, module: 'execution', roles: req.user.rolesIn('execution'), isSuperAdmin: req.user.isSuperAdmin }));
router.get('/health', (req, res) => res.json({ success: true, module: 'execution', status: 'ok' }));

function crud(path, Model, opts = {}) {
  const { idPrefix, idStart, idField = 'id', scopeField = 'engineerName' } = opts;
  router.get(`/${path}`, async (req, res) => {
    try { res.json({ success: true, data: await Model.find(scope(req, scopeField)).sort({ createdAt: -1 }).limit(1000) }); }
    catch (e) { res.status(500).json({ success: false, message: e.message }); }
  });
  router.post(`/${path}`, async (req, res) => {
    try {
      const body = { ...req.body };
      if (idPrefix && !body[idField]) body[idField] = await nextId(`exec_${path}`, idPrefix, idStart);
      if (isTeamOnly(req.user) && !body[scopeField]) body[scopeField] = req.user.name;
      res.status(201).json({ success: true, data: await Model.create(body) });
    } catch (e) { res.status(e.code === 11000 ? 409 : 400).json({ success: false, message: e.message }); }
  });
  router.patch(`/${path}/:id`, async (req, res) => {
    try {
      const doc = await Model.findOneAndUpdate({ [idField]: req.params.id }, req.body, { new: true, runValidators: true });
      if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
      res.json({ success: true, data: doc });
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });
  router.delete(`/${path}/:id`, async (req, res) => {
    const doc = await Model.findOneAndDelete({ [idField]: req.params.id });
    res.json({ success: !!doc });
  });
}

crud('projects', Project, { idPrefix: 'PRJ', idStart: 1000 });
crud('handovers', Handover, { idPrefix: 'HO-2026', idStart: 0, idField: 'ref', scopeField: 'salespersonName' });
crud('materials', Material, { idPrefix: 'MR-2026', idStart: 0, idField: 'ref', scopeField: 'engineerName' });
crud('daily-reports', DailyReport, { idPrefix: 'DR', idStart: 1000, scopeField: 'engineerName' });
crud('engineers', Engineer, { scopeField: '__none__' });

// Approve / reject a material request (Head action)
router.post('/materials/:ref/decision', async (req, res) => {
  const { decision } = req.body || {};
  const doc = await Material.findOneAndUpdate({ ref: req.params.ref }, { status: decision }, { new: true });
  if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
  res.json({ success: true, data: doc });
});

// Dashboard aggregation
const has = (s, kw) => String(s || '').toLowerCase().includes(kw);
router.get('/dashboard', async (req, res) => {
  try {
    const f = scope(req, 'engineerName');
    const [projects, handovers, reports] = await Promise.all([
      Project.find(f), Handover.find(isTeamOnly(req.user) ? {} : {}), DailyReport.find(f),
    ]);
    const today = new Date().toISOString().slice(0, 10);
    res.json({
      success: true,
      projects: {
        total: projects.length,
        completed: projects.filter((p) => has(p.status, 'complet')).length,
        inProgress: projects.filter((p) => has(p.status, 'progress') || has(p.status, 'ongoing')).length,
        delayed: projects.filter((p) => has(p.status, 'delay')).length,
      },
      handoversPending: handovers.filter((h) => has(h.status, 'pending')).length,
      updatesToday: reports.filter((r) => r.date === today).length,
    });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

module.exports = router;
