// Execution module routes via Express with in-memory models.
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { patch } = require('./helpers/memModel');

patch(require('../src/models/master/Notification'), []);
patch(require('../src/models/execution/Project'), [
  { id: 'PRJ-1001', projectName: 'PEB', engineerName: 'SATHISH', status: 'Work In Progress' },
  { id: 'PRJ-1002', projectName: 'tensile', engineerName: 'SURESH', status: 'Completed' },
  { id: 'PRJ-1003', projectName: 'fghj', engineerName: 'MUGESH', status: 'Delayed' },
  { id: 'PRJ-1004', projectName: 'shed', engineerName: 'SURESH', status: 'Not Started', handoverRef: 'HO-2026-009' },
]);
patch(require('../src/models/execution/Handover'), [
  { ref: 'HO-2026-010', status: 'Submitted', clientName: 'John', projectName: 'Canopy', value: 90000, details: { type: 'Tensile', size: '900 sqft', startDate: '2027-01-02', completionDate: '2027-02-02' } },
  { ref: 'HO-2026-011', status: 'Submitted', clientName: 'Ravi' }, { ref: 'HO-2026-009', status: 'Accepted' },
]);
patch(require('../src/models/execution/MaterialRequest'), [
  { ref: 'MR-2026-004', material: 'Fabric', projectId: 'PRJ-1001', status: 'Pending Head Approval', requestedBy: 'SATHISH' },
  { ref: 'MR-2026-002', material: 'Pipe', projectId: 'PRJ-1002', status: 'Rejected', requestedBy: 'SURESH' },
]);
patch(require('../src/models/execution/DailyReport'), []);
patch(require('../src/models/execution/WorkSchedule'), []);
patch(require('../src/models/design/DesignRequest'), [{ id: 'REQ-1', projectName: 'other', source: 'design' }]);
const CounterMod = require('../src/models/sales/Counter');
const seqs = {}; CounterMod.Counter.findByIdAndUpdate = (k) => { seqs[k] = (seqs[k] || 0) + 1; return Promise.resolve({ seq: seqs[k] }); };

const User = require('../src/models/User');
const users = [];
async function addUser(d) { const u = new User(d); u._id = new mongoose.Types.ObjectId(); u.password = await bcrypt.hash(d.password, 10); u.isActive = true; users.push(u); return u; }
User.findOne = (q) => {
  if (q.name) return Promise.resolve(users.find((u) => u.name === q.name && u.access.some((g) => g.role === q.access.$elemMatch.role)) || null); const u = q.$or ? users.find((x) => q.$or.some((c) => c.email && x.email === String(c.email).toLowerCase())) : null; const p = Promise.resolve(u || null); p.select = () => Promise.resolve(u || null); return p; };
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
  const G = (t, p) => request(app).get(`/api/execution/${p}`).set(A(t)), P = (t, p, b) => request(app).post(`/api/execution/${p}`).set(A(t)).send(b), U = (t, p, b) => request(app).patch(`/api/execution/${p}`).set(A(t)).send(b), D = (t, p) => request(app).delete(`/api/execution/${p}`).set(A(t));
  ok('head sees every project', (await G(head, 'projects')).body.data.length === 4);
  ok('engineer sees only own projects', (await G(eng, 'projects')).body.data.length === 2);
  ok('engineer cannot open another site → 404', (await G(eng, 'projects/PRJ-1001')).status === 404);
  ok('engineer cannot edit or add a project → 403', (await U(eng, 'projects/PRJ-1004', { priority: 'High' })).status === 403 && (await P(eng, 'projects', { projectName: 'x' })).status === 403);

  ok('engineer cannot review a handover → 403', (await P(eng, 'handovers/HO-2026-010/review', { decision: 'Accepted' })).status === 403);
  ok('rejecting a handover needs a reason', (await P(head, 'handovers/HO-2026-011/review', { decision: 'Rejected' })).status === 400);
  ok('handover rejected', (await P(head, 'handovers/HO-2026-011/review', { decision: 'Rejected', reason: 'No drawing' })).body.data.status === 'Rejected');
  const acc = await P(head, 'handovers/HO-2026-010/review', { decision: 'Accepted' });
  const made = (await G(head, `projects/${acc.body.projectId}`)).body.data.project;
  ok('accepting makes the project', acc.status === 200 && made.status === 'Not Started' && made.dueDate === '2027-02-02' && made.projectValue === 90000);
  ok('a handover is decided once', (await P(head, 'handovers/HO-2026-010/review', { decision: 'Accepted' })).status === 400);

  ok('assigning to an unknown member → 400', (await U(head, `projects/${made.id}`, { engineerName: 'Nobody' })).status === 400);
  const asg = await U(head, `projects/${made.id}`, { engineerName: 'SURESH' });
  ok('project assigned, with history', asg.status === 200 && asg.body.data.assignmentHistory.length === 1);

  ok('update needs work', (await P(eng, 'daily-reports', { projectId: made.id })).status === 400);
  ok('update refused on someone else\'s site', (await P(eng, 'daily-reports', { projectId: 'PRJ-1001', todaysWork: ['Erection Work'] })).status === 400);
  const up = await P(eng, 'daily-reports', { projectId: made.id, todaysWork: ['Erection Work', 'Made up'], status: 'Work In Progress', materialRequired: 'Bolts', engineerName: 'Someone' });
  ok('update saved under the engineer\'s own name', up.status === 201 && up.body.data.engineerName === 'SURESH' && up.body.data.todaysWork.length === 1 && up.body.data.materialStatus === 'Required');
  ok('project status follows the update', (await G(eng, `projects/${made.id}`)).body.data.project.status === 'Work In Progress');
  ok('engineer cannot delete an update → 403', (await D(eng, `daily-reports/${up.body.data.id}`)).status === 403);

  const mr = await P(eng, 'materials', { projectId: made.id, material: 'Anchor bolts', qty: '24', status: 'Approved', forwarded: true });
  ok('engineer\'s request waits for the head', mr.status === 201 && mr.body.data.status === 'Pending Head Approval' && mr.body.data.forwarded === false);
  ok('engineer cannot approve materials → 403', (await P(eng, `materials/${mr.body.data.ref}/decision`, { decision: 'Approved' })).status === 403);
  ok('unknown decision → 400', (await P(head, 'materials/MR-2026-004/decision', { decision: 'Whatever' })).status === 400);
  const dec = await P(head, 'materials/MR-2026-004/decision', { decision: 'Approved', qty: 5 });
  ok('head approves and forwards', dec.status === 200 && dec.body.data.status === 'Pending Approval' && dec.body.data.forwarded && dec.body.data.qty === 5);
  ok('a request is decided once', (await P(head, 'materials/MR-2026-004/decision', { decision: 'Rejected', reason: 'x' })).status === 400);
  ok('head request goes straight to Procurement', (await P(head, 'materials', { projectId: made.id, material: 'Paint' })).body.data.forwarded === true);
  ok('requester withdraws', (await D(eng, `materials/${mr.body.data.ref}`)).status === 200);

  const t = (await P(head, `projects/${made.id}/tasks`, { title: 'Footing', assignee: 'SURESH' })).body.data.dailyTasks[0];
  ok('member updates own task status only', (await U(eng, `projects/${made.id}/tasks/${t.id}`, { status: 'Done' })).body.data.dailyTasks[0].status === 'Done' && (await U(eng, `projects/${made.id}/tasks/${t.id}`, { title: 'x' })).status === 403);

  const dr = await P(eng, 'design-requests', { projectName: 'shed', designType: 'GA drawing', clientName: 'Ravi' });
  ok('design request raised from Execution', dr.status === 201 && dr.body.data.status === 'New' && dr.body.data.source === 'execution');
  ok('only Execution requests listed', (await G(head, 'design-requests')).body.data.length === 1);

  const d = (await G(head, 'dashboard')).body;
  ok('dashboard counts', d.projects.total === 5 && d.projects.completed === 1 && d.projects.delayed === 1 && d.handoversPending === 0 && d.updatesToday === 1 && d.openMaterial.length === 1);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
