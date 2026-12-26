// Exercises the real Sales routes end-to-end through Express, with models backed
// by the in-memory mock. Covers CRUD, role scoping, approvals, and the dashboard.
process.env.JWT_SECRET = 'test-secret';
const assert = require('assert');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

// --- patch models BEFORE the app/routes load them ---
const Lead = require('../src/models/sales/Lead');
const Appointment = require('../src/models/sales/Appointment');
const Quotation = require('../src/models/sales/Quotation');
const Order = require('../src/models/sales/Order');
const Payment = require('../src/models/sales/Payment');
const Pipeline = require('../src/models/sales/Pipeline');
const Notification = require('../src/models/master/Notification');
const CounterMod = require('../src/models/sales/Counter');

function patch(Model, mock) { for (const k of ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany', 'countDocuments']) Model[k] = mock[k]; }

patch(Lead, memModel([
  { id: 'LD-1775', name: 'SMI Industries', status: 'NEW LEAD', manager: 'Praveenraja P', followUp: '22-Dec' },
  { id: 'LD-1763', name: 'Jagdesh', status: 'HOT', manager: 'Agsal A' },
  { id: 'LD-1760', name: 'Nikhil Kumar', status: 'WARM', manager: 'Praveenraja P' },
  { id: 'LD-1754', name: 'Rasha', status: 'ORDER CONFIRMED', manager: 'Unassigned' },
]));
patch(Appointment, memModel([{ leadId: 'LD-1771', status: 'Upcoming', type: 'Appointment', manager: 'Praveenraja P' }]));
patch(Quotation, memModel([
  { id: 'QT-5001', client: 'Hosur', approvalStatus: 'Pending', quotationStatus: 'Prepared', manager: 'Praveenraja P' },
  { id: 'QT-5002', client: 'Rasha', approvalStatus: 'Approved', quotationStatus: 'Prepared', manager: 'Agsal A' },
]));
patch(Order, memModel([{ id: 'HO-2026-010', client: 'SMI', value: 467223, salesperson: 'Praveenraja P' }]));
patch(Payment, memModel([{ id: 'INV-1024', customer: 'Rasha', amountCollected: 128000, manager: 'Praveenraja P' }]));
patch(Pipeline, memModel([{ id: 'OP-1007', customer: 'Comfort', value: 14000000, manager: 'Praveenraja P' }]));
patch(Notification, memModel([{ module: 'sales', title: 'New lead', message: 'LD-1775 assigned', userName: 'Praveenraja P', roles: [], readBy: [] }]));
// counter stub
const seqs = {}; CounterMod.Counter.findByIdAndUpdate = (key) => { seqs[key] = (seqs[key] || 0) + 1; return Promise.resolve({ seq: seqs[key] }); };

// --- auth: in-memory users ---
const User = require('../src/models/User');
const users = [];
async function addUser(d) { const u = new User(d); u._id = new mongoose.Types.ObjectId(); u.password = await bcrypt.hash(d.password, 10); u.isActive = true; users.push(u); return u; }
User.findOne = (q) => { const u = q.$or ? users.find((x) => q.$or.some((c) => (c.email && x.email === String(c.email).toLowerCase()))) : null; const p = Promise.resolve(u || null); p.select = () => Promise.resolve(u || null); return p; };
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n); fail++; } };
const login = async (email) => (await request(app).post('/api/auth/login').send({ email, password: 'x' })).body.token;

(async () => {
  await addUser({ name: 'Indhumathi T', email: 'coord@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Coordinator' }] });
  await addUser({ name: 'Praveenraja P', email: 'mgr@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Manager' }] });
  await addUser({ name: 'Saleem Khan', email: 'head@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Head' }] });

  const coord = await login('coord@x.com'), mgr = await login('mgr@x.com'), head = await login('head@x.com');
  const auth = (t) => ({ Authorization: `Bearer ${t}` });

  // Coordinator sees ALL leads (4)
  const allLeads = await request(app).get('/api/sales/leads').set(auth(coord));
  ok('coordinator lists all 4 leads', allLeads.status === 200 && allLeads.body.data.length === 4);

  // Manager sees only OWN leads (2 for Praveenraja P)
  const myLeads = await request(app).get('/api/sales/leads').set(auth(mgr));
  ok('manager sees only own 2 leads (scoping)', myLeads.body.data.length === 2);

  // Create a lead → auto id, owned by manager
  const created = await request(app).post('/api/sales/leads').set(auth(mgr)).send({ name: 'New Co', phone: '9840011111', status: 'WARM' });
  ok('create lead → auto id + owned by manager', created.status === 201 && /^LD-\d+/.test(created.body.data.id) && created.body.data.manager === 'Praveenraja P');

  // Update + delete
  const upd = await request(app).patch('/api/sales/leads/LD-1763').set(auth(coord)).send({ status: 'WARM' });
  ok('update lead → 200', upd.status === 200 && upd.body.data.status === 'WARM');
  const del = await request(app).delete('/api/sales/leads/LD-1754').set(auth(coord));
  ok('delete lead → 200', del.status === 200);

  // Approvals: Head allowed, Coordinator forbidden
  const headAppr = await request(app).get('/api/sales/approvals').set(auth(head));
  ok('head can view approvals', headAppr.status === 200);
  const coordAppr = await request(app).get('/api/sales/approvals').set(auth(coord));
  ok('coordinator cannot view approvals → 403', coordAppr.status === 403);
  const approve = await request(app).post('/api/sales/approvals/QT-5001').set(auth(head)).send({ decision: 'Approved' });
  ok('head approves quotation', approve.status === 200 && approve.body.data.approvalStatus === 'Approved');

  // Notifications
  const notifs = await request(app).get('/api/notifications/sales').set(auth(mgr));
  ok('notifications + unreadCount', notifs.status === 200 && notifs.body.unreadCount >= 1);

  // Dashboard aggregation (coordinator = org-wide)
  const dash = await request(app).get('/api/sales/dashboard').set(auth(coord));
  const d = dash.body;
  ok('dashboard: lead totals computed', dash.status === 200 && d.leads.total >= 3 && d.leads.hot >= 0);
  ok('dashboard: payments summed from DB', d.payments.collected === 128000);
  ok('dashboard: pipeline value summed', d.pipeline.value === 14000000);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
