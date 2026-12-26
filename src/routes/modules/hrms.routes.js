// HRMS: HR maintains the staff directory and decides on what employees file in ERM. Both
// modules work on the same records. Everyone with HRMS access is HR.
const express = require('express');
const router = express.Router();
const Employee = require('../../models/hrms/Employee');
const Department = require('../../models/hrms/Department');
const Designation = require('../../models/hrms/Designation');
const Announcement = require('../../models/hrms/Announcement');
const Asset = require('../../models/hrms/Asset');
const Attendance = require('../../models/erm/Attendance');
const AttendanceRequest = require('../../models/erm/AttendanceRequest');
const Leave = require('../../models/erm/Leave');
const Allowance = require('../../models/erm/Allowance');
const Complaint = require('../../models/erm/Complaint');
const Payslip = require('../../models/erm/Payslip');
const LocationPing = require('../../models/erm/LocationPing');
const User = require('../../models/User');
const { crud, handle, HttpError, byId } = require('../../lib/crud');
const { blank, check } = require('../../lib/validate');
const { assertNameFree, assertPassword } = require('../../lib/accounts');
const { notify } = require('../../lib/notify');
const { ymd } = require('../../lib/dates');
const { inr } = require('../../lib/money');
const A = require('../../lib/attendance');
const S = require('../../lib/staff');
const R = require('../../lib/requests');
const { parseReport, payslipOf } = require('../../lib/payrollReport');

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const working = async () => (await Employee.find({})).filter(S.isWorking);
const byEmployee = (list) => Object.fromEntries(list.map((x) => [x.employeeId, x]));
const dateOf = (v) => { const d = String(v || ymd()); if (!A.isDate(d)) throw new HttpError(400, 'Choose a valid date.'); return d; };

router.get('/context', (req, res) => res.json({ success: true, module: 'hrms', roles: req.user.rolesIn('hrms'), isSuperAdmin: req.user.isSuperAdmin }));

// ---------------------------------------------------------------- employees
const OWNED = [Attendance, AttendanceRequest, Leave, Allowance, Complaint, Payslip, LocationPing];
const EDUCATION = { degree: 'Degree', university: 'University', fieldOfStudy: 'Field of study', graduationYear: 'Graduation year' };

async function checkEmployee(b, prev) {
  const v = (k) => (k in b ? b[k] : prev && prev[k]);
  if ('username' in b && !/^[a-z0-9_.-]{3,30}$/i.test(String(b.username || ''))) throw new HttpError(400, 'Username needs 3 to 30 letters, numbers, dots, dashes or underscores.');
  if ('firstName' in b && String(b.firstName || '').trim().length < 2) throw new HttpError(400, 'First name needs at least 2 letters.');
  if ('employeeId' in b && !/^[A-Z0-9][A-Z0-9-]{1,19}$/i.test(String(b.employeeId).trim())) throw new HttpError(400, 'Employee ID can use letters, numbers and dashes only.');
  const not = prev ? { _id: { $ne: prev._id } } : {};
  for (const [k, label] of [['employeeId', 'Employee ID'], ['email', 'Email'], ['username', 'Username']]) {
    if (!(k in b) || blank(b[k])) continue;
    b[k] = k === 'employeeId' ? S.idOf(b[k]) : String(b[k]).trim().toLowerCase();
    if (await Employee.findOne({ ...not, [k]: b[k] })) throw new HttpError(409, `${label} ${b[k]} already belongs to another employee.`);
  }
  if (b.assignedTo) {
    if (S.key(b.assignedTo) === S.key(S.nameOf({ firstName: v('firstName'), lastName: v('lastName') }))) throw new HttpError(400, 'An employee cannot be their own manager.');
    if (prev && S.downline(await Employee.find({}), S.nameOf(prev)).some((t) => S.key(S.nameOf(t.emp)) === S.key(b.assignedTo))) throw new HttpError(400, `${b.assignedTo} already reports to this employee.`);
  }
}
// A department or designation that is not in the list yet is added to it.
async function addToLists(e) {
  if (e.departmentName && !(await Department.find({})).some((d) => same(d.name, e.departmentName))) await Department.create({ name: e.departmentName.trim() });
  if (e.designationTitle && !(await Designation.find({})).some((d) => same(d.title, e.designationTitle))) await Designation.create({ title: e.designationTitle.trim(), dept: e.departmentName || '' });
}

crud(router, 'employees', Employee, {
  idField: 'employeeId', idPrefix: 'EMP', idStart: 1000, ownId: /^[A-Z0-9][A-Z0-9-]{1,19}$/, counterKey: 'hrms_employees', lockId: false, locked: ['lastLocation'],
  rules: {
    firstName: ['required'], lastName: ['required'], username: ['required'], email: ['required', 'email'], phone: ['required', 'phone'], joiningDate: ['required', 'date'], dob: ['date'],
    departmentName: ['required'], designationTitle: ['required'], salary: ['required', 'amount'], pf: ['amount'], professionalTax: ['amount'],
    employmentType: [['Full-time', 'Part-time', 'Contract', 'Intern']], status: [['Active', 'Inactive', 'On Leave', 'Terminated']], role: [['employee', 'manager', 'hr', 'admin']],
  },
  labels: { departmentName: 'Department', designationTitle: 'Designation', employeeId: 'The employee ID' },
  before: {
    async create(b, req) {
      for (const [k, label] of Object.entries(EDUCATION)) if (blank((b.education || {})[k])) throw new HttpError(400, `${label} is required.`);
      if (!b.role) b.role = 'employee';
      const missing = ['firstName', 'lastName', 'username', 'email', 'phone', 'joiningDate', 'departmentName', 'designationTitle', 'salary'].some((k) => blank(b[k]));
      if (missing) return; // the rules name the missing field
      req.login = await S.findLogin({ ...b, employeeId: (req.body || {}).employeeId });
      if (!req.login) { assertPassword((req.body || {}).password); await assertNameFree(S.nameOf(b)); }
      await checkEmployee(b);
    },
    async update(b, prev, req) {
      if ('employeeId' in b && blank(b.employeeId)) delete b.employeeId;
      if ('username' in b && blank(b.username) && !prev.username) delete b.username; // records from before usernames
      await checkEmployee(b, prev);
      const next = { ...(prev.toObject ? prev.toObject() : prev), ...b };
      const err = check(b, { firstName: ['required'], lastName: ['required'], email: ['required', 'email'], phone: ['required', 'phone'], departmentName: ['required'], designationTitle: ['required'], salary: ['required', 'amount'], status: [['Active', 'Inactive', 'On Leave', 'Terminated']] }, { partial: true, labels: { departmentName: 'Department', designationTitle: 'Designation' } });
      if (err) throw new HttpError(400, err);
      await S.syncLogin(next, prev, req.user); // first, so a refused login change leaves the record alone
    },
  },
  after: {
    async create(emp, req) {
      try { if (req.login) await S.linkLogin(req.login, emp); else await S.createLogin(emp, req.body.password); } catch (e) { await Employee.findOneAndDelete({ _id: emp._id }); throw e; }
      await addToLists(emp);
      S.notifyEmployee(emp.employeeId, { type: 'info', title: 'Welcome to Tesco Structures', message: 'Your employee account is ready.', link: '/erm/profile' });
      if (emp.assignedTo) S.notifyManager(emp, { type: 'info', title: 'New team member', message: `${S.nameOf(emp)} (${emp.employeeId}) now reports to you.` });
    },
    async update(emp, old) {
      await addToLists(emp);
      const was = S.nameOf(old), now = S.nameOf(emp);
      if (emp.employeeId !== old.employeeId) {
        for (const M of [...OWNED, Asset]) await M.updateMany({ employeeId: old.employeeId }, { employeeId: emp.employeeId });
      }
      if (was !== now) {
        for (const M of [Attendance, AttendanceRequest, Leave, Allowance, Complaint, Payslip]) await M.updateMany({ employeeId: emp.employeeId }, { employeeName: now });
        await Asset.updateMany({ employeeId: emp.employeeId }, { emp: now });
        await Employee.updateMany({ assignedTo: was }, { assignedTo: now });
        await Department.updateMany({ manager: was }, { manager: now });
      }
      if (emp.role === 'manager' && old.role !== 'manager') S.notifyEmployee(emp.employeeId, { type: 'info', title: 'You have been promoted to Manager', message: 'Manager Access is now open to you. Sign in again if you do not see it.', link: '/erm/manager-access' });
      if (emp.role === 'employee' && old.role === 'manager') await Employee.updateMany({ assignedTo: now }, { assignedTo: '' });
      if (emp.assignedTo && emp.assignedTo !== old.assignedTo) S.notifyManager(emp, { type: 'info', title: 'New team member', message: `${now} (${emp.employeeId}) now reports to you.` });
    },
    async remove(emp) {
      for (const M of OWNED) await M.deleteMany({ employeeId: emp.employeeId });
      await Asset.updateMany({ employeeId: emp.employeeId, status: 'Assigned' }, { employeeId: '', emp: '', status: 'Available', returnedDate: ymd() });
      await Employee.updateMany({ assignedTo: S.nameOf(emp) }, { assignedTo: '' });
      const user = await S.loginOf(emp);
      if (!user || user.isSuperAdmin) return;
      if (S.onlyErm(user)) await User.findByIdAndDelete(user._id);
      else { user.access = user.access.filter((g) => g.module !== 'erm'); await user.save(); }
    },
  },
});
router.post('/employees/:id/password', handle(async (req, res) => {
  const emp = await Employee.findOne(byId(req.params.id, 'employeeId'));
  if (!emp) throw new HttpError(404, 'Employee not found.');
  await S.setPassword(emp, req.body && req.body.newPassword, req.user);
  res.json({ success: true });
}));

// Who can be chosen as "Reports to": employees marked as managers, and the MDs.
router.get('/managers', handle(async (req, res) => {
  const [emps, mds] = await Promise.all([Employee.find({ role: 'manager' }), User.find({ isSuperAdmin: true })]);
  const list = [...emps.filter(S.isWorking).map((e) => ({ name: S.nameOf(e), title: e.designationTitle, employeeId: e.employeeId })), ...mds.filter((u) => u.isActive !== false).map((u) => ({ name: u.name, title: u.designation || 'Managing Director', employeeId: u.employeeId }))];
  ok(res, list.filter((m, i) => list.findIndex((x) => same(x.name, m.name)) === i));
}));

// ---------------------------------------------------------------- departments, designations
const counted = (path, Model, count) => router.get(`/${path}`, handle(async (req, res) => {
  const [rows, emps] = await Promise.all([Model.find({}).sort({ createdAt: -1 }), working()]);
  ok(res, rows.map((r) => ({ ...(r.toObject ? r.toObject() : r), count: emps.filter((e) => count(r, e)).length })));
}));
counted('departments', Department, (d, e) => same(d.name, e.departmentName));
counted('designations', Designation, (d, e) => same(d.title, e.designationTitle) && (!d.dept || same(d.dept, e.departmentName)));

crud(router, 'departments', Department, {
  idField: '_id', rules: { name: ['required'], status: [['Active', 'Inactive']] }, labels: { name: 'Department name' },
  before: {
    async create(b) { if ((await Department.find({})).some((d) => same(d.name, b.name))) throw new HttpError(409, `${b.name} already exists.`); },
    async update(b, prev) { if (b.name && (await Department.find({})).some((d) => String(d._id) !== String(prev._id) && same(d.name, b.name))) throw new HttpError(409, `${b.name} already exists.`); },
    async remove(d) { const n = (await working()).filter((e) => same(e.departmentName, d.name)).length; if (n) throw new HttpError(409, `${n} ${n === 1 ? 'employee is' : 'employees are'} in ${d.name}. Move them first.`); },
  },
  after: { async update(d, old) { if (d.name !== old.name) { await Employee.updateMany({ departmentName: old.name }, { departmentName: d.name }); await Designation.updateMany({ dept: old.name }, { dept: d.name }); } } },
});
const sameJob = (b, d) => same(d.title, b.title) && same(d.dept, b.dept);
crud(router, 'designations', Designation, {
  idField: '_id', rules: { title: ['required'], minSalary: ['amount'], maxSalary: ['amount'] }, labels: { title: 'Job title' },
  before: {
    async create(b) { if ((await Designation.find({})).some((d) => sameJob(b, d))) throw new HttpError(409, `${b.title} already exists in this department.`); },
    async update(b, prev) { const n = { title: prev.title, dept: prev.dept, ...b }; if ((await Designation.find({})).some((d) => String(d._id) !== String(prev._id) && sameJob(n, d))) throw new HttpError(409, `${n.title} already exists in this department.`); },
  },
  after: { async update(d, old) { if (d.title !== old.title) await Employee.updateMany({ designationTitle: old.title, ...(old.dept ? { departmentName: old.dept } : {}) }, { designationTitle: d.title }); } },
});

// ---------------------------------------------------------------- assets
async function checkAsset(b, prev) {
  const v = (k) => (k in b ? b[k] : prev ? prev[k] : undefined);
  if ('serial' in b && !blank(b.serial)) {
    const hit = (await Asset.find({ serial: String(b.serial).trim() })).find((a) => !prev || String(a._id) !== String(prev._id));
    if (hit) throw new HttpError(409, `Serial number ${b.serial} is already used by ${hit.assetId || hit.name}.`);
  }
  if (b.employeeId) {
    const emp = await Employee.findOne({ employeeId: S.idOf(b.employeeId) });
    if (!emp) throw new HttpError(400, 'Choose an employee from the list.');
    b.emp = S.nameOf(emp);
    if (!('status' in b) || b.status === 'Available') b.status = 'Assigned';
    if (blank(v('issuedDate'))) b.issuedDate = ymd();
  } else if ('employeeId' in b) { b.emp = ''; if (v('status') === 'Assigned') b.status = 'Available'; }
  if (v('status') === 'Assigned' && blank(v('employeeId'))) throw new HttpError(400, 'Choose the employee who has this asset.');
  if (b.status === 'Available' && prev && prev.employeeId) Object.assign(b, { employeeId: '', emp: '', returnedDate: b.returnedDate || ymd() });
}
const tellAsset = (a) => S.notifyEmployee(a.employeeId, { type: 'asset', title: 'Asset assigned to you', message: `${a.name}${a.serial ? ` (${a.serial})` : ''}`, link: '/erm/profile' });
crud(router, 'assets', Asset, {
  idField: 'assetId', idPrefix: 'AST', pad: 3, counterKey: 'hrms_assets', locked: ['emp'],
  rules: { name: ['required'], serial: ['required'], type: [['Laptop', 'Monitor', 'Mouse', 'Keyboard', 'ID Card', 'PC', 'Mobile with SIM', 'SIM Card', 'Other']], condition: [['New', 'Good', 'Fair', 'Poor']], status: [['Assigned', 'Available', 'Under Repair', 'Retired', 'Lost']], issuedDate: ['date'] },
  labels: { name: 'Asset name', serial: 'Serial number' },
  before: { create: (b) => checkAsset(b), update: checkAsset },
  after: { create: (a) => { if (a.employeeId) tellAsset(a); }, update: (a, old) => { if (a.employeeId && a.employeeId !== old.employeeId) tellAsset(a); } },
});

// ---------------------------------------------------------------- announcements
crud(router, 'announcements', Announcement, {
  idField: '_id', query: () => ({ scope: { $ne: 'team' } }), locked: ['scope', 'audienceIds', 'postedBy', 'postedById', 'readBy', 'publishDate'],
  rules: { title: ['required'], description: ['required'], category: [['General', 'HR', 'Policy', 'Event', 'Holiday', 'Training', 'Benefits', 'Office', 'Other']], priority: [['Low', 'Medium', 'Normal', 'High', 'Urgent']] },
  labels: { description: 'Message' },
  before: { create: (b, req) => { b.postedBy = req.user.name; b.scope = 'company'; b.publishDate = new Date(); } },
  after: { create: (a) => { notify('erm', { roles: ['Employee', 'Manager'], type: 'announcement', title: a.title, message: String(a.description).slice(0, 200), link: '/erm/notifications?tab=announcements' }); } },
});

// ---------------------------------------------------------------- attendance
// Everyone's day. Someone without an entry is absent, unless the day is a holiday or to come.
async function roster(date) {
  const emps = await working();
  const { rows } = await S.attendanceFor(date, date);
  const by = byEmployee(rows), none = A.isHoliday(date) ? 'holiday' : date > ymd() ? '' : 'absent';
  return emps.filter((e) => !e.joiningDate || e.joiningDate <= date || by[e.employeeId]).map((e) => {
    const r = by[e.employeeId] || {};
    return {
      employeeId: e.employeeId, name: S.nameOf(e), role: e.designationTitle, department: e.departmentName, email: e.email, date,
      checkIn: r.checkIn || null, checkOut: r.checkOut || null, workedHours: r.workedHours || 0, status: r.status || none, hasPermission: !!r.hasPermission,
      hrOverride: !!r.hrOverrideStatus, hrOverrideNote: r.hrOverrideNote || '', leaveType: r.leaveType || '',
    };
  });
}
const tally = (rows) => {
  const n = (s) => rows.filter((r) => r.status === s).length;
  return { total: rows.length, present: n('present') + n('late'), late: n('late'), absent: n('absent'), leave: n('leave'), permission: rows.filter((r) => r.hasPermission).length, halfDay: n('halfday') };
};
router.get('/attendance', handle(async (req, res) => {
  const date = dateOf(req.query.date), rows = await roster(date);
  res.json({ success: true, data: rows, counts: tally(rows), date, holiday: A.isHoliday(date) });
}));
router.get('/attendance/person', handle(async (req, res) => {
  const m = A.monthOf(req.query), id = S.idOf(req.query.employeeId);
  const { rows, leaves } = await S.attendanceFor(m.from, m.to, [id]);
  ok(res, { rows: rows.sort((a, b) => b.date.localeCompare(a.date)), summary: A.summarise(rows, leaves, m) });
}));
const MARKS = { present: 'Present', late: 'Late', halfday: 'Half Day', absent: 'Absent' };
router.patch('/attendance/mark', handle(async (req, res) => {
  const { employeeId, status, note } = req.body || {};
  const date = dateOf((req.body || {}).date), emp = await Employee.findOne({ employeeId: S.idOf(employeeId) });
  if (!emp) throw new HttpError(404, 'Employee not found.');
  if (!MARKS[status]) throw new HttpError(400, 'Choose Present, Late, Half Day or Absent.');
  if (date > ymd()) throw new HttpError(400, 'Attendance cannot be marked for a future date.');
  const set = { hrOverrideStatus: status, hrOverrideNote: String(note || '').trim(), hrOverrideBy: req.user.name, hrOverrideAt: new Date() };
  const row = await Attendance.findOne({ employeeId: emp.employeeId, date });
  const saved = row ? await Attendance.findOneAndUpdate({ _id: row._id }, set, { new: true }) : await Attendance.create({ employeeId: emp.employeeId, employeeName: S.nameOf(emp), date, status, ...set });
  S.notifyEmployee(emp.employeeId, { type: 'attendance', title: `Attendance marked ${MARKS[status]}`, message: `${R.dmy(date)}, by HR.${set.hrOverrideNote ? ` ${set.hrOverrideNote}` : ''}`, link: '/erm/attendance' });
  ok(res, saved);
}));

// ---------------------------------------------------------------- requests from employees
const withStaff = async (rows) => {
  const by = byEmployee(await Employee.find({}));
  return rows.map((r) => { const o = r.toObject ? r.toObject() : { ...r }, e = by[o.employeeId]; return { ...o, department: e ? e.departmentName : '', designation: e ? e.designationTitle : '', managerName: e ? e.assignedTo : '' }; });
};
const PATHS = { 'leave-requests': 'leaves', allowances: 'allowances', 'attendance-requests': 'attendance-requests' };
for (const [path, kind] of Object.entries(PATHS)) {
  const { Model } = R.KINDS[kind];
  router.get(`/${path}`, handle(async (req, res) => {
    const { status, from, to } = req.query;
    let rows = await Model.find(status ? { status: String(status) } : {}).sort({ createdAt: -1 }).limit(5000);
    if (from && to) rows = rows.filter((r) => (r.startDate || r.date) <= to && (r.endDate || r.date) >= from);
    ok(res, await withStaff(rows));
  }));
  router.post(`/${path}/:id/decision`, handle(async (req, res) => ok(res, await R.hrDecision(kind, await R.load(kind, req.params.id), req.body || {}, req.user.name))));
}
// HR may record a manager's answer on leave that the manager has not entered.
router.post('/leave-requests/:id/manager-status', handle(async (req, res) => ok(res, await R.managerDecision('leaves', await R.load('leaves', req.params.id), req.body || {}, `${req.user.name} (HR)`))));

// ---------------------------------------------------------------- complaints
router.get('/complaints', handle(async (req, res) => ok(res, await withStaff(await Complaint.find({}).sort({ createdAt: -1 }).limit(5000)))));
router.patch('/complaints/:id', handle(async (req, res) => {
  const b = req.body || {}, set = {};
  if (b.status !== undefined) { if (!['open', 'in-progress', 'resolved', 'closed'].includes(b.status)) throw new HttpError(400, 'Choose a valid status.'); set.status = b.status; }
  if (b.priority !== undefined) { if (!['low', 'medium', 'high', 'critical'].includes(b.priority)) throw new HttpError(400, 'Choose a valid priority.'); set.priority = b.priority; }
  if (b.hrResponse !== undefined) { if (String(b.hrResponse).length > 1000) throw new HttpError(400, 'The reply can have at most 1000 characters.'); set.hrResponse = String(b.hrResponse).trim(); if (set.hrResponse) set.respondedAt = new Date(); }
  const old = await Complaint.findOne(byId(req.params.id, '_id'));
  if (!old) throw new HttpError(404, 'Complaint not found.');
  const was = { status: old.status, reply: old.hrResponse || '' };
  const doc = await Complaint.findOneAndUpdate({ _id: old._id }, set, { new: true });
  if (set.status && set.status !== was.status || set.hrResponse && set.hrResponse !== was.reply) S.notifyEmployee(doc.employeeId, { type: 'complaint', title: `Update on "${doc.subject}"`, message: `Status: ${doc.status.replace('-', ' ')}.${set.hrResponse && set.hrResponse !== was.reply ? ` HR: ${set.hrResponse}` : ''}`, link: '/erm/raise-complaint' });
  ok(res, doc);
}));

// ---------------------------------------------------------------- payroll
const period = (o) => ({ month: o.month, year: o.year });
async function savePayslip(emp, m, slip, source) {
  const doc = { employeeId: emp.employeeId, employeeName: S.nameOf(emp), ...period(m), monthLabel: m.label, status: 'processed', source, earnings: slip.earnings, deductions: slip.deductions, totalGross: slip.totalGross, totalDeductions: slip.totalDeductions, netPay: slip.netPay };
  const old = await Payslip.findOne({ employeeId: emp.employeeId, ...period(m) });
  const saved = old ? await Payslip.findOneAndUpdate({ _id: old._id }, doc, { new: true }) : await Payslip.create(doc);
  S.notifyEmployee(emp.employeeId, { type: 'payslip', title: `Payslip available: ${m.label}`, message: `Net pay ${inr(slip.netPay)}.`, link: '/erm/payslip' });
  return saved;
}
router.get('/payroll', handle(async (req, res) => {
  const m = A.monthOf(req.query);
  const [emps, slips] = await Promise.all([Employee.find({}), Payslip.find(period(m))]);
  const by = byEmployee(slips);
  const rows = emps.filter((e) => S.isWorking(e) || by[e.employeeId]).map((e) => ({
    employeeId: e.employeeId, name: S.nameOf(e), department: e.departmentName, designation: e.designationTitle, email: e.email, joiningDate: e.joiningDate, uan: e.uan, pfAccountNumber: e.pfAccountNumber,
    salary: e.salary || 0, estimate: A.payslipFor(e), payslip: by[e.employeeId] || null, working: S.isWorking(e),
  }));
  res.json({ success: true, data: rows, requests: await withStaff((await Payslip.find({ status: 'pending' }))) });
}));
router.post('/payroll/generate', handle(async (req, res) => {
  const m = A.monthOf(req.body || {}), ids = (req.body || {}).employeeIds;
  if (m.from > ymd()) throw new HttpError(400, 'This month has not started yet.');
  const emps = (await working()).filter((e) => !ids || ids.map(S.idOf).includes(e.employeeId));
  if (ids && !emps.length) throw new HttpError(404, 'Employee not found, or no longer working here.');
  const done = new Set((await Payslip.find({ ...period(m), status: 'processed' })).map((p) => p.employeeId));
  const skipped = [], made = [];
  for (const e of emps) {
    if (done.has(e.employeeId)) { skipped.push(`${S.nameOf(e)}: payslip already generated`); continue; }
    if (!(e.salary > 0)) { skipped.push(`${S.nameOf(e)}: no salary on the employee record`); continue; }
    made.push(await savePayslip(e, m, A.payslipFor(e), 'structure'));
  }
  if (ids && ids.length === 1 && !made.length) throw new HttpError(409, skipped[0]);
  ok(res, { generated: made.length, skipped });
}));
router.patch('/payroll/:employeeId', handle(async (req, res) => {
  const b = req.body || {}, m = A.monthOf(b), emp = await Employee.findOne({ employeeId: S.idOf(req.params.employeeId) });
  if (!emp) throw new HttpError(404, 'Employee not found.');
  const slip = A.totals(b.earnings, b.deductions);
  if ([...Object.values(slip.earnings), ...Object.values(slip.deductions)].some((n) => n < 0)) throw new HttpError(400, 'Amounts cannot be negative.');
  if (!slip.totalGross) throw new HttpError(400, 'Enter the earnings.');
  if (slip.netPay < 0) throw new HttpError(400, 'Deductions are more than the earnings.');
  const set = {}; for (const k of ['pfAccountNumber', 'uan']) if (b[k] !== undefined) set[k] = String(b[k]).trim();
  if (set.uan && !/^\d{12}$/.test(set.uan)) throw new HttpError(400, 'UAN has 12 digits.');
  if (Object.keys(set).length) await Employee.findOneAndUpdate({ _id: emp._id }, set, { new: true });
  ok(res, await savePayslip(emp, m, slip, 'edited'));
}));
// Upload report: read the sheet and show what it would create, then save the lines HR keeps.
router.post('/payroll/parse', express.raw({ type: () => true, limit: '10mb' }), handle(async (req, res) => {
  A.monthOf(req.query);
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Choose the payroll report first.');
  ok(res, await parseReport(req.body, await working()));
}));
router.post('/payroll/commit', handle(async (req, res) => {
  const b = req.body || {}, m = A.monthOf(b), rows = Array.isArray(b.rows) ? b.rows : [];
  if (!['employee', 'labour'].includes(b.type) || !rows.length) throw new HttpError(400, 'Select at least one employee.');
  const ids = rows.map((r) => S.idOf(r.employeeId)), emps = byEmployee(await working());
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'Two lines are assigned to the same employee.');
  if (ids.some((id) => !emps[id])) throw new HttpError(400, 'Assign every selected line to an employee.');
  const n = (v) => { const x = Number(v); if (!Number.isFinite(x) || x < 0) throw new HttpError(400, 'The report has an amount that is not valid.'); return x; };
  const slips = rows.map((r, i) => payslipOf(b.type, { days: n(r.raw.days), rate: n(r.raw.rate), ot: n(r.raw.ot), amount: n(r.raw.amount) }, emps[ids[i]]));
  for (let i = 0; i < slips.length; i++) await savePayslip(emps[ids[i]], m, slips[i], 'report');
  ok(res, { generated: slips.length });
}));
// Remove a month's payslips. Employees who had asked for theirs are waiting again.
router.post('/payroll/delete', handle(async (req, res) => {
  const m = A.monthOf(req.body || {}), slips = await Payslip.find({ ...period(m), status: 'processed' });
  if (!slips.length) throw new HttpError(404, `There are no payslips for ${m.label}.`);
  const asked = slips.filter((p) => p.requestedAt);
  for (const p of asked) await Payslip.findOneAndUpdate({ _id: p._id }, { status: 'pending', source: '', ...A.totals() }, { new: true });
  await Payslip.deleteMany({ ...period(m), status: 'processed' });
  ok(res, { deleted: slips.length, reopened: asked.length });
}));

// ---------------------------------------------------------------- reports, tracking, dashboard
router.get('/reports/attendance', handle(async (req, res) => {
  const from = dateOf(req.query.from), to = dateOf(req.query.to);
  if (from > to) throw new HttpError(400, 'From Date must be before To Date.');
  const months = [];
  for (let d = `${from.slice(0, 7)}-01`; d <= to; d = A.addDays(`${d.slice(0, 7)}-28`, 4).slice(0, 7) + '-01') months.push(A.monthOf({ month: +d.slice(5, 7), year: +d.slice(0, 4) }));
  if (months.length > 24) throw new HttpError(400, 'Choose at most two years.');
  const emps = await working(), ids = emps.map((e) => e.employeeId), per = [];
  for (const m of months) per.push(await S.summaries(ids, m));
  ok(res, emps.map((e) => {
    const t = { present: 0, late: 0, absent: 0, permission: 0, halfday: 0, leave: 0, lop: 0, halfLop: 0, workedHours: 0 };
    for (const p of per) { const s = { ...p[e.employeeId], ...A.lossOfPay(p[e.employeeId]) }; for (const k of Object.keys(t)) t[k] += s[k]; }
    return { employeeId: e.employeeId, name: S.nameOf(e), department: e.departmentName, designation: e.designationTitle, manager: e.assignedTo, status: e.status, ...t, present: t.present + t.late, workedHours: A.round2(t.workedHours) };
  }));
}));

router.get('/live-tracking', handle(async (req, res) => ok(res, { office: A.OFFICE, people: (await S.liveLocations(await working())).filter((p) => p.checkIn) })));

router.get('/daily-routes', handle(async (req, res) => {
  const date = dateOf(req.query.date);
  const [emps, rows, claims] = await Promise.all([Employee.find({}), Attendance.find({ date }), Allowance.find({ date })]);
  const by = byEmployee(emps), out = [];
  for (const r of rows.filter((x) => x.checkIn)) {
    const e = by[r.employeeId], pings = await S.pingsOf(r.employeeId, date), d = A.distance(pings, r);
    out.push({
      employeeId: r.employeeId, name: e ? S.nameOf(e) : r.employeeName, role: e ? e.designationTitle : '', checkIn: r.checkIn, checkOut: r.checkOut, checkInAt: r.checkInAt && r.checkInAt.lat ? r.checkInAt : null, km: d.km, source: d.source,
      points: pings.map((p) => ({ lat: p.lat, lng: p.lng, at: p.at, office: A.inOffice(p) })), claims: claims.filter((c) => c.employeeId === r.employeeId).map((c) => ({ type: c.type, amount: c.amount, status: c.status })),
    });
  }
  ok(res, out.sort((a, b) => b.km - a.km));
}));

router.get('/dashboard', handle(async (req, res) => {
  const date = dateOf(req.query.date), today = ymd();
  const [rows, emps, leaves, claims, corrections, complaints] = await Promise.all([roster(date), working(), Leave.find({ status: 'pending' }), Allowance.find({ status: 'pending' }), AttendanceRequest.find({ status: 'pending' }), Complaint.find({ status: { $in: ['open', 'in-progress'] } })]);
  const names = [...new Set(emps.map((e) => e.departmentName || 'No department'))];
  const month = today.slice(0, 7), joined = emps.filter((e) => String(e.joiningDate || '').startsWith(month)).length;
  const live = await S.liveLocations(emps);
  ok(res, {
    date, holiday: A.isHoliday(date), counts: tally(rows), totalEmployees: emps.length, joinedThisMonth: joined,
    departments: names.map((n) => ({ name: n, count: emps.filter((e) => (e.departmentName || 'No department') === n).length, present: rows.filter((r) => (r.department || 'No department') === n && ['present', 'late', 'halfday', 'permission'].includes(r.status) && r.checkIn).length })).sort((a, b) => b.count - a.count),
    pending: { leaves: leaves.length, allowances: claims.length, attendance: corrections.length, complaints: complaints.length },
    live: { active: live.filter((p) => p.state === 'active').length, idle: live.filter((p) => p.state === 'idle').length, points: live.filter((p) => p.lat != null).map(({ name, lat, lng, state }) => ({ name, lat, lng, state })) },
  });
}));

module.exports = router;
