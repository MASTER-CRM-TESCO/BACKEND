// Full Sales CRUD + approvals data-path test — exercises the exact endpoints the wired Master
// CRM frontend now calls (create forms, inline status PATCH, delete, approvals decision).
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

const Lead = require('../src/models/sales/Lead');
const Quotation = require('../src/models/sales/Quotation');
const Order = require('../src/models/sales/Order');
const Payment = require('../src/models/sales/Payment');
const Appointment = require('../src/models/sales/Appointment');
const Pipeline = require('../src/models/sales/Pipeline');
const CounterMod = require('../src/models/sales/Counter');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));
patch(Lead, memModel([{ id: 'LD-1001', name: 'Existing Lead', status: 'NEW LEAD' }]));
patch(Quotation, memModel([{ id: 'QT-5001', client: 'Hosur', description: 'PEB', amount: '1820000', approvalStatus: 'Pending', manager: 'Madhan' }]));
patch(Order, memModel([]));
patch(Payment, memModel([]));
patch(Appointment, memModel([]));
patch(Pipeline, memModel([]));
const seqs = {}; CounterMod.Counter.findByIdAndUpdate = (k) => { seqs[k] = (seqs[k] || 5000) + 1; return Promise.resolve({ seq: seqs[k] }); };

const User = require('../src/models/User');
const users = [];
async function addUser(d) { const u = new User(d); u._id = new mongoose.Types.ObjectId(); u.password = await bcrypt.hash(d.password, 10); u.isActive = true; users.push(u); return u; }
User.findOne = (q) => { const u = q.$or ? users.find((x) => q.$or.some((c) => c.email && x.email === String(c.email).toLowerCase())) : null; const p = Promise.resolve(u || null); p.select = () => Promise.resolve(u || null); return p; };
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  \u2713', n); pass++; } else { console.log('  \u2717', n); fail++; } };

(async () => {
  await addUser({ name: 'Head', email: 'h@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Head' }] });
  const token = (await request(app).post('/api/auth/login').send({ email: 'h@x.com', password: 'x' })).body.token;
  const A = { Authorization: `Bearer ${token}` };
  const P = (p, b) => request(app).post(p).set(A).send(b);

  // ---- CREATE (the mapped payloads the forms now send) ----
  ok('Create quotation persists (QT- id)', await P('/api/sales/quotations', { client: 'New Co', description: 'PEB quote', amount: 500000, approvalStatus: 'Pending' }).then(r => r.status === 201 && /^QT-/.test(r.body.data.id)));
  ok('Create order persists', await P('/api/sales/orders', { client: 'New Co', type: 'PEB', value: 900000, salesperson: 'Saravanan', status: 'Confirmed' }).then(r => r.status === 201 && r.body.data.client === 'New Co'));
  ok('Create payment persists', await P('/api/sales/payments', { customer: 'New Co', orderValue: 900000, amountCollected: 300000, method: 'UPI' }).then(r => r.status === 201 && r.body.data.amountCollected === 300000));
  ok('Create appointment persists', await P('/api/sales/appointments', { customer: 'New Co', manager: 'Saravanan', date: '2026-12-30', status: 'Waiting', type: 'Meeting' }).then(r => r.status === 201));

  // ---- INLINE STATUS EDIT (PATCH) ----
  const ls = await request(app).patch('/api/sales/leads/LD-1001').set(A).send({ status: 'HOT' });
  ok('Inline lead status PATCH persists', ls.status === 200 && ls.body.data.status === 'HOT');

  // ---- DELETE ----
  const made = await P('/api/sales/leads', { name: 'Temp Lead' });
  const delRes = await request(app).delete(`/api/sales/leads/${made.body.data.id}`).set(A);
  ok('Delete lead returns success', delRes.status === 200 && delRes.body.success === true);
  ok('Deleted lead is gone from list', await request(app).get('/api/sales/leads').set(A).then(r => !r.body.data.some(l => l.id === made.body.data.id)));

  // ---- APPROVALS (decision) ----
  const pend = await request(app).get('/api/sales/approvals').set(A);
  ok('Approvals list returns pending quotations', pend.status === 200 && Array.isArray(pend.body.data));
  const dec = await P('/api/sales/approvals/QT-5001', { decision: 'Approved' });
  ok('Approve decision updates the quotation', dec.status === 200 && dec.body.data.approvalStatus === 'Approved');

  // ---- Generic approve path (PATCH approvalStatus directly, as ListPage approve() does) ----
  const gq = await P('/api/sales/quotations', { client: 'Gen', amount: 100000, approvalStatus: 'Pending' });
  const gp = await request(app).patch(`/api/sales/quotations/${gq.body.data.id}`).set(A).send({ approvalStatus: 'Rejected' });
  ok('ListPage approve/reject PATCH persists', gp.status === 200 && gp.body.data.approvalStatus === 'Rejected');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
