process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

const Attendance = require('../src/models/erm/Attendance');
const Leave = require('../src/models/erm/Leave');
const Allowance = require('../src/models/erm/Allowance');
const Complaint = require('../src/models/erm/Complaint');
const Payslip = require('../src/models/erm/Payslip');
const AttendanceRequest = require('../src/models/erm/AttendanceRequest');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));

const month = new Date().toISOString().slice(0, 7);
patch(Attendance, memModel([
  { _id: 'at1', employeeId: 'EMP-1003', date: `${month}-01`, status: 'present' },
  { _id: 'at2', employeeId: 'EMP-1003', date: `${month}-02`, status: 'present' },
  { _id: 'at3', employeeId: 'EMP-1005', date: `${month}-05`, status: 'late' },
]));
patch(Leave, memModel([
  { _id: 'lv1', employeeId: 'EMP-1003', status: 'pending', managerStatus: '' },
  { _id: 'lv2', employeeId: 'EMP-1005', status: 'pending', managerStatus: 'Approved' },
]));
patch(Allowance, memModel([
  { _id: 'al1', employeeId: 'EMP-1003', status: 'pending', managerStatus: '' },
  { _id: 'al2', employeeId: 'EMP-1005', status: 'pending', managerStatus: 'Approved' },
]));
patch(Complaint, memModel([{ _id: 'c1', employeeId: 'EMP-1003', status: 'open' }]));
patch(Payslip, memModel([{ _id: 'p1', employeeId: 'EMP-1003', month: 11, year: 2026 }]));
patch(AttendanceRequest, memModel([{ _id: 'ar1', employeeId: 'EMP-1005', status: 'pending', managerStatus: '' }]));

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
  await addUser({ name: 'Sathish R', email: 'emp@x.com', employeeId: 'EMP-1003', password: 'x', access: [{ module: 'erm', role: 'Employee' }] });
  await addUser({ name: 'Boss', email: 'mgr@x.com', employeeId: 'EMP-1001', password: 'x', access: [{ module: 'erm', role: 'Manager' }] });
  await addUser({ name: 'Sales', email: 'sales@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Coordinator' }] });
  const emp = await login('emp@x.com'), mgr = await login('mgr@x.com'), sales = await login('sales@x.com');
  const A = (t) => ({ Authorization: `Bearer ${t}` });

  ok('sales user cannot access erm → 403', (await request(app).get('/api/erm/leaves').set(A(sales))).status === 403);

  // Scoping: employee sees only own rows
  ok('employee sees only own 2 attendance rows', (await request(app).get('/api/erm/attendance').set(A(emp))).body.data.length === 2);
  ok('manager sees all 3 attendance rows', (await request(app).get('/api/erm/attendance').set(A(mgr))).body.data.length === 3);
  ok('employee sees only own 1 leave', (await request(app).get('/api/erm/leaves').set(A(emp))).body.data.length === 1);

  // Submission is stamped to the employee, never spoofed
  const sub = await request(app).post('/api/erm/leaves').set(A(emp)).send({ requestType: 'leave', leaveType: 'Sick Leave', reason: 'Fever', employeeId: 'EMP-9999' });
  ok('employee leave submission is stamped to self (no spoof)', sub.status === 201 && sub.body.data.employeeId === 'EMP-1003' && sub.body.data.employeeName === 'Sathish R');

  // Manager approval
  const emptyDec = await request(app).post('/api/erm/leaves/lv1/decision').set(A(emp)).send({ decision: 'Approved' });
  ok('employee cannot approve → 403', emptyDec.status === 403);
  const dec = await request(app).post('/api/erm/leaves/lv1/decision').set(A(mgr)).send({ decision: 'Approved' });
  ok('manager approves a leave (managerStatus + by)', dec.status === 200 && dec.body.data.managerStatus === 'Approved' && dec.body.data.managerStatusBy === 'Boss');

  // Dashboards
  const ed = (await request(app).get('/api/erm/dashboard').set(A(emp))).body;
  ok('employee dashboard scope=self', ed.scope === 'self' && ed.attendance.presentThisMonth === 2);
  // EMP-1003 now has 2 leaves (seeded lv1 + the one submitted above)
  ok('employee dashboard own leaves/allowances/complaints', ed.leaves.total === 2 && ed.allowances.total === 1 && ed.complaints.open === 1);
  const md = (await request(app).get('/api/erm/dashboard').set(A(mgr))).body;
  ok('manager dashboard scope=team with awaitingManager counts', md.scope === 'team' && md.awaitingManager && typeof md.awaitingManager.leaves === 'number');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
