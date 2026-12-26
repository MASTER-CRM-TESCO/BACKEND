// Proves the Add-Lead data path the wired FormPage now triggers: the exact payload shape the
// frontend mapper (lib/formSubmit.js → 'sales/add-lead') produces is accepted by POST /sales/leads,
// persisted with an auto-generated LD- id, and returned by GET /sales/leads. No live Mongo needed.
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');
require('../src/models/master/Notification').create = async (d) => d;

const Lead = require('../src/models/sales/Lead');
const CounterMod = require('../src/models/sales/Counter');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));
patch(Lead, memModel([]));
let seq = 1028; CounterMod.Counter.findByIdAndUpdate = () => Promise.resolve({ seq: ++seq });

const User = require('../src/models/User');
const users = [];
async function addUser(d) { const u = new User(d); u._id = new mongoose.Types.ObjectId(); u.password = await bcrypt.hash(d.password, 10); u.isActive = true; users.push(u); return u; }
User.findOne = (q) => { const u = q.$or ? users.find((x) => q.$or.some((c) => c.email && x.email === String(c.email).toLowerCase())) : null; const p = Promise.resolve(u || null); p.select = () => Promise.resolve(u || null); return p; };
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  \u2713', n); pass++; } else { console.log('  \u2717', n); fail++; } };

// The exact object lib/formSubmit.js builds from a filled Add-Lead form.
const mappedPayload = {
  date: '25/12/2026', name: 'Ramesh Kumar', company: 'Ramesh Builders', phone: '9840011111',
  email: 'ramesh@x.com', source: 'REFERRAL', services: 'PEB Building', workType: 'PEB Building',
  location: 'Mysore', manager: 'Praveenraja P', expectedStart: 'Within 1 Month', followUp: '',
  status: 'HOT', projectType: 'Industrial', area: '5000', designReq: 'No', notes: '',
};

(async () => {
  await addUser({ name: 'Coord', email: 'c@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Coordinator' }] });
  const token = (await request(app).post('/api/auth/login').send({ email: 'c@x.com', password: 'x' })).body.token;
  const A = { Authorization: `Bearer ${token}` };

  const before = (await request(app).get('/api/sales/leads').set(A)).body.data.length;
  const created = await request(app).post('/api/sales/leads').set(A).send(mappedPayload);
  ok('POST /sales/leads accepts the mapped Add-Lead payload (201)', created.status === 201);
  ok('backend auto-generates an LD- id', /^LD-/.test(created.body.data.id));
  ok('persisted fields match what the form sent', created.body.data.name === 'Ramesh Kumar' && created.body.data.phone === '9840011111' && created.body.data.status === 'HOT' && created.body.data.manager === 'Praveenraja P');

  const after = await request(app).get('/api/sales/leads').set(A);
  ok('new lead appears in GET /sales/leads (list refresh shows it)', after.body.data.length === before + 1 && after.body.data.some((l) => l.name === 'Ramesh Kumar'));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
