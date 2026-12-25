const express = require('express');
const router = express.Router();
const Supplier = require('../../models/procurement/Supplier');
const PurchaseOrder = require('../../models/procurement/PurchaseOrder');
const Project = require('../../models/procurement/Project');
const ProjectPayment = require('../../models/procurement/ProjectPayment');
const Payment = require('../../models/procurement/Payment');
const Challan = require('../../models/procurement/DeliveryChallan');
const MaterialRequest = require('../../models/procurement/MaterialRequest');
const { nextId } = require('../../models/sales/Counter');

router.get('/context', (req, res) => res.json({ success: true, module: 'procurement', roles: req.user.rolesIn('procurement'), isSuperAdmin: req.user.isSuperAdmin }));
router.get('/health', (req, res) => res.json({ success: true, module: 'procurement', status: 'ok' }));

function crud(path, Model, opts = {}) {
  const { idPrefix, idStart, idField = 'id' } = opts;
  router.get(`/${path}`, async (req, res) => {
    try {
      const q = {};
      if (req.query.type) q.type = req.query.type;               // vendors?type=Fabricator
      res.json({ success: true, data: await Model.find(q).sort({ createdAt: -1 }).limit(2000) });
    } catch (e) { res.status(500).json({ success: false, message: e.message }); }
  });
  router.post(`/${path}`, async (req, res) => {
    try {
      const body = { ...req.body };
      if (idPrefix && !body[idField]) body[idField] = await nextId(`procurement_${path}`, idPrefix, idStart);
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

crud('vendors', Supplier, { idPrefix: 'VEN', idStart: 0, idField: 'vid' });
crud('orders', PurchaseOrder);                               // id = client line id
crud('projects', Project, { idPrefix: 'PRJ', idStart: 0 });
crud('client-payments', ProjectPayment, { idPrefix: 'PPM', idStart: 0 });
crud('vendor-payments', Payment, { idPrefix: 'PMT', idStart: 0 });
crud('challans', Challan, { idPrefix: 'DC', idStart: 0 });
crud('material-requests', MaterialRequest, { idPrefix: 'MR-2026', idStart: 0, idField: 'ref' });

// Approve / reject / convert-to-PO a material request
router.post('/material-requests/:ref/decision', async (req, res) => {
  const { decision, rejectReason, poRef } = req.body || {};  // Approved | Rejected | PO Created
  const patch = { status: decision };
  if (decision === 'Rejected') patch.rejectReason = rejectReason || '';
  if (decision === 'PO Created') patch.poRef = poRef || '';
  const doc = await MaterialRequest.findOneAndUpdate({ ref: req.params.ref }, patch, { new: true });
  if (!doc) return res.status(404).json({ success: false, message: 'Not found' });
  res.json({ success: true, data: doc });
});

const sum = (arr, f) => arr.reduce((a, x) => a + (Number(f(x)) || 0), 0);
router.get('/dashboard', async (req, res) => {
  try {
    const [orders, cpays, vpays, vendors] = await Promise.all([
      PurchaseOrder.find({}), ProjectPayment.find({}), Payment.find({}), Supplier.find({}),
    ]);
    const poNumbers = new Set(orders.map((o) => o.po));
    const totalOrderValue = sum(cpays, (p) => p.totalOrderValue);
    const received = sum(cpays, (p) => p.collectionSoFar);
    const fabricators = vendors.filter((v) => /fabricator/i.test(v.type || ''));
    const suppliers = vendors.filter((v) => !/fabricator/i.test(v.type || ''));
    res.json({
      success: true,
      purchaseOrders: { count: poNumbers.size, totalValue: sum(orders, (o) => (o.qty || 0) * (o.rate || 0)) },
      clientPayments: { totalOrderValue, received, outstanding: totalOrderValue - received },
      vendorPayments: { totalPaid: sum(vpays, (p) => p.amount), records: vpays.length },
      vendors: { total: suppliers.length, active: suppliers.filter((v) => /active/i.test(v.status || '')).length },
      fabricators: { total: fabricators.length, active: fabricators.filter((v) => /active/i.test(v.status || '')).length },
    });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

module.exports = router;
