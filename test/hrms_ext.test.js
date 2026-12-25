// HRMS extended entities — the newly-backed pages: Assets (CRUD), Allowance approvals,
// Complaint status, Payslip generate, Run Payroll.
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

const Asset = require('../src/models/hrms/Asset');
const Allowance = require('../src/models/hrms/Allowance');
const Complaint = require('../src/models/hrms/Complaint');
const Payslip = require('../src/models/hrms/Payslip');
const CounterMod = require('../src/models/sales/Counter');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));
patch(Asset, memModel([]));
patch(Allowance, memModel([{ _id: 'alw1', employee: 'Suriya M', claim: 300, status: 'Pending', type: 'petrol' }]));
patch(Complaint, memModel([{ _id: 'cmp1', subject: 'Broken AC', status: 'Open' }]));
patch(Payslip, memModel([{ _id: 'ps1', name: 'Monica R', period: 'December 2026', status: 'Pending' }]));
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
  await addUser({ name: 'HR Head', email: 'hr@x.com', password: 'x', access: [{ module: 'hrms', role: 'HR Head' }] });
  const token = (await request(app).post('/api/auth/login').send({ email: 'hr@x.com', password: 'x' })).body.token;
  const A = { Authorization: `Bearer ${token}` };
  const P = (p, b) => request(app).post(p).set(A).send(b);

  // Asset create / edit / delete
  const as = await P('/api/hrms/assets', { name: 'MacBook Pro 14"', type: 'Laptop', serial: 'C02XABC', emp: 'Suriya M', status: 'Assigned' });
  ok('Add asset persists (auto AST id)', as.status === 201 && /^AST/.test(as.body.data.assetId));
  const asEdit = await request(app).patch(`/api/hrms/assets/${as.body.data.assetId}`).set(A).send({ status: 'In Repair' });
  ok('Edit asset persists', asEdit.status === 200 && asEdit.body.data.status === 'In Repair');
  const asDel = await request(app).delete(`/api/hrms/assets/${as.body.data.assetId}`).set(A);
  ok('Delete asset succeeds', asDel.status === 200 && asDel.body.success === true);

  // Allowance decision
  const alAppr = await P('/api/hrms/allowances/alw1/decision', { decision: 'Approved' });
  ok('Allowance Approve sets approved amount', alAppr.status === 200 && alAppr.body.data.status === 'Approved' && alAppr.body.data.approvedAmt === 300);
  const alRej = await P('/api/hrms/allowances/alw1/decision', { decision: 'Rejected' });
  ok('Allowance Reject sets rejected amount', alRej.status === 200 && alRej.body.data.status === 'Rejected' && alRej.body.data.rejectedAmt === 300);

  // Complaint status
  const cStat = await P('/api/hrms/complaints/cmp1/status', { status: 'Resolved' });
  ok('Complaint status update persists', cStat.status === 200 && cStat.body.data.status === 'Resolved');

  // Payslip generate
  const gen = await P('/api/hrms/payslips/generate', { name: 'Ranganayagi S', employeeId: 'TES023', period: 'December 2026', salary: 36000 });
  ok('Generate payslip persists as Paid', gen.status === 201 && gen.body.data.status === 'Paid' && gen.body.data.name === 'Ranganayagi S');

  // Run payroll — marks pending payslips Paid
  const run = await P('/api/hrms/payroll/run', { period: 'December 2026' });
  ok('Run payroll marks pending Paid', run.status === 200 && run.body.success === true && run.body.modified >= 1);
  const psList = (await request(app).get('/api/hrms/payslips').set(A)).body.data;
  ok('No pending payslips remain for the period', !psList.some((p) => p.period === 'December 2026' && p.status !== 'Paid'));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
