// Execution CRUD + approvals data-path test — the endpoints the wired Execution UI calls
// (Submit Update → daily-reports, generic delete, material-request decision).
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

const Project = require('../src/models/execution/Project');
const Handover = require('../src/models/execution/Handover');
const MaterialRequest = require('../src/models/execution/MaterialRequest');
const DailyReport = require('../src/models/execution/DailyReport');
const Engineer = require('../src/models/execution/Engineer');
const CounterMod = require('../src/models/sales/Counter');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));
patch(Project, memModel([{ id: 'PRJ-9001', projectName: 'Site A', engineerName: 'MUGESH' }]));
patch(Handover, memModel([{ ref: 'HO-2026-010', projectName: 'Site A', status: 'Pending' }]));
patch(MaterialRequest, memModel([{ ref: 'MR-2026-010', projectName: 'Site A', status: 'Pending Approval', engineerName: 'MUGESH' }]));
patch(DailyReport, memModel([]));
patch(Engineer, memModel([{ name: 'MUGESH' }]));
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
  await addUser({ name: 'Head', email: 'e@x.com', password: 'x', access: [{ module: 'execution', role: 'Execution Head' }] });
  const token = (await request(app).post('/api/auth/login').send({ email: 'e@x.com', password: 'x' })).body.token;
  const A = { Authorization: `Bearer ${token}` };
  const P = (p, b) => request(app).post(p).set(A).send(b);

  // Submit Update → daily report persists with arrays
  const dr = await P('/api/execution/daily-reports', { engineerName: 'MUGESH', siteName: 'Site A', projectName: 'Site A', date: '25-12-2026', todaysWork: ['Erection Work'], tomorrowPlan: ['Painting'], status: 'Work In Progress' });
  ok('Submit Update persists a daily report (DR- id)', dr.status === 201 && /^DR-/.test(dr.body.data.id) && dr.body.data.todaysWork.includes('Erection Work'));
  ok('Daily report appears in list', await request(app).get('/api/execution/daily-reports').set(A).then(r => r.body.data.some(x => x.id === dr.body.data.id)));

  // Delete daily report
  const del = await request(app).delete(`/api/execution/daily-reports/${dr.body.data.id}`).set(A);
  ok('Delete daily report succeeds', del.status === 200 && del.body.success === true);

  // Material-request decision (approve) via decision endpoint
  const ap = await P('/api/execution/materials/MR-2026-010/decision', { decision: 'Approved' });
  ok('Material request Approve decision persists', ap.status === 200 && ap.body.data.status === 'Approved');

  // Delete handover (keyed by ref)
  const hd = await request(app).delete('/api/execution/handovers/HO-2026-010').set(A);
  ok('Delete handover (by ref) succeeds', hd.status === 200 && hd.body.success === true);

  // Delete project (keyed by id)
  const pd = await request(app).delete('/api/execution/projects/PRJ-9001').set(A);
  ok('Delete project (by id) succeeds', pd.status === 200 && pd.body.success === true);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
