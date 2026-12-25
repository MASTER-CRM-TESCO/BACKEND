// ERM CRUD + approvals test — endpoints the wired ERM UI calls (employee self-service:
// apply leave, permission, allowance, complaint, attendance-regularisation; manager approvals).
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

const Leave = require('../src/models/erm/Leave');
const Allowance = require('../src/models/erm/Allowance');
const Complaint = require('../src/models/erm/Complaint');
const AttendanceRequest = require('../src/models/erm/AttendanceRequest');
const Attendance = require('../src/models/erm/Attendance');
const Payslip = require('../src/models/erm/Payslip');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));
patch(Leave, memModel([]));
patch(Allowance, memModel([]));
patch(Complaint, memModel([]));
patch(AttendanceRequest, memModel([]));
patch(Attendance, memModel([]));
patch(Payslip, memModel([]));

const User = require('../src/models/User');
const users = [];
async function addUser(d) { const u = new User(d); u._id = new mongoose.Types.ObjectId(); u.password = await bcrypt.hash(d.password, 10); u.isActive = true; users.push(u); return u; }
User.findOne = (q) => { const u = q.$or ? users.find((x) => q.$or.some((c) => c.email && x.email === String(c.email).toLowerCase())) : null; const p = Promise.resolve(u || null); p.select = () => Promise.resolve(u || null); return p; };
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  \u2713', n); pass++; } else { console.log('  \u2717', n); fail++; } };
const login = async (e) => (await request(app).post('/api/auth/login').send({ email: e, password: 'x' })).body.token;

(async () => {
  await addUser({ name: 'Monica R', email: 'emp@x.com', employeeId: 'TES047', password: 'x', access: [{ module: 'erm', role: 'Employee' }] });
  await addUser({ name: 'Boss', email: 'mgr@x.com', employeeId: 'TES001', password: 'x', access: [{ module: 'erm', role: 'Manager' }] });
  const emp = await login('emp@x.com'), mgr = await login('mgr@x.com');
  const E = { Authorization: `Bearer ${emp}` }, M = { Authorization: `Bearer ${mgr}` };
  const Pe = (p, b) => request(app).post(p).set(E).send(b);

  // Apply Leave (self-stamped to TES047)
  const lv = await Pe('/api/erm/leaves', { leaveType: 'Casual Leave', startDate: '2026-12-20', endDate: '2026-12-22', halfDay: false, reason: 'Family function', dateRange: '2026-12-20 → 2026-12-22', status: 'Pending' });
  ok('Apply Leave persists, stamped to employee', lv.status === 201 && lv.body.data.employeeId === 'TES047' && lv.body.data.leaveType === 'Casual Leave');

  // Apply Permission (also a Leave row with leaveType Permission)
  const pm = await Pe('/api/erm/leaves', { leaveType: 'Permission', permissionType: 'Medical', date: '2026-12-22', startTime: '15:00', endTime: '17:00', reason: 'Doctor visit', status: 'Pending' });
  ok('Apply Permission persists', pm.status === 201 && pm.body.data.leaveType === 'Permission');

  // Submit Allowance
  const al = await Pe('/api/erm/allowances', { type: 'travel', from: 'Office HQ', to: 'Hosur', date: '2026-12-22', amount: 4800, notes: 'Client meeting', status: 'Pending' });
  ok('Submit Allowance persists', al.status === 201 && al.body.data.amount === 4800 && al.body.data.employeeId === 'TES047');

  // Submit Complaint
  const cm = await Pe('/api/erm/complaints', { subject: 'Broken AC', priority: 'High', description: 'AC on floor 3 not working', status: 'Open' });
  ok('Submit Complaint persists', cm.status === 201 && cm.body.data.subject === 'Broken AC');

  // Attendance regularisation request
  const ar = await Pe('/api/erm/attendance-requests', { date: '22-12-2026', reason: 'Regularisation request', status: 'Pending' });
  ok('Attendance regularisation request persists', ar.status === 201 && ar.body.data.employeeId === 'TES047');

  // Manager approves / rejects the leave
  const appr = await request(app).post(`/api/erm/leaves/${lv.body.data._id}/decision`).set(M).send({ decision: 'Approved' });
  ok('Manager Approve sets managerStatus', appr.status === 200 && appr.body.data.managerStatus === 'Approved');
  const rej = await request(app).post(`/api/erm/leaves/${pm.body.data._id}/decision`).set(M).send({ decision: 'Rejected' });
  ok('Manager Reject sets managerStatus', rej.status === 200 && rej.body.data.managerStatus === 'Rejected');

  // Employee may NOT decide (manager-only) → 403
  const forbid = await request(app).post(`/api/erm/leaves/${lv.body.data._id}/decision`).set(E).send({ decision: 'Approved' });
  ok('Employee cannot approve (403)', forbid.status === 403);

  // Scope: employee sees their own 2 leave rows
  ok('Employee sees only own leaves', (await request(app).get('/api/erm/leaves').set(E)).body.data.length === 2);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
