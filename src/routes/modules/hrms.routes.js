// HRMS inside Master CRM, on top of the original HRMS. Each request needs a Master CRM login with
// HRMS access and, in X-HRMS-Token, the token the original HRMS gave when HR signed in there.
// Records are read from and saved to the original; Master CRM keeps no copies. Only the calls
// and fields listed here are passed on.
const express = require('express');
const router = express.Router();
const { assertMayUse } = require('../../lib/employees');
const loginLimiter = require('../../middleware/loginLimiter');
const { handle, HttpError } = require('../../lib/crud');
const { check } = require('../../lib/validate');
const { ymd } = require('../../lib/dates');
const A = require('../../lib/attendance');
const { num } = require('../../lib/money');
const V = require('../../lib/hrmsView');
const hrms = require('../../lib/hrmsApi');
const direct = require('../../lib/direct');
const { parseReport, payslipOf } = require('../../lib/payrollReport');
const docs = require('../../lib/hrmsDocuments');

const { list, same, idOf, fullName, isWorking } = V;
const ok = (res, data, status = 200, extra = {}) => res.status(status).json({ success: true, data, ...extra });
const text = (v, max = 500) => String(v == null ? '' : v).trim().slice(0, max);
const need = (b, rules, opts) => { const e = check(b, rules, opts); if (e) throw new HttpError(400, e); };
const enc = encodeURIComponent;
const dateOf = (v) => { const d = String(v || ymd()); if (!A.isDate(d)) throw new HttpError(400, 'Choose a valid date.'); return d; };
const mongoId = (v, what = 'Record') => { if (!/^[a-f0-9]{24}$/i.test(String(v))) throw new HttpError(404, `${what} not found.`); return v; };

router.get('/context', (req, res) => res.json({ success: true, module: 'hrms', roles: req.user.rolesIn('hrms'), isSuperAdmin: req.user.isSuperAdmin }));

// ---------------------------------------------------------------- the original HRMS login
const fields = (...keys) => (req, res, next) => (keys.every((k) => req.body && typeof req.body[k] === 'string' && req.body[k].trim()) ? next() : res.status(400).json({ success: false, message: 'Fill in all fields.' }));
router.post('/login', fields('email', 'password'), loginLimiter, handle(async (req, res) => {
  const r = await hrms.login(req.body.email, req.body.password);
  await assertMayUse('hrms', { id: r.user.email, email: r.user.email });
  ok(res, r);
}));
router.post('/forgot/send', fields('email'), handle(async (req, res) => {
  const r = await hrms.sendOtp({ email: text(req.body.email, 200) });
  // The login page shows the original's own words, also when it could not send the email.
  res.json({ success: true, message: r.message });
}));
router.post('/forgot/verify', fields('email', 'otp'), loginLimiter, handle(async (req, res) => ok(res, { resetToken: (await hrms.verifyOtp({ email: text(req.body.email, 200), otp: text(req.body.otp, 6) })).resetToken })));
router.post('/forgot/reset', fields('resetToken', 'password'), handle(async (req, res) => {
  if (req.body.password.length < 6) throw new HttpError(400, 'Use at least 6 characters.');
  // As in the original, the new password also signs the person in.
  const r = await hrms.resetPassword({ resetToken: req.body.resetToken, password: req.body.password });
  ok(res, r.token && r.user ? hrms.signedIn(r) : {});
}));

// Everything below speaks to the original HRMS as the signed-in HR account.
// A Managing Director is signed in by this server (lib/direct.js), everyone else by their own token.
router.use((req, res, next) => {
  const md = direct.has(req.user, 'hrms'), as = (fn) => (md ? direct.withToken(req.user, 'hrms', fn) : fn(req.get('X-HRMS-Token')));
  req.hrms = (path, method, body, opts) => as((token) => hrms.call(token, path, { method, body, ...opts }));
  req.account = () => as(hrms.account);
  // HRMS stores the name it is given with a decision or an announcement.
  req.signedBy = (usual) => (md ? req.user.name : usual);
  next();
});
router.get('/session', handle(async (req, res) => ok(res, { user: await req.account() })));
router.post('/password', fields('oldPassword', 'newPassword'), loginLimiter, handle(async (req, res) => {
  if (req.body.newPassword.length < 6) throw new HttpError(400, 'The new password needs at least 6 characters.');
  // This server signs in with that password, so changing it here would lock the Managing Directors out.
  if (direct.has(req.user, 'hrms')) throw new HttpError(403, 'This is the HRMS login shared by the Managing Directors. Its password is changed in HRMS and on the server, by the administrator.');
  await hrms.changePassword(req.get('X-HRMS-Token'), req.body.oldPassword, req.body.newPassword);
  res.json({ success: true });
}));
router.param('id', (req, res, next, id) => (/^[a-f0-9]{24}$/i.test(id) ? next() : res.status(404).json({ success: false, message: 'Record not found.' })));

// ---------------------------------------------------------------- employees
async function staff(req, fresh) {
  const one = (page) => req.hrms(`/employees?limit=200&page=${page}`, 'GET', undefined, { fresh });
  const first = await one(1), rest = await Promise.all(Array.from({ length: Math.max(0, (first.pages || 1) - 1) }, (_, i) => one(i + 2)));
  return [first, ...rest].flatMap((r) => r.employees || []).map(V.employee);
}
const byEmployee = (rows) => Object.fromEntries(rows.map((x) => [x.employeeId, x]));
async function person(req, employeeId) {
  const all = await staff(req, true), emp = all.find((e) => e.employeeId === idOf(employeeId) || e._id === employeeId);
  if (!emp) throw new HttpError(404, 'Employee not found.');
  return { emp, all };
}
const DEGREES = ['High School', "Associate's Degree", "Bachelor's Degree", "Master's Degree", 'PhD / Doctorate', 'Other Professional Certificate'];
const RULES = {
  firstName: ['required'], lastName: ['required'], username: ['required'], email: ['required', 'email'], phone: ['required', 'phone'], employeeId: ['required'], joiningDate: ['required', 'date'], dob: ['date'],
  departmentName: ['required'], designationTitle: ['required'], salary: ['required', 'amount'], pf: ['amount'], professionalTax: ['amount'],
  employmentType: [['Full-time', 'Part-time', 'Contract', 'Intern']], status: [['Active', 'Inactive', 'On Leave', 'Terminated']], role: [['employee', 'manager', 'hr', 'admin']],
};
const OPTS = { labels: { departmentName: 'Department', designationTitle: 'Designation', employeeId: 'Employee ID' } };
const TEXT = ['firstName', 'lastName', 'username', 'email', 'phone', 'dob', 'gender', 'bloodGroup', 'employeeId', 'employmentType', 'joiningDate', 'assignedTo', 'status', 'pfAccountNumber', 'uan'];
const NUMBER = ['salary', 'pf', 'professionalTax'], ADDRESS = ['street', 'city', 'state', 'country', 'zipCode'];
const strong = (p) => { if (String(p || '').length < 8) throw new HttpError(400, 'Password must be at least 8 characters.'); return String(p); };

// The fields of the form, cleaned, in the names Master CRM uses.
function readForm(b) {
  const o = {};
  for (const k of TEXT) if (b[k] !== undefined) o[k] = text(b[k], 200);
  for (const k of NUMBER) if (b[k] !== undefined) o[k] = Number(b[k]) || 0;
  for (const k of ['departmentName', 'designationTitle', 'role']) if (b[k] !== undefined) o[k] = text(b[k], 100);
  if (typeof b.petrolEligible === 'boolean') o.petrolEligible = b.petrolEligible;
  if (o.email) o.email = o.email.toLowerCase();
  if (o.username) o.username = o.username.toLowerCase();
  if (o.employeeId) o.employeeId = idOf(o.employeeId);
  if (b.address) o.address = Object.fromEntries(ADDRESS.filter((k) => b.address[k] !== undefined).map((k) => [k, text(b.address[k], 200)]));
  return o;
}
function checkPerson(b, all, prev) {
  if (b.username && !/^[a-z0-9_.-]{3,30}$/.test(b.username)) throw new HttpError(400, 'Username needs 3 to 30 letters, numbers, dots, dashes or underscores.');
  if (b.firstName && b.firstName.length < 2) throw new HttpError(400, 'First name needs at least 2 letters.');
  if (b.phone && !/^\d{10,15}$/.test(b.phone.replace(/[\s-]/g, ''))) throw new HttpError(400, 'Phone must have 10 to 15 digits.');
  if (b.employeeId && !/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(b.employeeId)) throw new HttpError(400, 'Employee ID can use letters, numbers and dashes only.');
  if (b.uan && !/^\d{12}$/.test(b.uan)) throw new HttpError(400, 'UAN has 12 digits.');
  for (const [k, name] of [['employeeId', 'Employee ID'], ['email', 'Email'], ['username', 'Username']]) {
    if (b[k] && all.some((e) => same(e[k], b[k]) && (!prev || e._id !== prev._id))) throw new HttpError(409, `${name} ${b[k]} already belongs to another employee.`);
  }
  if (!b.assignedTo) return;
  const self = fullName({ ...prev, ...b });
  if (same(b.assignedTo, self)) throw new HttpError(400, 'An employee cannot be their own manager.');
  // Walk up from the chosen manager; meeting this person again would close a circle.
  for (let name = b.assignedTo, i = 0; prev && name && i < 50; i++) {
    const boss = all.find((e) => same(fullName(e), name));
    if (!boss) break;
    if (boss._id === prev._id) throw new HttpError(400, `${b.assignedTo} already reports to this employee.`);
    name = boss.assignedTo;
  }
}
// The original finds a department by an unchecked text search and adds it when nothing matches,
// so it is given the entry itself. One that is not in the list yet is added first.
const LISTS = { departments: ['name', 'Department'], designations: ['title', 'Designation'] };
async function entry(req, path, value, dept) {
  const key = LISTS[path][0], hits = list(await req.hrms(`/${path}`)).filter((x) => same(x[key], value));
  const hit = hits.find((x) => same(x.dept, dept)) || hits[0];
  return hit ? hit._id : (await req.hrms(`/${path}`, 'POST', { [key]: value, ...(path === 'designations' ? { dept: dept || '' } : {}) })).data._id;
}
async function links(req, b, prev) {
  const o = {}, dept = b.departmentName || (prev && prev.departmentName);
  if (b.departmentName) o.department = await entry(req, 'departments', b.departmentName);
  if (b.designationTitle) o.designation = await entry(req, 'designations', b.designationTitle, dept);
  return o;
}
const managers = async (req) => list(await req.hrms('/managers'));
const promote = (req, e) => req.hrms('/managers', 'POST', { name: fullName(e), title: e.designationTitle || '', email: e.email });
async function demote(req, e) {
  const entryOf = (await managers(req)).find((m) => same(m.email, e.email) || same(m.name, fullName(e)));
  if (entryOf) await req.hrms(`/managers/${mongoId(entryOf._id)}`, 'DELETE');
}
// Several saves belong to one change. When a later one fails the first has already been kept, so
// the answer says exactly what is missing instead of reporting a failure.
async function follow(steps) {
  const missing = [];
  for (const [what, run] of steps) { try { await run(); } catch (e) { missing.push(`${what} (${e.message})`); } }
  return missing.length ? { warning: `Saved, but not everything: ${missing.join('; ')}` } : {};
}

router.get('/employees', handle(async (req, res) => ok(res, await staff(req))));
router.post('/employees', handle(async (req, res) => {
  const b = req.body || {}, v = readForm(b), ed = b.education || {};
  need(v, RULES, OPTS);
  const password = strong(b.password);
  need(ed, { degree: ['required', DEGREES], university: ['required'], fieldOfStudy: ['required'], graduationYear: ['required'] });
  const graduationYear = Number(ed.graduationYear);
  if (!Number.isInteger(graduationYear) || graduationYear < 1950 || graduationYear > 2030) throw new HttpError(400, 'Graduation year must be between 1950 and 2030.');
  const all = await staff(req, true);
  checkPerson(v, all);
  const { departmentName, designationTitle, role, pf, professionalTax, pfAccountNumber, uan, ...rest } = v;
  const made = (await req.hrms('/employees', 'POST', { ...rest, ...(await links(req, v)), status: 'Active', password, education: { degree: ed.degree, university: text(ed.university, 200), fieldOfStudy: text(ed.fieldOfStudy, 200), graduationYear } })).data;
  const more = Object.fromEntries(Object.entries({ pf, professionalTax, pfAccountNumber, uan }).filter(([, x]) => x));
  const extra = await follow([
    ...(Object.keys(more).length ? [['PF, tax and UAN', () => req.hrms(`/employees/${made._id}`, 'PUT', more)]] : []),
    ...(role === 'manager' ? [['the manager role', () => promote(req, v)]] : []),
  ]);
  ok(res, V.employee({ ...made, departmentName, designationTitle }), 201, extra);
}));
router.patch('/employees/:employeeId', handle(async (req, res) => {
  const { emp, all } = await person(req, req.params.employeeId), v = readForm(req.body || {});
  // Only what HR changed is sent, so an old record with a gap can still be corrected.
  const b = Object.fromEntries(Object.entries(v).filter(([k, x]) => (k === 'address' ? Object.keys(x).some((a) => x[a] !== (emp.address[a] || '')) : x !== (emp[k] ?? (k === 'petrolEligible' ? false : '')))));
  need(b, RULES, { ...OPTS, partial: true });
  checkPerson(b, all, emp);
  const { departmentName, designationTitle, role, address, ...set } = b, was = fullName(emp), next = { ...emp, ...b }, now = fullName(next);
  Object.assign(set, await links(req, b, emp));
  if (address) set.address = { ...emp.address, ...address };
  if (role && role !== 'manager') set.role = role;
  let saved = emp;
  if (Object.keys(set).length) saved = (await req.hrms(`/employees/${emp._id}`, 'PUT', set)).employee;
  const steps = [];
  // People report to a manager by name, and assets carry the holder's name and ID.
  if (now !== was) for (const e of all.filter((x) => same(x.assignedTo, was))) steps.push([`the manager's name for ${fullName(e)}`, () => req.hrms(`/employees/${e._id}`, 'PUT', { assignedTo: now })]);
  if (now !== was || next.employeeId !== emp.employeeId) steps.push(['the holder on their assets', async () => { for (const a of (await assets(req)).filter((x) => x.employeeId === emp.employeeId)) await req.hrms(`/assets/${a._id}`, 'PUT', { employeeId: next.employeeId, employeeName: now }); }]);
  if (role === 'manager') steps.push(['the manager role', () => promote(req, next)]);
  if (role && role !== 'manager' && emp.role === 'manager') steps.push(['removing the manager role', async () => {
    await demote(req, { ...next, email: emp.email });
    for (const e of (await staff(req, true)).filter((x) => same(x.assignedTo, now))) await req.hrms(`/employees/${e._id}`, 'PUT', { assignedTo: '' });
  }]);
  const extra = await follow(steps);
  ok(res, V.employee({ ...saved, departmentName: next.departmentName, designationTitle: next.designationTitle }), 200, extra);
}));
router.post('/employees/:employeeId/password', handle(async (req, res) => {
  const password = strong((req.body || {}).newPassword), { emp } = await person(req, req.params.employeeId);
  await req.hrms(`/employees/${emp._id}`, 'PUT', { password });
  res.json({ success: true });
}));
router.delete('/employees/:employeeId', handle(async (req, res) => {
  const { emp } = await person(req, req.params.employeeId);
  await req.hrms(`/employees/${emp._id}`, 'DELETE');
  await docs.removeAll(emp._id);
  res.json({ success: true });
}));

// Documents HR keeps with an employee. The original has no place for them on its server, so they
// are stored with Master CRM's own files and open only for a signed-in HR account.
router.get('/employees/:employeeId/documents', handle(async (req, res) => ok(res, (await docs.list((await person(req, req.params.employeeId)).emp._id)).map((f) => docs.view(f, req.params.employeeId)))));
router.post('/employees/:employeeId/documents', express.raw({ type: () => true, limit: '6mb' }), handle(async (req, res) => {
  const { emp } = await person(req, req.params.employeeId);
  ok(res, docs.view(await docs.save(emp._id, req.query, req.body, req.user), emp.employeeId), 201);
}));
router.get('/employees/:employeeId/documents/:id', handle(async (req, res) => { await docs.send(await docs.find((await person(req, req.params.employeeId)).emp._id, req.params.id), res); }));
router.delete('/employees/:employeeId/documents/:id', handle(async (req, res) => { await docs.remove((await docs.find((await person(req, req.params.employeeId)).emp._id, req.params.id))._id); res.json({ success: true }); }));

// Who can be chosen as "Reports to": the original's own list, with the names employees have now.
router.get('/managers', handle(async (req, res) => {
  const [rows, emps] = await Promise.all([managers(req), staff(req)]);
  const found = rows.map((m) => { const e = emps.find((x) => m.email && same(x.email, m.email)) || emps.find((x) => same(fullName(x), m.name)); return e ? { name: fullName(e), title: m.title || e.designationTitle, employeeId: e.employeeId, gone: !isWorking(e) } : { name: m.name, title: m.title || '' }; });
  for (const e of emps.filter((x) => x.role === 'manager')) found.push({ name: fullName(e), title: e.designationTitle, employeeId: e.employeeId, gone: !isWorking(e) });
  ok(res, found.filter((m, i) => !m.gone && found.findIndex((x) => same(x.name, m.name)) === i).map(({ gone, ...m }) => m));
}));

// The Manager Directory itself. Adding someone gives a matching employee the manager role, and
// removing them takes it away; the original does both.
router.get('/manager-directory', handle(async (req, res) => ok(res, (await managers(req)).map((m) => ({ _id: m._id, name: m.name, title: m.title || '', email: m.email || '' })))));
router.post('/manager-directory', handle(async (req, res) => {
  const b = req.body || {}, o = { name: text(b.name, 100), title: text(b.title, 100), email: text(b.email, 200).toLowerCase() };
  need(o, { name: ['required'], email: ['email'] }, { labels: { name: 'Name' } });
  if ((await managers(req)).some((m) => same(m.name, o.name))) throw new HttpError(409, `${o.name} is already in the list.`);
  const r = await req.hrms('/managers', 'POST', o);
  ok(res, { name: o.name, promoted: !!r.promoted }, 201);
}));
router.delete('/manager-directory/:id', handle(async (req, res) => { await req.hrms(`/managers/${req.params.id}`, 'DELETE'); res.json({ success: true }); }));

// ---------------------------------------------------------------- access management
// Roles and their View / Create / Edit / Delete ticks, as HRMS keeps them.
const AREAS = ['dashboard', 'employees', 'payroll', 'attendance', 'settings', 'live_tracking'], RIGHTS = ['view', 'create', 'edit', 'delete'];
const matrix = (p) => Object.fromEntries(AREAS.map((a) => [a, Object.fromEntries(RIGHTS.map((r) => [r, !!(p && p[a] && p[a][r])]))]));
const accessRole = (r) => ({ _id: r._id, name: r.name, description: r.description || '', color: r.color || '#4CAA17', members: r.members || 0, permissions: matrix(r.permissions) });
// Employees have no HRMS access, so the original leaves their role out here.
const accessRoles = async (req, fresh) => list(await req.hrms('/access-management', 'GET', undefined, { fresh })).filter((r) => !same(r.name, 'Employee')).map(accessRole);
router.get('/access-roles', handle(async (req, res) => ok(res, await accessRoles(req))));
router.post('/access-roles', handle(async (req, res) => {
  const b = req.body || {}, name = text(b.name, 60);
  if (!name) throw new HttpError(400, 'Role Name is required.');
  if (same(name, 'Employee') || (await accessRoles(req, true)).some((r) => same(r.name, name))) throw new HttpError(409, `${name} already exists.`);
  ok(res, accessRole((await req.hrms('/access-management', 'POST', { name, description: text(b.description, 500), color: '#4CAA17' })).data), 201);
}));
router.put('/access-roles/:id/permissions', handle(async (req, res) => ok(res, accessRole((await req.hrms(`/access-management/${req.params.id}/permissions`, 'PUT', { permissions: matrix((req.body || {}).permissions) })).data))));
router.delete('/access-roles/:id', handle(async (req, res) => {
  const role = (await accessRoles(req, true)).find((r) => r._id === req.params.id);
  if (!role) throw new HttpError(404, 'Role not found.');
  if (['hr', 'manager'].includes(role.name.toLowerCase())) throw new HttpError(409, `${role.name} is a standard role and stays.`);
  await req.hrms(`/access-management/${role._id}`, 'DELETE');
  res.json({ success: true });
}));

// ---------------------------------------------------------------- settings
const TOGGLES = ['email', 'inApp', 'announcement', 'attendanceAlerts'];
const toggles = (r) => { const n = (r.data && r.data.notifications) || {}; return Object.fromEntries(TOGGLES.map((k) => [k, n[k] !== false])); };
router.get('/settings/notifications', handle(async (req, res) => ok(res, toggles(await req.hrms('/settings')))));
router.patch('/settings/notifications', handle(async (req, res) => {
  const b = req.body || {}, set = Object.fromEntries(TOGGLES.filter((k) => typeof b[k] === 'boolean').map((k) => [k, b[k]]));
  if (!Object.keys(set).length) throw new HttpError(400, 'Nothing to change.');
  ok(res, toggles(await req.hrms('/settings/notifications', 'PATCH', set)));
}));

// ---------------------------------------------------------------- departments, designations
const DEPT = { path: 'departments', view: (d) => ({ _id: d._id, name: d.name, manager: d.manager || '', status: d.status || 'Active' }), of: (d) => (e) => same(e.departmentName, d.name), rules: { name: ['required'], status: [['Active', 'Inactive']] }, labels: { name: 'Department name' }, keys: ['name', 'manager', 'status'] };
const JOB = { path: 'designations', view: (d) => ({ _id: d._id, title: d.title, dept: d.dept || '' }), of: (d) => (e) => same(e.designationTitle, d.title) && (!d.dept || same(d.dept, e.departmentName)), rules: { title: ['required'] }, labels: { title: 'Job title' }, keys: ['title', 'dept'] };
for (const L of [DEPT, JOB]) {
  const [key] = LISTS[L.path], read = async (req, fresh) => list(await req.hrms(`/${L.path}`, 'GET', undefined, { fresh })).map(L.view);
  const form = (b, partial) => { const o = Object.fromEntries(L.keys.filter((k) => b[k] !== undefined).map((k) => [k, text(b[k], 100)])); need(o, L.rules, { labels: L.labels, partial }); return o; };
  const free = (rows, o, id) => { if (rows.some((x) => x._id !== id && same(x[key], o[key]) && (L === DEPT || same(x.dept, o.dept)))) throw new HttpError(409, `${o[key]} already exists.`); };
  const find = async (req) => { const rows = await read(req, true), row = rows.find((x) => x._id === req.params.id); if (!row) throw new HttpError(404, `${LISTS[L.path][1]} not found.`); return { rows, row }; };
  router.get(`/${L.path}`, handle(async (req, res) => {
    const [rows, emps] = await Promise.all([read(req), staff(req)]);
    ok(res, rows.map((r) => ({ ...r, count: emps.filter((e) => isWorking(e) && L.of(r)(e)).length })));
  }));
  router.post(`/${L.path}`, handle(async (req, res) => {
    const o = form(req.body || {});
    free(await read(req, true), o);
    const made = (await req.hrms(`/${L.path}`, 'POST', o)).data;
    // The original adds every department as Active.
    ok(res, L.view(made), 201, o.status === 'Inactive' ? await follow([['the Inactive status', () => req.hrms(`/${L.path}/${made._id}`, 'PUT', { status: 'Inactive' })]]) : {});
  }));
  router.patch(`/${L.path}/:id`, handle(async (req, res) => {
    const o = form(req.body || {}, true), { rows, row } = await find(req);
    free(rows, { ...row, ...o }, row._id);
    ok(res, L.view((await req.hrms(`/${L.path}/${row._id}`, 'PUT', o)).data));
  }));
  router.delete(`/${L.path}/:id`, handle(async (req, res) => {
    const { row } = await find(req), n = (await staff(req, true)).filter((e) => isWorking(e) && L.of(row)(e)).length;
    if (n) throw new HttpError(409, `${n} ${n === 1 ? 'employee has' : 'employees have'} ${row[key]}. Move them first.`);
    await req.hrms(`/${L.path}/${row._id}`, 'DELETE');
    res.json({ success: true });
  }));
}

// ---------------------------------------------------------------- assets
async function assets(req, fresh) {
  const out = [];
  for (let page = 1, pages = 1; page <= pages; page++) { const r = await req.hrms(`/assets?limit=500&page=${page}`, 'GET', undefined, { fresh }); pages = (r.pagination && r.pagination.totalPages) || 1; out.push(...list(r)); }
  return out.map(V.asset);
}
async function readAsset(req, b, prev) {
  const o = {}, v = (k) => (k in b ? b[k] : prev ? prev[k] : '');
  need(b, { name: ['required'], serial: ['required'], type: [['Laptop', 'Monitor', 'Mouse', 'Keyboard', 'ID Card', 'PC', 'Mobile with SIM', 'SIM Card', 'Other']], condition: [['New', 'Good', 'Fair', 'Poor']], status: [['Assigned', 'Available', 'Under Repair', 'Retired', 'Lost']], issuedDate: ['date'] }, { partial: !!prev, labels: { name: 'Asset name', serial: 'Serial number' } });
  for (const [ours, theirs] of [['name', 'assetName'], ['serial', 'serialNo'], ['type', 'type'], ['condition', 'condition'], ['status', 'status'], ['notes', 'notes']]) if (b[ours] !== undefined && (b[ours] || ours === 'notes')) o[theirs] = text(b[ours], 1000);
  if (b.issuedDate) o.issuedDate = b.issuedDate;
  if (b.status === 'Available') Object.assign(o, { employeeId: '', employeeName: '' }, prev && prev.employeeId ? { returnedDate: ymd() } : {});
  else if (b.employeeId) {
    const e = (await staff(req)).find((x) => x.employeeId === idOf(b.employeeId));
    if (!e) throw new HttpError(400, 'Choose an employee from the list.');
    Object.assign(o, { employeeId: e.employeeId, employeeName: fullName(e), status: o.status || 'Assigned' });
    if (!v('issuedDate')) o.issuedDate = ymd();
  } else if (b.employeeId !== undefined) Object.assign(o, { employeeId: '', employeeName: '' });
  if ((o.status || v('status')) === 'Assigned' && !('employeeId' in o ? o.employeeId : v('employeeId'))) throw new HttpError(400, 'Choose the employee who has this asset.');
  return o;
}
router.get('/assets', handle(async (req, res) => ok(res, await assets(req))));
router.post('/assets', handle(async (req, res) => ok(res, V.asset((await req.hrms('/assets', 'POST', await readAsset(req, req.body || {}))).data), 201)));
router.patch('/assets/:id', handle(async (req, res) => {
  const prev = (await assets(req, true)).find((a) => a._id === req.params.id);
  if (!prev) throw new HttpError(404, 'Asset not found.');
  ok(res, V.asset((await req.hrms(`/assets/${prev._id}`, 'PUT', await readAsset(req, req.body || {}, prev))).data));
}));
router.delete('/assets/:id', handle(async (req, res) => { await req.hrms(`/assets/${req.params.id}`, 'DELETE'); res.json({ success: true }); }));

// ---------------------------------------------------------------- announcements
const NEWS = { title: ['required'], description: ['required'], category: [['General', 'HR', 'Policy', 'Event', 'Holiday', 'Training', 'Benefits', 'Office', 'Other']], priority: [['Low', 'Medium', 'Normal', 'High', 'Urgent']] };
const BLOCKED = /\.(exe|bat|cmd|com|msi|scr|ps1|vbs|js|mjs|jar|sh|html?|xhtml|svg|php|hta)$/i;
const readNews = (b, partial) => { const o = {}; for (const k of Object.keys(NEWS)) if (b[k] !== undefined) o[k] = text(b[k], 5000); if (b.isPinned !== undefined) o.isPinned = !!b.isPinned; need(o, NEWS, { partial, labels: { description: 'Message' } }); return o; };
// Files are kept inside the announcement: new ones arrive with their contents, kept ones by place.
function readFiles(files, old) {
  let size = 0;
  return list(files).map((f) => {
    if (typeof f.data !== 'string') { const kept = old[Number(String(f.id).split('-')[1])]; if (!kept) throw new HttpError(400, 'An attachment is no longer there. Reload the page and try again.'); size += String(kept.dataBase64 || '').length; return kept; }
    const name = text(f.name, 200).replace(/[\\/\r\n"]/g, '_');
    if (!name || BLOCKED.test(name)) throw new HttpError(400, 'This file type is not allowed.');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(f.data)) throw new HttpError(400, `${name} could not be read. Choose it again.`);
    if (f.data.length > 5 * 1048576 * 4 / 3 + 4) throw new HttpError(413, `${name} is larger than 5 MB.`);
    size += f.data.length;
    return { name, mimeType: text(f.type, 100) || 'application/octet-stream', size: Buffer.byteLength(f.data, 'base64'), dataBase64: f.data };
  }).map((f) => { if (size > 11 * 1048576) throw new HttpError(413, 'The attachments are too large together. HRMS takes about 8 MB per announcement.'); return f; });
}
router.get('/announcements', handle(async (req, res) => ok(res, list(await req.hrms('/announcements?limit=200')).map(V.announcement))));
router.get('/announcements/:id/files/:n', handle(async (req, res) => {
  const f = list((await req.hrms(`/announcements/${req.params.id}`)).data.attachments)[Number(req.params.n)];
  if (!f || !f.dataBase64) throw new HttpError(404, 'File not found.');
  const inline = /^(application\/pdf|image\/(png|jpe?g|gif|webp|bmp)|text\/plain)$/i.test(f.mimeType || '');
  res.set({ 'Content-Type': inline ? f.mimeType : 'application/octet-stream', 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${enc(f.name || 'file')}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
  res.send(Buffer.from(String(f.dataBase64).replace(/^data:[^,]*,/, ''), 'base64'));
}));
router.post('/announcements', handle(async (req, res) => {
  const b = req.body || {}, { name } = await req.account();
  ok(res, V.announcement((await req.hrms('/announcements', 'POST', { ...readNews(b), author: req.signedBy(name), attachments: readFiles(b.attachments, []) })).data), 201);
}));
router.patch('/announcements/:id', handle(async (req, res) => {
  const b = req.body || {}, o = readNews(b, true);
  if (b.attachments !== undefined) {
    const old = list((await req.hrms(`/announcements/${req.params.id}`, 'GET', undefined, { fresh: true })).data.attachments);
    if (b.attachments.length !== old.length || b.attachments.some((f, i) => f.id !== `${req.params.id}-${i}`)) o.attachments = readFiles(b.attachments, old);
  }
  ok(res, V.announcement((await req.hrms(`/announcements/${req.params.id}`, 'PUT', o)).data));
}));
router.delete('/announcements/:id', handle(async (req, res) => { await req.hrms(`/announcements/${req.params.id}`, 'DELETE'); res.json({ success: true }); }));

// ---------------------------------------------------------------- attendance
// How far the original server's clock is from UTC; needed to read the times it writes. Learned
// once from a day somebody checked in, then remembered.
let offset = null;
async function readClock(req, logs) {
  const probe = offset == null && logs.find((r) => /[AP]M$/i.test(r.checkIn));
  if (!probe) return offset;
  const routes = list(await req.hrms(`/attendance/daily-routes?date=${probe.date}`).catch(() => ({})));
  for (const r of logs.filter((x) => x.date === probe.date)) {
    const hit = routes.find((x) => x.employeeId === r.employeeId && x.checkIn), off = hit ? V.clockOffset(r.checkIn, hit.checkIn) : null;
    if (off != null) { offset = off; break; }
  }
  return offset;
}
async function days(req, query) {
  const logs = list(await req.hrms(`/attendance/logs?${query}`)).filter((r) => r.employeeId);
  return logs.map(V.day(await readClock(req, logs)));
}
const leaves = async (req, status = '') => list(await req.hrms(`/leave-requests?limit=500${status && `&status=${status}`}`)).map(V.leave);

// Everyone's day. Someone without an entry is absent, unless the day is a holiday or to come.
async function roster(req, date) {
  const [emps, rows, off] = await Promise.all([staff(req), days(req, `date=${date}&limit=5000`), leaves(req, 'approved')]);
  const by = byEmployee(rows), none = A.isHoliday(date) ? 'holiday' : date > ymd() ? '' : 'absent';
  return emps.filter((e) => isWorking(e) && (!e.joiningDate || e.joiningDate <= date || by[e.employeeId])).map((e) => {
    const r = V.withLeave(by[e.employeeId] || { employeeId: e.employeeId, date, status: none, checkIn: null, checkOut: null, workedHours: 0 }, off);
    return { ...r, name: fullName(e), role: e.designationTitle, department: e.departmentName, email: e.email };
  });
}
const tally = (rows) => {
  const n = (s) => rows.filter((r) => r.status === s).length;
  return { total: rows.length, present: n('present') + n('late'), late: n('late'), absent: n('absent'), leave: n('leave'), permission: rows.filter((r) => r.hasPermission || r.status === 'permission').length, halfDay: n('halfday') };
};
router.get('/attendance', handle(async (req, res) => {
  const date = dateOf(req.query.date), rows = await roster(req, date);
  res.json({ success: true, data: rows, counts: tally(rows), date, holiday: A.isHoliday(date) });
}));
router.get('/attendance/person', handle(async (req, res) => {
  const m = A.monthOf(req.query), id = idOf(req.query.employeeId), q = `month=${m.month}&year=${m.year}`;
  const [rows, s, off] = await Promise.all([days(req, `${q}&limit=5000`), req.hrms(`/attendance/summary?employeeId=${enc(id)}&${q}`), leaves(req, 'approved')]);
  const mine = rows.filter((r) => r.employeeId === id).map((r) => V.withLeave(r, off)).sort((a, b) => b.date.localeCompare(a.date)), sum = s.summary || s;
  ok(res, { rows: mine, summary: { ...Object.fromEntries(['present', 'absent', 'late', 'permission', 'halfday', 'leave'].map((k) => [k, Number(sum[k]) || 0])), workedHours: A.round2(mine.reduce((t, r) => t + r.workedHours, 0)) } });
}));
// HR can set a day to Present, the one change the original HRMS offers.
router.patch('/attendance/mark', handle(async (req, res) => {
  const b = req.body || {}, date = dateOf(b.date);
  if ((b.status || 'present') !== 'present') throw new HttpError(400, 'HRMS can only mark a day as Present.');
  if (date > ymd()) throw new HttpError(400, 'Attendance cannot be marked for a future date.');
  const { emp } = await person(req, b.employeeId);
  const r = await req.hrms('/attendance/mark-status', 'PATCH', { employeeId: emp.employeeId, date, status: 'present', note: text(b.note, 300) || 'Marked Present by HR' });
  ok(res, { employeeId: emp.employeeId, date, status: 'present' }, 200, r.source === 'local' ? { warning: 'Saved in HRMS, but the ERM server did not accept it, so the employee may still see the old status. Please try again later.' } : {});
}));

// ---------------------------------------------------------------- requests from employees
const claims = async (req) => { const r = await req.hrms('/allowances?limit=1000'); return ['petrol', 'travel'].flatMap((k) => (r[k] || []).map((x) => V.claim(x, k))); };
const corrections = async (req) => list(await req.hrms('/attendance/attendance-requests?limit=500')).map(V.correction);
const newest = (rows) => rows.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
async function withStaff(req, rows) {
  const by = byEmployee(await staff(req));
  return newest(rows).map((r) => { const e = by[r.employeeId]; return e ? { ...r, department: e.departmentName || r.department, designation: e.designationTitle || r.designation, managerName: e.assignedTo || '' } : r; });
}
const REQUESTS = { 'leave-requests': [leaves, '/leave-requests'], allowances: [claims, '/allowances'], 'attendance-requests': [corrections, '/attendance/attendance-requests'] };
const waiting = async (req, read) => {
  const r = (await read(req)).find((x) => x._id === req.params.id);
  if (!r) throw new HttpError(404, 'Request not found.');
  if (r.status !== 'pending') throw new HttpError(409, `This request has already been ${r.status}.`);
  return r;
};
const answerOf = (b) => { if (!['Approved', 'Rejected'].includes(b.decision)) throw new HttpError(400, 'Choose Approved or Rejected.'); return b.decision.toLowerCase(); };
for (const [path, [read, theirs]] of Object.entries(REQUESTS)) {
  router.get(`/${path}`, handle(async (req, res) => ok(res, await withStaff(req, await read(req)))));
  router.post(`/${path}/:id/decision`, handle(async (req, res) => {
    const b = req.body || {}, status = answerOf(b), r = await waiting(req, read), comment = text(b.comment), body = { status, reviewedBy: req.signedBy('HR') };
    if (r.managerStatus !== 'Approved') throw new HttpError(409, r.managerStatus === 'Rejected' ? 'The manager has rejected this request.' : 'The manager has not approved this request yet.');
    if (path === 'allowances') {
      const paid = status === 'rejected' ? 0 : b.approvedAmount === undefined ? r.approvedAmount || r.amount : Number(b.approvedAmount);
      if (!Number.isFinite(paid) || paid < 0 || paid > r.amount) throw new HttpError(400, `The approved amount must be between 0 and ${r.amount}.`);
      Object.assign(body, { approvedAmount: paid, amountComment: comment });
    } else body.hrComment = comment || `Your request has been ${status}.`;
    await req.hrms(`${theirs}/${r._id}`, 'PATCH', body);
    if (path !== 'allowances') return ok(res, { ...r, status });
    // HRMS may keep its own amount, so the answer is what is stored there now.
    const now = (await read(req)).find((x) => String(x._id) === String(r._id)), kept = now ? now.approvedAmount : body.approvedAmount;
    const warning = status === 'approved' && num(kept) !== body.approvedAmount ? `The claim is approved, but HRMS did not store the amount of ${body.approvedAmount}. It shows ${num(kept) || r.amount}.` : undefined;
    return res.json({ success: true, data: { ...r, status, approvedAmount: status === 'rejected' ? 0 : num(kept), rejectedAmount: A.round2(r.amount - num(kept)) }, ...(warning ? { warning } : {}) });
  }));
}
// HR may record a manager's answer on leave that the manager has not entered in ERM.
router.post('/leave-requests/:id/manager-status', handle(async (req, res) => {
  const status = answerOf(req.body || {}), r = await waiting(req, leaves);
  if (r.managerStatus) throw new HttpError(409, `The manager has already ${r.managerStatus.toLowerCase()} this request.`);
  await req.hrms(`/leave-requests/${r._id}`, 'PATCH', { managerStatus: status, reviewedBy: 'Manager' });
  ok(res, { ...r, managerStatus: req.body.decision });
}));

// ---------------------------------------------------------------- complaints
const complaints = async (req) => list(await req.hrms('/complaints?limit=500')).map(V.complaint);
router.get('/complaints', handle(async (req, res) => ok(res, await withStaff(req, await complaints(req)))));
router.patch('/complaints/:id', handle(async (req, res) => {
  const b = req.body || {}, set = {};
  if (b.status !== undefined) { if (!['open', 'in-progress', 'resolved', 'closed'].includes(b.status)) throw new HttpError(400, 'Choose a valid status.'); set.status = b.status; }
  if (b.priority !== undefined) { if (!['low', 'medium', 'high', 'critical'].includes(b.priority)) throw new HttpError(400, 'Choose a valid priority.'); set.priority = b.priority; }
  if (b.hrResponse !== undefined) { if (String(b.hrResponse).length > 1000) throw new HttpError(400, 'The reply can have at most 1000 characters.'); set.hrResponse = String(b.hrResponse).trim(); }
  if (!Object.keys(set).length) throw new HttpError(400, 'Nothing to change.');
  const r = await req.hrms(`/complaints/${req.params.id}`, 'PATCH', set);
  ok(res, r.complaint ? V.complaint(r.complaint) : null);
}));

// ---------------------------------------------------------------- payroll
const slips = async (req, m, fresh) => list(await req.hrms(`/payroll/list${m ? `?month=${m.month}&year=${m.year}` : ''}`, 'GET', undefined, { fresh })).map(V.payslip);
router.get('/payroll', handle(async (req, res) => {
  const m = A.monthOf(req.query), [emps, month, every] = await Promise.all([staff(req), slips(req, m), slips(req)]);
  const by = byEmployee(month);
  const rows = emps.map((e) => ({
    employeeId: e.employeeId, name: fullName(e), department: e.departmentName, designation: e.designationTitle, email: e.email, joiningDate: e.joiningDate, uan: e.uan, pfAccountNumber: e.pfAccountNumber,
    salary: e.salary, estimate: A.payslipFor(e), payslip: by[e.employeeId] || null, working: isWorking(e),
  }));
  const requests = newest(every.filter((p) => p.status === 'pending')).map((p) => ({ ...p, monthLabel: p.monthLabel || A.monthLabel(p.month, p.year), requestedAt: p.createdAt }));
  res.json({ success: true, data: rows, requests, reported: month.some((p) => p.status !== 'pending') });
}));
// One payslip typed or corrected by HR.
router.patch('/payroll/:employeeId', handle(async (req, res) => {
  const b = req.body || {}, m = A.monthOf(b), { emp } = await person(req, req.params.employeeId), slip = A.totals(b.earnings, b.deductions);
  if ([...Object.values(slip.earnings), ...Object.values(slip.deductions)].some((n) => n < 0)) throw new HttpError(400, 'Amounts cannot be negative.');
  if (!slip.totalGross) throw new HttpError(400, 'Enter the earnings.');
  if (slip.netPay < 0) throw new HttpError(400, 'Deductions are more than the earnings.');
  const set = {}; for (const k of ['pfAccountNumber', 'uan']) if (b[k] !== undefined && text(b[k], 40) !== (emp[k] || '')) set[k] = text(b[k], 40);
  if (set.uan && !/^\d{12}$/.test(set.uan)) throw new HttpError(400, 'UAN has 12 digits.');
  const r = await req.hrms('/payroll/push', 'POST', { employeeId: emp.employeeId, email: emp.email, month: m.month, year: m.year, monthLabel: m.label, earnings: slip.earnings, deductions: slip.deductions });
  ok(res, r.payslip ? V.payslip(r.payslip) : null, 200, Object.keys(set).length ? await follow([['the PF number and UAN', () => req.hrms(`/employees/${emp._id}`, 'PUT', set)]]) : {});
}));
// Upload report: read the sheet and show what it would create, then save the lines HR keeps.
router.post('/payroll/parse', express.raw({ type: () => true, limit: '10mb' }), handle(async (req, res) => {
  A.monthOf(req.query);
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Choose the payroll report first.');
  ok(res, await parseReport(req.body, (await staff(req)).filter(isWorking)));
}));
router.post('/payroll/commit', handle(async (req, res) => {
  const b = req.body || {}, m = A.monthOf(b), rows = Array.isArray(b.rows) ? b.rows : [];
  if (!['employee', 'labour'].includes(b.type) || !rows.length) throw new HttpError(400, 'Select at least one employee.');
  if (m.from >= `${ymd().slice(0, 7)}-01`) throw new HttpError(400, 'Payroll is prepared after the month is over.');
  const ids = rows.map((r) => idOf(r.employeeId)), emps = byEmployee((await staff(req)).filter(isWorking));
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'Two lines are assigned to the same employee.');
  if (ids.some((x) => !emps[x])) throw new HttpError(400, 'Assign every selected line to an employee.');
  const n = (v) => { const x = Number(v ?? 0); if (!Number.isFinite(x) || x < 0) throw new HttpError(400, 'The report has an amount that is not valid.'); return x; };
  const send = rows.map((r, i) => {
    const raw = r.raw || {}, e = emps[ids[i]], s = payslipOf(b.type, { days: n(raw.days), rate: n(raw.rate), ot: n(raw.ot), amount: n(raw.amount) }, e);
    if (!(s.totalGross > 0)) throw new HttpError(400, `${fullName(e)} has nothing to pay in this report. Leave the line out or add the salary to the employee record.`);
    return { employeeId: e.employeeId, email: e.email, name: fullName(e), earnings: s.earnings, deductions: s.deductions };
  });
  const r = await req.hrms('/payroll/commit-report', 'POST', { month: m.month, year: m.year, reportType: b.type, rows: send }, { timeout: 180000 });
  const failed = list(r.results).filter((x) => !x.ok);
  ok(res, { generated: r.generated, failed: failed.map((x) => x.name) }, 200, failed.length ? { warning: `${r.generated} of ${send.length} payslips saved. Not saved: ${failed.map((x) => x.name).join(', ')}.` } : {});
}));
// Remove a month's payslips. Employees who had asked for theirs are waiting again.
router.post('/payroll/delete', handle(async (req, res) => {
  const m = A.monthOf(req.body || {});
  if (!(await slips(req, m, true)).some((p) => p.status !== 'pending')) throw new HttpError(404, `There are no payslips for ${m.label}.`);
  const r = await req.hrms('/payroll/delete-report', 'POST', { month: m.month, year: m.year });
  ok(res, { deleted: r.deleted, reopened: r.reopenedRequests });
}));

// ---------------------------------------------------------------- reports, tracking, dashboard
// The original counts whole calendar months, also when the range starts or ends inside one.
router.get('/reports/attendance', handle(async (req, res) => {
  const from = dateOf(req.query.from), to = dateOf(req.query.to);
  if (from > to) throw new HttpError(400, 'From Date must be before To Date.');
  if (Date.parse(to) - Date.parse(from) > 731 * 864e5) throw new HttpError(400, 'Choose at most two years.');
  const { rows } = (await req.hrms(`/reports/attendance?startDate=${from}&endDate=${to}`)).data;
  ok(res, rows.map((r) => ({ ...V.pick(r, ['employeeId', 'department', 'designation', 'manager', 'status', 'present', 'late', 'absent', 'permission', 'lop', 'halfLop']), onTime: r.presentOnTime ?? Math.max(0, (r.present || 0) - (r.late || 0)), name: r.employeeName, halfday: r.halfDay, leave: r.leavedays })));
}));

const STATE = { office: 'active', travelling: 'active', active: 'active', idle: 'idle' };
// The original's own three groups: on the move, in the office, or not heard from.
const GROUP = { office: 'office', travelling: 'active', active: 'active' };
async function live(req) {
  const r = await req.hrms('/live-tracking');
  return { office: r.office ? { lat: r.office.lat, lng: r.office.lng, radius: r.office.radiusM } : A.OFFICE, people: list(r).map((p) => ({ employeeId: p.employeeId, name: p.name, role: p.role, department: p.dept || '', group: GROUP[p.status] || 'offline', located: p.status !== 'idle', state: STATE[p.status] || 'offline', place: p.site || 'Last known location', lat: p.lat ?? null, lng: p.lng ?? null, at: p.lastSeen, checkIn: p.checkInAt,
    // Today's path, which the original sends for people on the move.
    route: Array.isArray(p.route) && p.route.length > 1 ? p.route.filter((x) => x.lat != null && x.lng != null).map((x) => ({ lat: x.lat, lng: x.lng })) : null })) };
}
router.get('/live-tracking', handle(async (req, res) => ok(res, await live(req))));

router.get('/daily-routes', handle(async (req, res) => {
  const date = dateOf(req.query.date), [rows, all] = await Promise.all([req.hrms(`/attendance/daily-routes?date=${date}`), claims(req)]);
  ok(res, list(rows).filter((r) => r.checkIn).map((r) => ({
    employeeId: r.employeeId, name: r.name, email: r.email || '', role: r.designation, department: r.department || '', petrol: r.petrol ? Number(r.petrol.distance) || 0 : null, travel: r.travel ? Number(r.travel.distance) || 0 : null, checkIn: r.checkIn,
    from: r.checkInLat != null && r.checkInLng != null ? { lat: Number(r.checkInLat), lng: Number(r.checkInLng), office: !!r.checkInIsOffice || A.inOffice({ lat: Number(r.checkInLat), lng: Number(r.checkInLng) }) } : null, checkOut: r.checkOut, km: Number(r.totalDistanceKm) || 0, source: r.distanceSource,
    claims: all.filter((c) => c.employeeId === r.employeeId && c.date === date).map((c) => ({ type: c.type, amount: c.amount, status: c.status })),
  })).sort((a, b) => b.km - a.km));
}));
router.get('/daily-routes/:employeeId', handle(async (req, res) => {
  const r = await req.hrms(`/attendance/daily-route?date=${dateOf(req.query.date)}&employeeId=${enc(idOf(req.params.employeeId))}`);
  const at = (lat, lng, time) => (lat != null && lng != null ? [{ lat, lng, at: time }] : []);
  const points = (r.polyline || []).filter((p) => p.lat != null && p.lng != null).map((p) => ({ lat: p.lat, lng: p.lng, at: p.at || p.recordedAt || null }));
  ok(res, (points.length ? points : [...at(r.checkInLat, r.checkInLng, r.checkIn), ...at(r.checkOutLat, r.checkOutLng, r.checkOut)]).map((p) => ({ ...p, office: A.inOffice(p) })));
}));

// One employee's days between two dates, for the travel report. Like the original, at most 31.
router.get('/travel-report', handle(async (req, res) => {
  const from = dateOf(req.query.from), to = dateOf(req.query.to), id = idOf(req.query.employeeId), dates = [];
  if (!id) throw new HttpError(400, 'Choose an employee.');
  if (from > to) throw new HttpError(400, 'From Date must be before To Date.');
  for (let d = Date.parse(from); d <= Date.parse(to); d += 864e5) dates.push(new Date(d).toISOString().slice(0, 10));
  if (dates.length > 31) throw new HttpError(400, 'Choose at most 31 days.');
  const place = (lat, lng) => (typeof lat === 'number' && typeof lng === 'number' ? { lat, lng, office: A.inOffice({ lat, lng }) } : null), rows = [];
  // A few at a time: each day is a request to the ERM server.
  for (let i = 0; i < dates.length; i += 6) {
    rows.push(...await Promise.all(dates.slice(i, i + 6).map(async (date) => {
      const r = await req.hrms(`/attendance/daily-route?date=${date}&employeeId=${enc(id)}`), pts = (r.polyline || []).filter((p) => p.lat != null && p.lng != null);
      return { date, km: Number(r.totalDistanceKm) || 0, hasRoute: pts.length > 1, checkIn: r.checkIn || null, checkOut: r.checkOut || null, from: place(r.checkInLat, r.checkInLng), to: r.to ? place(r.to.lat, r.to.lng) : place(r.checkOutLat, r.checkOutLng) };
    })));
  }
  ok(res, rows);
}));

router.get('/dashboard', handle(async (req, res) => {
  const date = dateOf(req.query.date);
  const [rows, all, l, c, a, k, t] = await Promise.all([roster(req, date), staff(req), leaves(req, 'pending'), claims(req), corrections(req), complaints(req), live(req)]);
  const emps = all.filter(isWorking), deptOf = (r) => r.departmentName || r.department || 'No department', open = (x) => x.status === 'pending';
  ok(res, {
    date, holiday: A.isHoliday(date), counts: tally(rows), totalEmployees: emps.length, joinedThisMonth: emps.filter((e) => e.joiningDate.startsWith(ymd().slice(0, 7))).length,
    departments: [...new Set(emps.map(deptOf))].map((n) => ({ name: n, count: emps.filter((e) => deptOf(e) === n).length, present: rows.filter((r) => deptOf(r) === n && ['present', 'late', 'halfday', 'permission'].includes(r.status) && r.checkedIn).length })).sort((x, y) => y.count - x.count),
    pending: { leaves: l.filter(open).length, allowances: c.filter(open).length, attendance: a.filter(open).length, complaints: k.filter((x) => ['open', 'in-progress'].includes(x.status)).length },
    live: { active: t.people.filter((p) => p.state === 'active').length, idle: t.people.filter((p) => p.state === 'idle').length, points: t.people.filter((p) => p.lat != null).map(({ employeeId, name, lat, lng, state }) => ({ employeeId, name, lat, lng, state })) },
  });
}));

// ---------------------------------------------------------------- menu figures, search, bell
router.get('/stats', handle(async (req, res) => {
  const [emps, day, l] = await Promise.all([staff(req), days(req, `date=${ymd()}&limit=5000`), leaves(req, 'pending')]);
  ok(res, [[String(emps.filter(isWorking).length), 'Staff'], [String(day.filter((r) => r.checkedIn).length), 'Present'], [String(l.length), 'Leave requests']]);
}));
router.get('/search', handle(async (req, res) => {
  const q = text(req.query.q, 60).toLowerCase(), has = (...v) => v.join(' ').toLowerCase().includes(q);
  if (q.length < 2) return ok(res, []);
  const [emps, things] = await Promise.all([staff(req), assets(req)]);
  return ok(res, [
    ...emps.filter((e) => has(e.employeeId, fullName(e), e.email, e.phone, e.departmentName)).slice(0, 5).map((e) => ({ module: 'hrms', kind: 'Employee', link: '/hrms/employees', id: e.employeeId, title: fullName(e), sub: e.designationTitle || e.departmentName })),
    ...things.filter((a) => has(a.assetId, a.name, a.serial, a.emp)).slice(0, 5).map((a) => ({ module: 'hrms', kind: 'Asset', link: '/hrms/assets', id: a.assetId, title: a.name, sub: a.emp || a.status })),
  ]);
}));
// The original lists what is new but leaves "read" to each browser. Here it is remembered with
// the person's Master CRM account: everything up to a moment, and single ones after it.
const LINKS = { 'leave-permission-request': '/hrms/approvals', allowance: '/hrms/allowance', 'complain-register': '/hrms/complaint-register', 'attendance-requests': '/hrms/approvals?tab=attendance', announcements: '/hrms/announcements' };
const readState = (user) => { const s = (user.preferences || {}).hrmsRead; return { until: (s && s.until) || '', ids: (s && s.ids) || [] }; };
const saveRead = (user, hrmsRead) => { user.preferences = { ...(user.preferences || {}), hrmsRead }; return user.save(); };
router.get('/notifications', handle(async (req, res) => {
  const seen = readState(req.user), words = { pending: 'Waiting for a decision', approved: 'Approved', rejected: 'Rejected' };
  const items = list(await req.hrms('/notifications?limit=100')).map((n) => ({
    _id: String(n.id), module: 'hrms', type: n.type, title: n.title, message: words[V.low(n.status)] || '', link: LINKS[n.nav] || '/hrms', createdAt: n.timestamp,
    isRead: new Date(n.timestamp).toISOString() <= seen.until || seen.ids.includes(String(n.id)),
  }));
  res.json({ success: true, data: items, unreadCount: items.filter((n) => !n.isRead).length });
}));
router.post('/notifications/read-all', handle(async (req, res) => { await req.account(); await saveRead(req.user, { until: new Date().toISOString(), ids: [] }); res.json({ success: true }); }));
router.patch('/notifications/:key/read', handle(async (req, res) => {
  await req.account();
  const seen = readState(req.user), key = text(req.params.key, 60);
  await saveRead(req.user, { until: seen.until, ids: [...new Set([key, ...seen.ids])].slice(0, 100) });
  res.json({ success: true });
}));

module.exports = router;
