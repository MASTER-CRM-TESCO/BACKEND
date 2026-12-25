const express = require('express');
const router = express.Router();
const { requireRole } = require('../../middleware/auth');
const Lead = require('../../models/sales/Lead');
const Appointment = require('../../models/sales/Appointment');
const Quotation = require('../../models/sales/Quotation');
const Order = require('../../models/sales/Order');
const Payment = require('../../models/sales/Payment');
const Pipeline = require('../../models/sales/Pipeline');
const Notification = require('../../models/sales/Notification');
const { nextId } = require('../../models/sales/Counter');

// --- role-based data scoping ---
// A Sales Manager sees only their own records (by `manager` name); Coordinator,
// Head and MD see everything. Mirrors the real portals' access model.
function isManagerOnly(user) {
  if (user.isSuperAdmin) return false;
  const roles = user.rolesIn('sales');
  return roles.includes('Sales Manager') && !roles.includes('Sales Head') && !roles.includes('Sales Coordinator');
}
function scopeFilter(req, field = 'manager') {
  return isManagerOnly(req.user) ? { [field]: req.user.name } : {};
}

router.get('/context', (req, res) =>
  res.json({ success: true, module: 'sales', roles: req.user.rolesIn('sales'), isSuperAdmin: req.user.isSuperAdmin }));
router.get('/health', (req, res) => res.json({ success: true, module: 'sales', status: 'ok' }));

// Generic CRUD factory for a resource.
function crud(path, Model, opts = {}) {
  const { idPrefix, idStart, scopeField = 'manager' } = opts;

  router.get(`/${path}`, async (req, res) => {
    try {
      const docs = await Model.find(scopeFilter(req, scopeField)).sort({ createdAt: -1 }).limit(1000);
      res.json({ success: true, data: docs });
    } catch (e) { res.status(500).json({ success: false, message: e.message }); }
  });

  router.get(`/${path}/:id`, async (req, res) => {
    try {
      const doc = await Model.findOne({ $or: [{ id: req.params.id }, { _id: req.params.id.match(/^[a-f0-9]{24}$/i) ? req.params.id : undefined }] });
      if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
      res.json({ success: true, data: doc });
    } catch (e) { res.status(500).json({ success: false, message: e.message }); }
  });

  router.post(`/${path}`, async (req, res) => {
    try {
      const body = { ...req.body };
      if (idPrefix && !body.id) body.id = await nextId(path, idPrefix, idStart);
      // A manager creating a record owns it.
      if (isManagerOnly(req.user) && !body[scopeField]) body[scopeField] = req.user.name;
      const doc = await Model.create(body);
      res.status(201).json({ success: true, data: doc });
    } catch (e) {
      if (e.code === 11000) return res.status(409).json({ success: false, message: 'Duplicate id' });
      res.status(400).json({ success: false, message: e.message });
    }
  });

  router.patch(`/${path}/:id`, async (req, res) => {
    try {
      const q = { $or: [{ id: req.params.id }] };
      if (/^[a-f0-9]{24}$/i.test(req.params.id)) q.$or.push({ _id: req.params.id });
      const doc = await Model.findOneAndUpdate(q, req.body, { new: true, runValidators: true });
      if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
      res.json({ success: true, data: doc });
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });

  router.delete(`/${path}/:id`, async (req, res) => {
    try {
      const q = { $or: [{ id: req.params.id }] };
      if (/^[a-f0-9]{24}$/i.test(req.params.id)) q.$or.push({ _id: req.params.id });
      const doc = await Model.findOneAndDelete(q);
      if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
      res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false, message: e.message }); }
  });
}

crud('leads', Lead, { idPrefix: 'LD', idStart: 1700 });
crud('appointments', Appointment, {});
crud('quotations', Quotation, { idPrefix: 'QT', idStart: 5000, scopeField: 'manager' });
crud('orders', Order, { idPrefix: 'HO-2026', idStart: 0, scopeField: 'salesperson' });
crud('payments', Payment, { idPrefix: 'INV', idStart: 1000 });
crud('pipeline', Pipeline, { idPrefix: 'OP', idStart: 1000, scopeField: 'manager' });

// --- Notifications ---
router.get('/notifications', async (req, res) => {
  const items = await Notification.find(scopeFilter(req)).sort({ createdAt: -1 }).limit(200);
  res.json({ success: true, data: items, unreadCount: items.filter((n) => !n.isRead).length });
});
router.patch('/notifications/:id/read', async (req, res) => {
  const doc = await Notification.findByIdAndUpdate(req.params.id, { isRead: true }, { new: true });
  res.json({ success: !!doc, data: doc });
});
router.post('/notifications/read-all', async (req, res) => {
  await Notification.updateMany(scopeFilter(req), { isRead: true });
  res.json({ success: true });
});

// --- Approvals (Sales Head only): quotations awaiting approval ---
router.get('/approvals', requireRole('sales', 'Sales Head'), async (req, res) => {
  const items = await Quotation.find({}).sort({ createdAt: -1 }).limit(500);
  res.json({ success: true, data: items });
});
router.post('/approvals/:id', requireRole('sales', 'Sales Head'), async (req, res) => {
  const { decision } = req.body || {}; // 'Approved' | 'Rejected'
  const doc = await Quotation.findOneAndUpdate({ id: req.params.id }, { approvalStatus: decision }, { new: true });
  if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
  res.json({ success: true, data: doc });
});

// --- Dashboard aggregation (real counts from the DB) ---
const num = (v) => Number(String(v || 0).replace(/[^0-9.]/g, '')) || 0;
const has = (s, kw) => String(s || '').toLowerCase().includes(kw);
router.get('/dashboard', async (req, res) => {
  try {
    const f = scopeFilter(req);
    const [leads, appts, quotes, orders, payments, pipeline] = await Promise.all([
      Lead.find(f), Appointment.find(f), Quotation.find({}), Order.find(isManagerOnly(req.user) ? { salesperson: req.user.name } : {}), Payment.find(f), Pipeline.find(f),
    ]);
    const sum = (arr, k) => arr.reduce((s, p) => s + num(p[k]), 0);
    res.json({
      success: true,
      leads: {
        total: leads.length,
        unassigned: leads.filter((l) => !l.manager || has(l.manager, 'unassigned')).length,
        newLeads: leads.filter((l) => has(l.status, 'new')).length,
        hot: leads.filter((l) => has(l.status, 'hot')).length,
        warm: leads.filter((l) => has(l.status, 'warm')).length,
        cold: leads.filter((l) => has(l.status, 'cold')).length,
        junk: leads.filter((l) => has(l.status, 'junk')).length,
        orderConfirmed: orders.length,
        quotationSend: quotes.length,
      },
      appointments: { total: appts.filter((a) => !has(a.type, 'visit')).length, completed: appts.filter((a) => has(a.status, 'complet')).length },
      quotations: {
        requested: quotes.length,
        pending: quotes.filter((q) => has(q.approvalStatus, 'pending')).length,
        approved: quotes.filter((q) => has(q.approvalStatus, 'approved')).length,
        completed: quotes.filter((q) => has(q.quotationStatus, 'prepared') || has(q.quotationStatus, 'sent')).length,
      },
      pipeline: { count: pipeline.length, value: sum(pipeline, 'value') },
      payments: {
        collected: sum(payments, 'amountCollected'), upcoming: sum(payments, 'upcomingDues'),
        pending: sum(payments, 'pendingPayments'), overdue: sum(payments, 'overduePayments'),
      },
    });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

module.exports = router;
