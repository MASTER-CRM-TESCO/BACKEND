// HRMS goes through the original HRMS's server as the signed-in HR account. A small stand-in plays that server.
process.env.JWT_SECRET = 'test-secret';
const http = require('http');
const bcrypt = require('bcryptjs');
const request = require('supertest');
const { patch } = require('./helpers/memModel');

patch(require('../src/models/master/Notification'), []);
const User = require('../src/models/User');
const users = [];
User.findOne = (q) => { const m = JSON.stringify(q).toLowerCase(), u = users.find((x) => m.includes(x.email)) || null, p = Promise.resolve(u); p.select = () => p; return p; };
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

// ---- stand-in for the original HRMS
const oid = (n) => n.toString(16).padStart(24, '0'), today = new Date(Date.now() + 330 * 6e4).toISOString().slice(0, 10);
const E = (n, firstName, more = {}) => ({ _id: oid(n), employeeId: `T${n}`, firstName, lastName: 'X', email: `t${n}@x.com`, username: `t${n}`, phone: '9840012345', status: 'Active', role: 'employee', joiningDate: '2025-01-01', salary: 30000, address: { city: 'Chennai', zipCode: '600001' }, department: { _id: oid(90), name: 'Sales' }, designation: { _id: oid(91), title: 'Clerk' }, password: '$2a$SECRET', bankAccount: 'SECRET', ...more });
const emps = [E(1, 'Mala', { role: 'manager' }), E(2, 'Ravi', { assignedTo: 'Mala X' }), E(3, 'Solo', { salary: 0 })];
const leave = (n, managerStatus, status = 'pending') => ({ _id: oid(n), employeeId: 'T2', kind: 'leave', leaveType: 'Casual Leave', startDate: '2026-08-05', endDate: '2026-08-06', managerStatus, status });
let mode = 'up', seen = [], claims = {};
const server = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {}, path = req.url.split('?')[0].replace('/api', ''), send = (s, j) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (path !== '/auth/me') seen.push({ call: `${req.method} ${path}`, body, as: req.headers['x-admin-email'], secret: req.headers['x-admin-secret'] });
  if (mode === 'broken') return send(500, { message: 'stack trace with secrets' });
  if (path === '/auth/authenticate') {
    if (body.email !== 'hr@orig.com') return send(403, { message: 'This email is not authorised to access HRMS.' });
    return body.password === 'right' ? send(200, { success: true, token: 'tok-hr', user: { name: 'HR', email: 'hr@orig.com', role: 'admin', password: 'SECRET' } }) : send(401, { message: 'Incorrect password. Please try again.' });
  }
  if (path === '/auth/me') return req.headers.authorization === 'Bearer tok-hr' ? send(200, { success: true, user: { name: 'HR', email: 'hr@orig.com' } }) : send(401, { message: 'Invalid token' });
  if (path === '/employees' && req.method === 'GET') return send(200, { employees: emps, pages: 1 });
  if (path === '/employees') return send(201, { success: true, data: { ...body, _id: oid(50) } });
  if (path.startsWith('/employees/')) return send(200, { success: true, employee: { ...emps[1], ...body } });
  if (path === '/departments') return send(200, { data: [{ _id: oid(90), name: 'Sales' }] });
  if (path === '/designations') return send(200, { data: [{ _id: oid(91), title: 'Clerk', dept: 'Sales' }] });
  if (path === '/managers') return send(200, { data: [{ _id: oid(80), name: 'Mala X', email: 't1@x.com' }] });
  if (path === '/leave-requests') return send(200, { items: [leave(10, ''), leave(11, 'Approved'), leave(12, 'Rejected'), leave(13, 'Approved', 'approved')] });
  if (path === '/allowances') return send(200, { petrol: [], travel: [{ _id: oid(20), employeeId: 'T2', amount: 500, managerStatus: 'Approved', status: 'pending', ...claims[20] }, { _id: oid(21), employeeId: 'T2', amount: 500, managerStatus: 'Approved', status: 'pending', ...claims[21] }] });
  // This server stores no lower amount for the second claim.
  if (req.method === 'PATCH' && path.startsWith('/allowances/')) { if (path.endsWith(oid(20))) claims[20] = body; else claims[21] = { status: body.status }; return send(200, { success: true }); }
  if (path === '/attendance/mark-status') return send(200, { source: mode === 'local' ? 'local' : 'erm' });
  if (path === '/payroll/list') return send(200, { items: [] });
  if (path === '/payroll/commit-report') return send(200, { generated: 1, results: [{ name: 'Ravi X', ok: true }] });
  if (path === '/notifications') return send(200, { items: [{ id: 'leave-1', type: 'leave', title: 'Leave', timestamp: new Date(Date.now() - 6e4).toISOString(), nav: 'leave-permission-request', status: 'Pending' }, { id: 'allow-1', type: 'allowance', title: 'Claim', timestamp: new Date(Date.now() - 6e4).toISOString(), nav: 'allowance' }] });
  return send(200, { success: true, data: {} });
});

const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n); fail++; } };

(async () => {
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const hash = await bcrypt.hash('x', 4);
  for (const [email, access] of [['hr@x.com', [{ module: 'hrms', role: 'HR Admin' }, { module: 'design', role: 'Design Team' }]], ['sales@x.com', [{ module: 'sales', role: 'Sales Head' }]]]) {
    const u = new User({ name: email, email, employeeId: email, password: 'x', access }); u.password = hash; u.isActive = true; users.push(u);
  }
  const as = async (email) => {
    const token = (await request(app).post('/api/auth/login').send({ email, password: 'x' })).body.token;
    return (m, p, b, t = 'tok-hr') => request(app)[m](`/api/hrms/${p}`).set({ Authorization: `Bearer ${token}`, ...(t ? { 'X-HRMS-Token': t } : {}) }).send(b);
  };
  const hr = await as('hr@x.com'), sales = await as('sales@x.com');
  const login = (email, password, who = hr) => who('post', 'login', { email, password }, null);
  const did = (call) => seen.filter((s) => s.call === call), writes = () => seen.filter((s) => !s.call.startsWith('GET'));

  delete process.env.HRMS_API_URL;
  const unset = await login('hr@orig.com', 'right');
  ok('says so when no HRMS address is set', unset.status === 503 && /HRMS_API_URL/.test(unset.body.message));
  process.env.HRMS_API_URL = `http://127.0.0.1:${server.address().port}/api`;

  // ---- who gets in
  const good = await login('hr@orig.com', 'right');
  ok('existing HRMS email and password', good.status === 200 && good.body.data.token === 'tok-hr' && !/SECRET/.test(JSON.stringify(good.body)));
  ok('wrong password and unknown account', (await login('hr@orig.com', 'no')).status === 401 && /not authorised/.test((await login('a@b.com', 'right')).body.message));
  seen = [];
  ok('roles without HRMS cannot even sign in there', (await login('hr@orig.com', 'right', sales)).status === 403 && (await sales('get', 'employees')).status === 403 && !seen.length);
  const closed = await Promise.all([hr('get', 'employees', undefined, null), hr('get', 'employees', undefined, 'forged'), hr('delete', 'employees/T2', undefined, 'forged'), hr('post', 'notifications/read-all', {}, 'forged')]);
  ok('no or false HRMS sign-in: nothing read or changed', closed.every((r) => r.status === 403 && r.body.code === 'HRMS_LOGIN') && !seen.length);

  // ---- employees
  const all = await hr('get', 'employees');
  ok('employees, without passwords or bank details', all.body.data.length === 3 && all.body.data[1].departmentName === 'Sales' && !/SECRET/.test(JSON.stringify(all.body)));
  const person = { firstName: 'New', lastName: 'Joiner', username: 'newj', email: 'new@x.com', phone: '9840012345', joiningDate: today, departmentName: 'sales', designationTitle: 'Clerk', salary: 10000, employeeId: 'T10', assignedTo: 'Mala X', education: { degree: "Bachelor's Degree", university: 'b', fieldOfStudy: 'c', graduationYear: '2020' } };
  ok('a new employee needs a password', (await hr('post', 'employees', person)).status === 400);
  ok('same ID, email or username refused', (await hr('post', 'employees', { ...person, password: 'longenough', employeeId: 't2' })).status === 409 && (await hr('post', 'employees', { ...person, password: 'longenough', email: 'T2@x.com' })).status === 409 && !writes().length);
  const made = await hr('post', 'employees', { ...person, password: 'longenough', pf: 500 });
  const post = did('POST /employees')[0];
  ok('saved as the HR account, with the list entry', made.status === 201 && post.as === 'hr@orig.com' && !post.secret && post.body.department === oid(90) && did(`PUT /employees/${oid(50)}`)[0].body.pf === 500);
  seen = [];
  await hr('patch', 'employees/T2', { firstName: 'Ravi', phone: '9840099999', address: { city: 'Madurai' }, isSuperAdmin: true });
  ok('only changed, known fields are sent and the address is kept whole', JSON.stringify(writes().map((w) => w.body)) === JSON.stringify([{ phone: '9840099999', address: { city: 'Madurai', zipCode: '600001' } }]));
  ok('nobody reports to themselves or in a circle', (await hr('patch', 'employees/T1', { assignedTo: 'Mala X' })).status === 400 && (await hr('patch', 'employees/T1', { assignedTo: 'Ravi X' })).status === 400);
  seen = [];
  await hr('patch', 'employees/T1', { firstName: 'Malar' });
  ok('a renamed manager keeps the team', did(`PUT /employees/${oid(2)}`)[0].body.assignedTo === 'Malar X');
  ok('a department in use cannot be deleted', (await hr('delete', `departments/${oid(90)}`)).status === 409);

  // ---- attendance and requests
  ok('only Present, not in the future', (await hr('patch', 'attendance/mark', { employeeId: 'T2', date: today, status: 'absent' })).status === 400 && (await hr('patch', 'attendance/mark', { employeeId: 'T2', date: '2099-01-01' })).status === 400);
  ok('marked in ERM', !(await hr('patch', 'attendance/mark', { employeeId: 'T2', date: today })).body.warning);
  mode = 'local';
  ok('says so when ERM did not take it', /ERM server did not accept/.test((await hr('patch', 'attendance/mark', { employeeId: 'T2', date: today })).body.warning));
  mode = 'up'; seen = [];
  const decide = (kind, n, b = {}) => hr('post', `${kind}/${oid(n)}/decision`, { decision: 'Approved', ...b });
  ok('HR waits for the manager', (await decide('leave-requests', 10)).status === 409 && (await decide('leave-requests', 12)).status === 409);
  ok('a decided request stays decided', (await decide('leave-requests', 13)).status === 409 && !writes().length);
  ok('after the manager HR decides', (await decide('leave-requests', 11)).status === 200 && writes()[0].body.status === 'approved' && writes()[0].body.reviewedBy === 'HR');
  ok('no more than was claimed', (await decide('allowances', 20, { approvedAmount: 501 })).status === 400 && (await decide('allowances', 20, { approvedAmount: 400 })).body.data.rejectedAmount === 100);
  ok('says so when HRMS did not store the lower amount', /did not store the amount of 400/.test((await decide('allowances', 21, { approvedAmount: 400 })).body.warning));

  // ---- payroll
  const line = { employeeId: 'T2', raw: { days: 26, amount: 28000 } };
  ok('payslips for a finished month only', (await hr('post', 'payroll/commit', { month: +today.slice(5, 7), year: +today.slice(0, 4), type: 'employee', rows: [line] })).status === 400);
  ok('nobody twice, nobody unknown', (await hr('post', 'payroll/commit', { month: 8, year: 2026, type: 'employee', rows: [line, line] })).status === 400 && (await hr('post', 'payroll/commit', { month: 8, year: 2026, type: 'employee', rows: [{ ...line, employeeId: 'T99' }] })).status === 400);
  const pay = await hr('post', 'payroll/commit', { month: 8, year: 2026, type: 'employee', rows: [line] }); if (pay.status !== 200) console.log(pay.body);
  ok('payslips from the report', (await hr('post', 'payroll/commit', { month: 8, year: 2026, type: 'employee', rows: [line] })).body.data.generated === 1 && did('POST /payroll/commit-report')[0].body.rows[0].email === 't2@x.com');

  // ---- announcements
  const news = { title: 'A', description: 'B' }, file = (name, n) => ({ name, type: 'text/plain', data: Buffer.alloc(n, 'a').toString('base64') });
  ok('program files and large files refused', (await hr('post', 'announcements', { ...news, attachments: [file('a.exe', 3)] })).status === 400 && (await hr('post', 'announcements', { ...news, attachments: [file('a.txt', 5.1 * 1048576)] })).status === 413 && !did('POST /announcements').length);
  await hr('post', 'announcements', { ...news, attachments: [file('a.txt', 3)] });
  ok('an attachment is sent with the announcement', did('POST /announcements')[0].body.attachments[0].dataBase64 === 'YWFh');

  // ---- bell
  const bell = async () => (await hr('get', 'notifications')).body.unreadCount;
  const before = await bell(); await hr('patch', 'notifications/leave-1/read'); const one = await bell(); await hr('post', 'notifications/read-all', {});
  ok('read marks are remembered', before === 2 && one === 1 && (await bell()) === 0);

  mode = 'broken';
  const broken = await hr('get', 'complaints');
  ok('HRMS errors are not passed on', broken.status === 502 && !/secrets/.test(broken.body.message));
  await new Promise((r) => { server.close(r); server.closeAllConnections(); });
  ok('HRMS server down', (await hr('get', 'departments')).status === 503);

  console.log(`\n[hrms_bridge.test] ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
