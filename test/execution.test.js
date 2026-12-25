// Execution module routes via Express with in-memory models.
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

const Project = require('../src/models/execution/Project');
const Handover = require('../src/models/execution/Handover');
const Material = require('../src/models/execution/MaterialRequest');
const DailyReport = require('../src/models/execution/DailyReport');
const Engineer = require('../src/models/execution/Engineer');
const CounterMod = require('../src/models/sales/Counter');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));

patch(Project, memModel([
  { id: 'PRJ-1001', projectName: 'PEB', engineerName: 'SATHISH', status: 'Work In Progress' },
  { id: 'PRJ-1002', projectName: 'tensile', engineerName: 'SURESH', status: 'Completed' },
  { id: 'PRJ-1003', projectName: 'fghj', engineerName: 'MUGESH', status: 'Delayed' },
]));
patch(Handover, memModel([{ ref: 'HO-2026-010', status: 'Pending' }, { ref: 'HO-2026-009', status: 'Accepted' }]));
patch(Material, memModel([{ ref: 'MR-2026-004', status: 'Pending Approval', engineerName: 'SATHISH' }, { ref: 'MR-2026-002', status: 'Rejected', engineerName: 'SURESH' }]));
patch(DailyReport, memModel([{ id: 'DR-1001', engineerName: 'MUGESH', date: new Date().toISOString().slice(0, 10) }]));
patch(Engineer, memModel([{ name: 'SATHISH' }, { name: 'SURESH' }, { name: 'MUGESH' }]));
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
  await addUser({ name: 'Vimal (Exec)', email: 'head@x.com', password: 'x', access: [{ module: 'execution', role: 'Execution Head' }] });
  await addUser({ name: 'SURESH', email: 'eng@x.com', password: 'x', access: [{ module: 'execution', role: 'Execution Team' }] });
  await addUser({ name: 'Coord', email: 'sales@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Coordinator' }] });
  const head = await login('head@x.com'), eng = await login('eng@x.com'), sales = await login('sales@x.com');
  const A = (t) => ({ Authorization: `Bearer ${t}` });

  ok('sales user cannot access execution → 403', (await request(app).get('/api/execution/projects').set(A(sales))).status === 403);
  ok('head sees all 3 projects', (await request(app).get('/api/execution/projects').set(A(head))).body.data.length === 3);
  ok('engineer (SURESH) sees only own 1 project', (await request(app).get('/api/execution/projects').set(A(eng))).body.data.length === 1);

  const created = await request(app).post('/api/execution/daily-reports').set(A(eng)).send({ siteName: 'tensile', todaysWork: ['Erection Work'] });
  ok('engineer submits daily report → auto id + owned', created.status === 201 && /^DR-/.test(created.body.data.id) && created.body.data.engineerName === 'SURESH');

  const dec = await request(app).post('/api/execution/materials/MR-2026-004/decision').set(A(head)).send({ decision: 'Approved' });
  ok('head approves material request', dec.status === 200 && dec.body.data.status === 'Approved');

  const dash = await request(app).get('/api/execution/dashboard').set(A(head));
  const d = dash.body;
  ok('dashboard: project counts', dash.status === 200 && d.projects.total === 3 && d.projects.completed === 1 && d.projects.delayed === 1);
  ok('dashboard: handovers pending', d.handoversPending === 1);
  ok('dashboard: updates today', d.updatesToday >= 1);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
