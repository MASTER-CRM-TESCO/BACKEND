// Procurement CRUD + approvals data-path test — the exact endpoints the wired ProcurementPages
// drawers / delete / material-request decision buttons now call.
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

const Supplier = require('../src/models/procurement/Supplier');
const Project = require('../src/models/procurement/Project');
const MaterialRequest = require('../src/models/procurement/MaterialRequest');
const CounterMod = require('../src/models/sales/Counter');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));
patch(Supplier, memModel([]));
patch(Project, memModel([]));
patch(MaterialRequest, memModel([{ ref: 'MR-2026-001', projectName: 'X', material: 'Bolts', status: 'Pending Approval' }]));
const seqs = {}; CounterMod.Counter.findByIdAndUpdate = (k) => { seqs[k] = (seqs[k] || 0) + 1; return Promise.resolve({ seq: seqs[k] }); };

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
  await addUser({ name: 'PM', email: 'pm@x.com', password: 'x', access: [{ module: 'procurement', role: 'Purchase Manager' }] });
  const token = (await request(app).post('/api/auth/login').send({ email: 'pm@x.com', password: 'x' })).body.token;
  const A = { Authorization: `Bearer ${token}` };
  const P = (p, b) => request(app).post(p).set(A).send(b);

  const v = await P('/api/procurement/vendors', { name: 'New Supplier', mobile: '9840000000', material: 'Steel', creditLimit: 500000, terms: '30 days', status: 'Ongoing', type: 'Supplier' });
  ok('Add Vendor persists with auto VEN id', v.status === 201 && /^VEN-/.test(v.body.data.vid) && v.body.data.type === 'Supplier');

  const fab = await P('/api/procurement/vendors', { name: 'New Fabricator', material: 'PEB Fab', status: 'Ongoing', type: 'Fabricator' });
  ok('Add Fabricator persists (type Fabricator)', fab.status === 201 && fab.body.data.type === 'Fabricator');
  ok('Fabricator excluded from ?type=Supplier list', await request(app).get('/api/procurement/vendors?type=Supplier').set(A).then(r => r.body.data.every(x => x.type !== 'Fabricator')));

  const prj = await P('/api/procurement/projects', { name: 'New Project', client: 'Acme', budget: 8500000, status: 'Ongoing', typeOfProject: 'PEB' });
  ok('Add Project persists with auto PRJ id', prj.status === 201 && /^PRJ-/.test(prj.body.data.id));

  const del = await request(app).delete(`/api/procurement/vendors/${v.body.data.vid}`).set(A);
  ok('Delete vendor returns success', del.status === 200 && del.body.success === true);
  ok('Deleted vendor gone from list', await request(app).get('/api/procurement/vendors').set(A).then(r => !r.body.data.some(x => x.vid === v.body.data.vid)));

  const ap = await P('/api/procurement/material-requests/MR-2026-001/decision', { decision: 'Approved' });
  ok('Material request Approve decision persists', ap.status === 200 && ap.body.data.status === 'Approved');
  const po = await P('/api/procurement/material-requests/MR-2026-001/decision', { decision: 'PO Created', poRef: 'PO-900' });
  ok('Material request Create-PO decision persists', po.status === 200 && po.body.data.status === 'PO Created');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
