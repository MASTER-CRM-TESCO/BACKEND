// Design CRUD + review test — endpoints the wired Design UI calls (new request, add designer,
// upload document, inline status PATCH, review approve/revision, delete).
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');
require('../src/models/master/Notification').create = async (d) => d;

const DesignRequest = require('../src/models/design/DesignRequest');
const Designer = require('../src/models/design/Designer');
const Document = require('../src/models/design/Document');
const CounterMod = require('../src/models/sales/Counter');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany', 'deleteMany'].forEach((k) => (M[k] = m[k]));
patch(DesignRequest, memModel([{ id: 'REQ-2026-010', projectName: 'Site A', status: 'Waiting Review', assignedDesigner: 'Parthiban A' }]));
patch(Designer, memModel([]));
patch(require('../src/models/design/Submittal'), memModel([]));
patch(Document, memModel([{ _id: 'a1b2c3d4e5f60718293a4b5c', name: 'Old.pdf' }]));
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
  await addUser({ name: 'Head', email: 'd@x.com', password: 'x', access: [{ module: 'design', role: 'Design Head' }] });
  const token = (await request(app).post('/api/auth/login').send({ email: 'd@x.com', password: 'x' })).body.token;
  const A = { Authorization: `Bearer ${token}` };
  const P = (p, b) => request(app).post(p).set(A).send(b);

  const req = await P('/api/design/requests', { requestFrom: 'Sales Team', clientName: 'Acme', projectName: 'New Shed', projectType: 'PEB', designType: 'Structural', priority: 'High', status: 'New' });
  ok('New design request persists (REQ- id)', req.status === 201 && /^REQ-\d{4}-/.test(req.body.data.id));

  const des = await P('/api/design/designers', { name: 'New Designer', role: 'Detailer', exp: '3' });
  ok('Add designer persists', des.status === 201 && des.body.data.name === 'New Designer');

  const doc = await P('/api/design/documents', { name: 'GA.pdf', category: '2D Requirements', version: 'v1', projectName: 'New Shed' });
  ok('Upload document persists', doc.status === 201 && doc.body.data.name === 'GA.pdf');

  const st = await request(app).patch('/api/design/requests/REQ-2026-010').set(A).send({ status: 'Approved', priority: 'Low' });
  ok('Edit persists but cannot change the status', st.status === 200 && st.body.data.status === 'Waiting Review' && st.body.data.priority === 'Low');

  ok('Changes need remarks', (await P('/api/design/requests/REQ-2026-010/review', { decision: 'Revision' })).status === 400);
  ok('Unknown decision refused', (await P('/api/design/requests/REQ-2026-010/review', { decision: 'Fine' })).status === 400);
  const rev = await P('/api/design/requests/REQ-2026-010/review', { decision: 'Revision', remarks: 'Move the grid' });
  ok('Review Revision persists', rev.status === 200 && rev.body.data.status === 'Revision');
  ok('Not waiting any more, so it cannot be approved', (await P('/api/design/requests/REQ-2026-010/review', { decision: 'Approved' })).status === 400);
  const sub = await P('/api/design/requests/REQ-2026-010/submit', { file: { id: 'f1', name: 'GA.pdf' }, category: '2D Drawing / GA Layout' });
  ok('Resubmitted for review', sub.status === 201 && sub.body.data.status === 'Waiting Review');
  const app1 = await P('/api/design/requests/REQ-2026-010/review', { decision: 'Approved' });
  ok('Approval keeps the approved file', app1.status === 200 && app1.body.data.approvedFiles[0].name === 'GA.pdf');

  const del = await request(app).delete(`/api/design/requests/${req.body.data.id}`).set(A);
  ok('Delete design request succeeds', del.status === 200 && del.body.success === true);
  const deld = await request(app).delete('/api/design/documents/a1b2c3d4e5f60718293a4b5c').set(A);
  ok('Delete document (by _id) succeeds', deld.status === 200 && deld.body.success === true);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
