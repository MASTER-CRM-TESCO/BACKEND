const express = require('express');
const router = express.Router();
const DesignRequest = require('../../models/design/DesignRequest');
const Designer = require('../../models/design/Designer');
const Document = require('../../models/design/Document');
const { nextId } = require('../../models/sales/Counter');

// Design Team members see only their own assigned requests; Head/MD see all.
function isTeamOnly(user) {
  if (user.isSuperAdmin) return false;
  const roles = user.rolesIn('design');
  return roles.includes('Design Team') && !roles.includes('Design Head');
}
function scope(req, field = 'assignedDesigner') { return isTeamOnly(req.user) ? { [field]: req.user.name } : {}; }

router.get('/context', (req, res) => res.json({ success: true, module: 'design', roles: req.user.rolesIn('design'), isSuperAdmin: req.user.isSuperAdmin }));
router.get('/health', (req, res) => res.json({ success: true, module: 'design', status: 'ok' }));

function crud(path, Model, opts = {}) {
  const { idPrefix, idStart, idField = 'id', scopeField = 'assignedDesigner', noScope } = opts;
  router.get(`/${path}`, async (req, res) => {
    try { res.json({ success: true, data: await Model.find(noScope ? {} : scope(req, scopeField)).sort({ createdAt: -1 }).limit(1000) }); }
    catch (e) { res.status(500).json({ success: false, message: e.message }); }
  });
  router.post(`/${path}`, async (req, res) => {
    try {
      const body = { ...req.body };
      if (idPrefix && !body[idField]) body[idField] = await nextId(`design_${path}`, idPrefix, idStart);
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
  router.delete(`/${path}/:id`, async (req, res) => { const d = await Model.findOneAndDelete({ [idField]: req.params.id }); res.json({ success: !!d }); });
}

crud('requests', DesignRequest, { idPrefix: 'REQ-2026', idStart: 0 });
crud('designers', Designer, { idField: 'name', noScope: true });
crud('documents', Document, { idField: '_id', noScope: true });

// Approve / request changes on a submitted design (Head action)
router.post('/requests/:id/review', async (req, res) => {
  const { decision } = req.body || {};  // 'Approved' | 'Revision'
  const doc = await DesignRequest.findOneAndUpdate({ id: req.params.id }, { status: decision }, { new: true });
  if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
  res.json({ success: true, data: doc });
});

const has = (s, kw) => String(s || '').toLowerCase().includes(kw);
router.get('/dashboard', async (req, res) => {
  try {
    const reqs = await DesignRequest.find(scope(req));
    res.json({
      success: true,
      requests: {
        total: reqs.length,
        newRequests: reqs.filter((r) => has(r.status, 'new')).length,
        pendingAssign: reqs.filter((r) => has(r.assignedDesigner, 'unassign') || has(r.status, 'pending assign')).length,
        inProgress: reqs.filter((r) => has(r.status, 'progress') || has(r.status, 'assigned')).length,
        waitingReview: reqs.filter((r) => has(r.status, 'review') || has(r.status, 'submitted')).length,
        revision: reqs.filter((r) => has(r.status, 'revision')).length,
        completed: reqs.filter((r) => has(r.status, 'complet') || has(r.status, 'approved')).length,
      },
    });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

module.exports = router;
