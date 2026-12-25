process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

const Supplier = require('../src/models/procurement/Supplier');
const PurchaseOrder = require('../src/models/procurement/PurchaseOrder');
const Project = require('../src/models/procurement/Project');
const ProjectPayment = require('../src/models/procurement/ProjectPayment');
const Payment = require('../src/models/procurement/Payment');
const Challan = require('../src/models/procurement/DeliveryChallan');
const MaterialRequest = require('../src/models/procurement/MaterialRequest');
const CounterMod = require('../src/models/sales/Counter');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));

patch(Supplier, memModel([
  { vid: 'VEN-001', name: 'Jindal', status: 'Active', type: 'Supplier' },
  { vid: 'VEN-002', name: 'Tata', status: 'Active', type: 'Supplier' },
  { vid: 'FAB-001', name: 'SV Fabricators', status: 'Active', type: 'Fabricator' },
]));
patch(PurchaseOrder, memModel([
  { id: 'POL-001', po: 'PO-001', qty: 12, rate: 48500 },
  { id: 'POL-002', po: 'PO-001', qty: 40, rate: 6200 },
  { id: 'POL-003', po: 'PO-002', qty: 850, rate: 540 },
]));
patch(Project, memModel([{ id: 'PRJ-001', name: 'Comfort' }]));
patch(ProjectPayment, memModel([
  { id: 'PPM-001', totalOrderValue: 9200000, collectionSoFar: 4600000 },
  { id: 'PPM-002', totalOrderValue: 6800000, collectionSoFar: 2040000 },
]));
patch(Payment, memModel([{ id: 'PMT-001', po: 'PO-001', amount: 400000 }]));
patch(Challan, memModel([{ id: 'DC-001', status: 'Received' }]));
patch(MaterialRequest, memModel([
  { ref: 'MR-2026-001', status: 'Pending Approval' },
  { ref: 'MR-2026-002', status: 'Approved' },
]));
const seqs = {}; CounterMod.Counter.findByIdAndUpdate = (k) => { seqs[k] = (seqs[k] || 0) + 1; return Promise.resolve({ seq: seqs[k] }); };

const User = require('../src/models/User');
const users = [];
async function addUser(d) { const u = new User(d); u._id = new mongoose.Types.ObjectId(); u.password = await bcrypt.hash(d.password, 10); u.isActive = true; users.push(u); return u; }
User.findOne = (q) => { const u = q.$or ? users.find((x) => q.$or.some((c) => c.email && x.email === String(c.email).toLowerCase())) : null; const p = Promise.resolve(u || null); p.select = () => Promise.resolve(u || null); return p; };
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n); fail++; } };
const login = async (e) => (await request(app).post('/api/auth/login').send({ email: e, password: 'x' })).body.token;

(async () => {
  await addUser({ name: 'PM', email: 'pm@x.com', password: 'x', access: [{ module: 'procurement', role: 'Purchase Manager' }] });
  await addUser({ name: 'Sales', email: 'sales@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Coordinator' }] });
  const pm = await login('pm@x.com'), sales = await login('sales@x.com');
  const A = (t) => ({ Authorization: `Bearer ${t}` });

  ok('sales user cannot access procurement → 403', (await request(app).get('/api/procurement/vendors').set(A(sales))).status === 403);
  ok('vendors list = 3', (await request(app).get('/api/procurement/vendors').set(A(pm))).body.data.length === 3);
  ok('vendors?type=Fabricator filters to 1', (await request(app).get('/api/procurement/vendors?type=Fabricator').set(A(pm))).body.data.length === 1);

  const nv = await request(app).post('/api/procurement/vendors').set(A(pm)).send({ name: 'New Vendor' });
  ok('create vendor → auto VEN id', nv.status === 201 && /^VEN-/.test(nv.body.data.vid));

  const mr = await request(app).post('/api/procurement/material-requests/MR-2026-001/decision').set(A(pm)).send({ decision: 'Approved' });
  ok('approve material request', mr.status === 200 && mr.body.data.status === 'Approved');
  const mrej = await request(app).post('/api/procurement/material-requests/MR-2026-002/decision').set(A(pm)).send({ decision: 'Rejected', rejectReason: 'Spec mismatch' });
  ok('reject material request with reason', mrej.body.data.status === 'Rejected' && mrej.body.data.rejectReason === 'Spec mismatch');

  const dash = (await request(app).get('/api/procurement/dashboard').set(A(pm))).body;
  ok('dashboard: PO count groups lines by po number (2 POs)', dash.purchaseOrders.count === 2);
  ok('dashboard: PO total value', dash.purchaseOrders.totalValue === 12 * 48500 + 40 * 6200 + 850 * 540);
  ok('dashboard: client payments outstanding', dash.clientPayments.outstanding === (9200000 + 6800000) - (4600000 + 2040000));
  ok('dashboard: vendor payments total', dash.vendorPayments.totalPaid === 400000);
  // 2 seeded suppliers + the 1 created above = 3 suppliers; 1 fabricator
  ok('dashboard: vendors vs fabricators split', dash.vendors.total === 3 && dash.fabricators.total === 1);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
