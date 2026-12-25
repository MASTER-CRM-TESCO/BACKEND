// HRMS CRUD + approvals test — endpoints the wired HRMS UI calls (add employee, department
// add/delete, designation add/delete, announcement add, leave approve/reject, employee delete).
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { memModel } = require('./helpers/memModel');

const Employee = require('../src/models/hrms/Employee');
const Department = require('../src/models/hrms/Department');
const Designation = require('../src/models/hrms/Designation');
const Announcement = require('../src/models/hrms/Announcement');
const LeaveRequest = require('../src/models/hrms/LeaveRequest');
const Attendance = require('../src/models/hrms/Attendance');
const CounterMod = require('../src/models/sales/Counter');
const patch = (M, m) => ['find', 'findOne', 'create', 'findOneAndUpdate', 'findOneAndDelete', 'findByIdAndUpdate', 'updateMany'].forEach((k) => (M[k] = m[k]));
patch(Employee, memModel([{ employeeId: 'TES026', fullName: 'Pragatheeswaran M', status: 'Active' }]));
patch(Department, memModel([]));
patch(Designation, memModel([]));
patch(Announcement, memModel([]));
patch(Attendance, memModel([]));
patch(LeaveRequest, memModel([{ _id: 'lr1', employeeName: 'Balasundharam', leaveType: 'Earned Leave', status: 'Pending' }]));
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

  // Add Employee (mapped add-employee payload, no employeeId -> auto EMP id)
  const emp = await P('/api/hrms/employees', { firstName: 'New', lastName: 'Hire', fullName: 'New Hire', email: 'nh@x.com', departmentName: 'Execution', designationTitle: 'Site Engineer', assignedTo: 'Vimal R', status: 'Active' });
  ok('Add employee persists (auto EMP id)', emp.status === 201 && /^EMP/.test(emp.body.data.employeeId));

  // Department add + delete
  const dep = await P('/api/hrms/departments', { name: 'Procurement', manager: 'Karthik', count: 5, status: 'Active' });
  ok('Add department persists', dep.status === 201 && dep.body.data.name === 'Procurement');
  const depDel = await request(app).delete(`/api/hrms/departments/${dep.body.data._id}`).set(A);
  ok('Delete department succeeds', depDel.status === 200 && depDel.body.success === true);

  // Designation add + delete
  const des = await P('/api/hrms/designations', { title: 'Project Engineer', dept: 'Execution', count: 3 });
  ok('Add designation persists', des.status === 201 && des.body.data.title === 'Project Engineer');
  const desDel = await request(app).delete(`/api/hrms/designations/${des.body.data._id}`).set(A);
  ok('Delete designation succeeds', desDel.status === 200 && desDel.body.success === true);

  // Announcement add
  const ann = await P('/api/hrms/announcements', { title: 'Holiday Notice', category: 'General', priority: 'Low', description: 'Office closed 25th Dec', postedBy: 'HR' });
  ok('Post announcement persists', ann.status === 201 && ann.body.data.title === 'Holiday Notice');

  // Leave decision approve / reject
  const appr = await P('/api/hrms/leave-requests/lr1/decision', { decision: 'Approved' });
  ok('Leave Approve persists', appr.status === 200 && appr.body.data.status === 'Approved');
  const rej = await P('/api/hrms/leave-requests/lr1/decision', { decision: 'Rejected' });
  ok('Leave Reject persists', rej.status === 200 && rej.body.data.status === 'Rejected');

  // Employee delete (by employeeId)
  const empDel = await request(app).delete(`/api/hrms/employees/${emp.body.data.employeeId}`).set(A);
  ok('Delete employee (by employeeId) succeeds', empDel.status === 200 && empDel.body.success === true);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
