// HRMS and ERM share their records, so both are tested together: attendance rules, the manager
// then HR approvals, payroll, and who may see whom.
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { patch } = require('./helpers/memModel');
const A = require('../src/lib/attendance');
const { ymd } = require('../src/lib/dates');
const { parseReport } = require('../src/lib/payrollReport');

patch(require('../src/models/master/Notification'), []);
const staff = patch(require('../src/models/hrms/Employee'), [
  { employeeId: 'T1', firstName: 'Mala', lastName: 'M', email: 'mgr@x.com', role: 'manager', status: 'Active', salary: 50000, joiningDate: '2025-01-01', assignedTo: '' },
  { employeeId: 'T2', firstName: 'Ravi', lastName: 'K', email: 'emp@x.com', role: 'employee', status: 'Active', salary: 30000, pf: 1800, professionalTax: 200, joiningDate: '2025-01-01', assignedTo: 'Mala M', departmentName: 'Sales', designationTitle: 'Clerk' },
  { employeeId: 'T3', firstName: 'Other', lastName: 'P', email: 'oth@x.com', role: 'employee', status: 'Active', salary: 20000, joiningDate: '2025-01-01', assignedTo: 'Someone Else' },
  { employeeId: 'T4', firstName: 'Solo', lastName: 'S', email: 'solo@x.com', role: 'employee', status: 'Active', salary: 0, joiningDate: '2025-01-01', assignedTo: '' },
])._store;
for (const m of ['hrms/Department', 'hrms/Designation', 'hrms/Announcement', 'hrms/Asset', 'erm/Attendance', 'erm/AttendanceRequest', 'erm/Leave', 'erm/Allowance', 'erm/Complaint', 'erm/Payslip', 'erm/LocationPing']) {
  const Model = require(`../src/models/${m}`), mem = patch(Model, []), create = Model.create;
  Model.create = (d) => create({ ...new Model(d).toObject(), _id: String(new mongoose.Types.ObjectId()) }); // with the schema's defaults
  Object.assign(Model, { _store: mem._store });
}
const CounterMod = require('../src/models/sales/Counter');
let seq = 0; CounterMod.Counter.findByIdAndUpdate = () => Promise.resolve({ seq: ++seq });

const User = require('../src/models/User');
const users = [];
async function addUser(d) { const u = new User(d); u._id = new mongoose.Types.ObjectId(); u.password = await bcrypt.hash('x', 10); u.isActive = true; users.push(u); }
User.findOne = (q) => {
  const hit = (u, c) => Object.entries(c).every(([k, v]) => (k === '_id' ? String(u._id) !== String(v.$ne) : v instanceof RegExp ? v.test(u[k]) : String(u[k]).toLowerCase() === String(v).toLowerCase()));
  const u = users.find((x) => (q.$or ? q.$or.some((c) => hit(x, c)) : hit(x, q))) || null;
  const p = Promise.resolve(u); p.select = () => Promise.resolve(u); return p;
};
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.find = (q) => Promise.resolve(q && q.isSuperAdmin ? users.filter((u) => u.isSuperAdmin) : users);
User.prototype.save = async function () { if (!users.includes(this)) { this._id = new mongoose.Types.ObjectId(); this.password = await bcrypt.hash(this.password, 4); users.push(this); } return this; };

const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n); fail++; } };

(async () => {
  // ---- rules
  const at = (t) => new Date(`2026-12-22T${t}:00+05:30`);
  ok('10:00 on time, 10:05 late, 10:30 absent', A.checkInStatus(at('10:00')) === 'present' && A.checkInStatus(at('10:05')) === 'late' && A.checkInStatus(at('10:30')) === 'absent');
  ok('a short day is a half day unless permission was approved', A.dayStatusAtCheckout('present', 6, false) === 'halfday' && A.dayStatusAtCheckout('present', 6, true) === 'present' && A.dayStatusAtCheckout('late', 8, false) === 'late');
  const L = { _id: 'l', employeeId: 'T2', requestType: 'leave', startDate: '2026-12-22', endDate: '2026-12-23', managerStatus: 'Approved' }, range = { from: '2026-12-01', to: '2026-12-31' };
  ok('leave counts only after both approvals', A.overlay([], [{ ...L, status: 'pending' }], range).length === 0 && A.overlay([], [{ ...L, status: 'approved' }], range).length === 2);
  ok('HR mark wins over leave', A.overlay([{ employeeId: 'T2', date: '2026-12-22', status: 'absent', hrOverrideStatus: 'present' }], [{ ...L, status: 'approved' }], range)[0].status === 'present');
  const s = A.summarise([{ status: 'present', workedHours: 8 }], [], A.monthOf({ month: 12, year: 2026 }), '2026-12-07');
  ok('month: Sundays count as present, missing working days as absent', s.present === 2 && s.holiday === 1 && s.absent === 5);
  ok('payslip: half basic, half HRA, less PF and tax', A.payslipFor({ salary: 30000, pf: 1800, professionalTax: 200 }).netPay === 28000);
  const csv = await parseReport(Buffer.from('Tesco,,\nName,Designation,Present Days,Salary Advance,Salary Amount\nRavi K,Clerk,27DAYS,0,"28,000"\nUnknown,Clerk,20,0,5\nTotal,,,,1\n'), staff);
  ok('employee report read, unknown name left for HR', csv.type === 'employee' && csv.rows.length === 2 && csv.rows[0].employeeId === 'T2' && csv.rows[0].flags.length === 0 && !csv.rows[1].employeeId);
  const lab = await parseReport(Buffer.from('Employee Name,Working Days,Per Day Salary,OT Amount,Total Amount\nRavi K,10,500,250,5250\n'), staff);
  ok('labour report: days × rate + overtime', lab.type === 'labour' && lab.rows[0].totalGross === 5250 && lab.rows[0].flags.length === 0);

  // ---- routes
  await addUser({ name: 'HR', email: 'hr@x.com', employeeId: 'T9', password: 'x', access: [{ module: 'hrms', role: 'HR Admin' }] });
  await addUser({ name: 'Mala M', email: 'mgr@x.com', employeeId: 'T1', password: 'x', access: [{ module: 'erm', role: 'Manager' }, { module: 'erm', role: 'Employee' }] });
  await addUser({ name: 'Ravi K', email: 'emp@x.com', employeeId: 'T2', password: 'x', access: [{ module: 'erm', role: 'Employee' }] });
  await addUser({ name: 'Other P', email: 'oth@x.com', employeeId: 'T3', password: 'x', access: [{ module: 'erm', role: 'Employee' }] });
  await addUser({ name: 'Solo S', email: 'solo@x.com', employeeId: 'T4', password: 'x', access: [{ module: 'erm', role: 'Employee' }] });
  const as = async (email) => {
    const token = (await request(app).post('/api/auth/login').send({ email, password: 'x' })).body.token;
    return (m, p, b) => request(app)[m](`/api/${p}`).set({ Authorization: `Bearer ${token}` }).send(b);
  };
  const hr = await as('hr@x.com'), mgr = await as('mgr@x.com'), emp = await as('emp@x.com'), oth = await as('oth@x.com'), solo = await as('solo@x.com');
  const day = (n) => A.addDays(ymd(), n), month = { month: +ymd().slice(5, 7), year: +ymd().slice(0, 4) };

  ok('employees cannot open HRMS, HR without ERM cannot open ERM', (await emp('get', 'hrms/employees')).status === 403 && (await hr('get', 'erm/leaves')).status === 403);
  ok('manager pages closed to employees', (await emp('get', 'erm/team')).status === 403 && (await emp('get', 'erm/team/leaves')).status === 403);
  ok('manager sees only their own team', (await mgr('get', 'erm/team')).body.data.map((e) => e.employeeId).join() === 'T2');

  ok('check-in once', (await emp('post', 'erm/attendance/check-in', {})).status === 201 && (await emp('post', 'erm/attendance/check-in', {})).status === 409);
  ok('check-out after a few minutes is a half day', (await emp('post', 'erm/attendance/check-out', {})).body.data.status === 'halfday');
  ok('HR can mark a day but not in the future', (await hr('patch', 'hrms/attendance/mark', { employeeId: 'T3', date: ymd(), status: 'present' })).status === 200 && (await hr('patch', 'hrms/attendance/mark', { employeeId: 'T3', date: day(2), status: 'present' })).status === 400);
  ok('correction only within two days', (await emp('post', 'erm/attendance-requests', { date: day(-3), reason: 'x' })).status === 400 && (await emp('post', 'erm/attendance-requests', { date: day(-1), reason: 'x' })).status === 201);

  const leave = { requestType: 'leave', leaveType: 'Casual Leave', startDate: day(5), endDate: day(6), reason: 'Family' };
  const made = (await emp('post', 'erm/leaves', { ...leave, status: 'approved', managerStatus: 'Approved', employeeId: 'T3' })).body.data;
  ok('employee cannot approve through the form', made.status === 'pending' && !made.managerStatus && made.employeeId === 'T2');
  ok('overlapping dates refused', (await emp('post', 'erm/leaves', leave)).status === 409);
  ok('permission longer than two hours refused', (await emp('post', 'erm/leaves', { requestType: 'permission', permissionType: 'Personal', date: day(9), startTime: '10:00', endTime: '12:30', reason: 'x' })).status === 400);
  ok('HR waits for the manager', (await hr('post', `hrms/leave-requests/${made._id}/decision`, { decision: 'Approved' })).status === 409);
  ok('someone else’s request: not theirs to cancel or decide', (await oth('delete', `erm/leaves/${made._id}`)).status === 404 && (await oth('post', `erm/team/leaves/${made._id}/decision`, { decision: 'Approved' })).status === 403);
  ok('manager, then HR', (await mgr('post', `erm/team/leaves/${made._id}/decision`, { decision: 'Approved' })).status === 200 && (await hr('post', `hrms/leave-requests/${made._id}/decision`, { decision: 'Approved' })).body.data.status === 'approved');
  ok('reviewed requests cannot be cancelled', (await emp('delete', `erm/leaves/${made._id}`)).status === 409);
  const other = (await oth('post', 'erm/leaves', leave)).body.data;
  ok('a manager cannot decide for another team', (await mgr('post', `erm/team/leaves/${other._id}/decision`, { decision: 'Approved' })).status === 403);
  const alone = (await solo('post', 'erm/leaves', leave)).body.data;
  ok('without a manager HR decides alone', (await hr('post', `hrms/leave-requests/${alone._id}/decision`, { decision: 'Approved' })).status === 200);

  const claim = (await emp('post', 'erm/allowances', { type: 'travel', fromLocation: 'A', toLocation: 'B', date: ymd(), amount: 500 })).body.data;
  ok('manager cannot approve more than the claim', (await mgr('post', `erm/team/allowances/${claim._id}/decision`, { decision: 'Approved', approvedAmount: 600 })).status === 400);
  await mgr('post', `erm/team/allowances/${claim._id}/decision`, { decision: 'Approved', approvedAmount: 400 });
  ok('HR confirms the manager’s amount', (await hr('post', `hrms/allowances/${claim._id}/decision`, { decision: 'Approved' })).body.data.approvedAmount === 400);

  ok('payslip requested once', (await emp('post', 'erm/payslips/request', month)).status === 201 && (await emp('post', 'erm/payslips/request', month)).status === 409);
  const run = (await hr('post', 'hrms/payroll/generate', month)).body.data;
  ok('payroll skips people without a salary', run.generated === 3 && run.skipped.length === 1);
  ok('running again does not duplicate', (await hr('post', 'hrms/payroll/generate', month)).body.data.generated === 0);
  ok('employee reads own payslip only', (await emp('get', 'erm/payslips')).body.data.length === 1);
  const gone = (await hr('post', 'hrms/payroll/delete', month)).body.data;
  ok('deleting the month reopens the request', gone.deleted === 3 && gone.reopened === 1 && (await emp('get', 'erm/payslips')).body.data[0].status === 'pending');

  const person = { firstName: 'New', lastName: 'Joiner', username: 'newj', email: 'new@x.com', phone: '9840012345', joiningDate: ymd(), departmentName: 'Sales', designationTitle: 'Clerk', salary: 10000, employeeId: 'T10', assignedTo: 'Mala M', education: { degree: 'a', university: 'b', fieldOfStudy: 'c', graduationYear: '2020' } };
  ok('a new employee needs a password', (await hr('post', 'hrms/employees', person)).status === 400);
  ok('and gets a login', (await hr('post', 'hrms/employees', { ...person, password: 'longenough' })).status === 201 && users.some((u) => u.email === 'new@x.com' && u.canAccess('erm')));
  ok('same ID or email refused', (await hr('post', 'hrms/employees', { ...person, password: 'longenough' })).status === 409);
  ok('profile edit cannot touch salary or role', (await emp('patch', 'erm/profile', { phone: '9840099999', salary: 1, role: 'manager' })).body.data.salary === 30000 && staff.find((e) => e.employeeId === 'T2').role === 'employee');

  console.log(`\n[hrms_erm.test] ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
