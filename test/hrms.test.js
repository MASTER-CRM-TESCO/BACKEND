process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

const Employee = require('../src/models/hrms/Employee');
const Attendance = require('../src/models/hrms/Attendance');
const LeaveRequest = require('../src/models/hrms/LeaveRequest');
const Department = require('../src/models/hrms/Department');
const Designation = require('../src/models/hrms/Designation');
const Announcement = require('../src/models/hrms/Announcement');
const CounterMod = require('../src/models/sales/Counter');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));

const today = new Date().toISOString().slice(0, 10);
patch(Employee, memModel([
  { employeeId: 'EMP-1001', firstName: 'Praga', status: 'Active' },
  { employeeId: 'EMP-1002', firstName: 'Karthick', status: 'Active' },
  { employeeId: 'EMP-1004', firstName: 'Megana', status: 'On Leave' },
]));
patch(Attendance, memModel([
  { _id: 'a1', employeeName: 'Praga K', date: today, status: 'On Time' },
  { _id: 'a2', employeeName: 'Karthick M', date: today, status: 'Late' },
  { _id: 'a3', employeeName: 'Sathish R', date: today, status: 'Absent' },
]));
patch(LeaveRequest, memModel([
  { _id: 'l1', employeeName: 'Megana S', status: 'Pending' },
  { _id: 'l2', employeeName: 'Suresh A', status: 'Approved' },
]));
patch(Department, memModel([{ name: 'Sales' }, { name: 'Design' }, { name: 'Execution' }]));
patch(Designation, memModel([{ title: 'Site Engineer' }]));
patch(Announcement, memModel([{ _id: 'an1', title: 'Pongal' }]));
const seqs = {}; CounterMod.Counter.findByIdAndUpdate = (k) => { seqs[k] = (seqs[k] || 1000) + 1; return Promise.resolve({ seq: seqs[k] }); };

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
  await addUser({ name: 'HR', email: 'hr@x.com', password: 'x', access: [{ module: 'hrms', role: 'HR Admin' }] });
  await addUser({ name: 'Sales', email: 'sales@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Coordinator' }] });
  const hr = await login('hr@x.com'), sales = await login('sales@x.com');
  const A = (t) => ({ Authorization: `Bearer ${t}` });

  ok('sales user cannot access hrms → 403', (await request(app).get('/api/hrms/employees').set(A(sales))).status === 403);
  ok('employees list = 3', (await request(app).get('/api/hrms/employees').set(A(hr))).body.data.length === 3);

  const ne = await request(app).post('/api/hrms/employees').set(A(hr)).send({ firstName: 'New', lastName: 'Hire' });
  ok('create employee → auto EMP id', ne.status === 201 && /^EMP-/.test(ne.body.data.employeeId));

  const ld = await request(app).post('/api/hrms/leave-requests/l1/decision').set(A(hr)).send({ decision: 'Approved' });
  ok('approve leave request', ld.status === 200 && ld.body.data.status === 'Approved');
  const lmiss = await request(app).post('/api/hrms/leave-requests/zzz/decision').set(A(hr)).send({ decision: 'Rejected' });
  ok('leave decision 404 for missing id', lmiss.status === 404);

  const dash = (await request(app).get('/api/hrms/dashboard').set(A(hr))).body;
  ok('dashboard: employee totals', dash.employees.total >= 3 && dash.employees.onLeave === 1);
  ok('dashboard: departments count', dash.departments.total === 3);
  ok('dashboard: pending leave requests', dash.leaveRequests.pending >= 0 && dash.leaveRequests.total === 2);
  ok('dashboard: today attendance present/late/absent', dash.attendanceToday.present === 2 && dash.attendanceToday.late === 1 && dash.attendanceToday.absent === 1);

  ok('announcements list', (await request(app).get('/api/hrms/announcements').set(A(hr))).body.data.length === 1);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
