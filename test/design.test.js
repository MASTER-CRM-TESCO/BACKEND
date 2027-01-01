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

patch(DesignRequest, memModel([
  { id: 'REQ-2026-024', status: 'Waiting Review', assignedDesigner: 'Parthiban A' },
  { id: 'REQ-2026-023', status: 'In Progress', assignedDesigner: 'Karthick M' },
  { id: 'REQ-2026-021', status: 'In Progress', assignedDesigner: 'Yasar Arafath A' },
  { id: 'REQ-2026-020', status: 'Completed', assignedDesigner: 'Yasar Arafath A' },
  { id: 'REQ-2026-019', status: 'New', assignedDesigner: 'Unassigned' },
]));
patch(require('../src/models/design/Submittal'), memModel([]));
patch(Designer, memModel([{ name: 'Karthick M' }, { name: 'Yasar Arafath A' }]));
patch(Document, memModel([{ name: 'a.pdf', category: '2D Requirements' }]));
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
  await addUser({ name: 'Karthick M', email: 'head@x.com', password: 'x', access: [{ module: 'design', role: 'Design Head' }] });
  await addUser({ name: 'Yasar Arafath A', email: 'team@x.com', password: 'x', access: [{ module: 'design', role: 'Design Team' }] });
  await addUser({ name: 'Coord', email: 'sales@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Coordinator' }] });
  const head = await login('head@x.com'), team = await login('team@x.com'), sales = await login('sales@x.com');
  const A = (t) => ({ Authorization: `Bearer ${t}` });

  ok('sales user cannot access design → 403', (await request(app).get('/api/design/requests').set(A(sales))).status === 403);
  ok('head sees all 5 requests', (await request(app).get('/api/design/requests').set(A(head))).body.data.length === 5);
  ok('team member sees only own 2 requests', (await request(app).get('/api/design/requests').set(A(team))).body.data.length === 2);

  const created = await request(app).post('/api/design/requests').set(A(head)).send({ projectName: 'New Shed', designType: 'Structural' });
  ok('create request → auto REQ id', created.status === 201 && /^REQ-\d{4}-/.test(created.body.data.id));

  const rev = await request(app).post('/api/design/requests/REQ-2026-022/review').set(A(head)).send({ decision: 'Approved' });
  ok('review returns 404 for missing id (gated path works)', rev.status === 404);
  const rev2 = await request(app).post('/api/design/requests/REQ-2026-024/review').set(A(head)).send({ decision: 'Approved' });
  ok('head approves a design', rev2.status === 200 && rev2.body.data.status === 'Approved');

  ok('team member cannot approve → 403', (await request(app).post('/api/design/requests/REQ-2026-021/review').set(A(team)).send({ decision: 'Approved' })).status === 403);
  ok('team member cannot create or delete a request → 403', (await request(app).post('/api/design/requests').set(A(team)).send({ projectName: 'x' })).status === 403 && (await request(app).delete('/api/design/requests/REQ-2026-021').set(A(team))).status === 403);
  ok('team member cannot reach someone else\'s task → 404', (await request(app).post('/api/design/requests/REQ-2026-023/start').set(A(team))).status === 404);

  const dash = await request(app).get('/api/design/dashboard').set(A(head));
  const d = dash.body;
  ok('dashboard: request counts', dash.status === 200 && d.requests.total >= 5 && d.requests.completed >= 1 && d.requests.revision >= 0);
  ok('dashboard: pendingAssign counts unassigned', d.requests.pendingAssign >= 1);

  ok('designers list (no scope)', (await request(app).get('/api/design/designers').set(A(team))).body.data.length === 2);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
