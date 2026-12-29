// ERM goes through the original ERM's server as the signed-in employee. A small stand-in plays that server.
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

// ---- stand-in for the original ERM
const people = { 'tok-a': { userId: 'E1', name: 'Anu A', manager: true }, 'tok-b': { userId: 'E2', name: 'Bose B', manager: false } };
let mode = 'up', seen = [];
const server = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {}, path = req.url.split('?')[0], send = (s, j) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
  seen.push(`${req.method} ${path}`);
  if (mode === 'broken') return send(500, { message: 'stack trace with secrets' });
  if (path === '/api/auth/login') {
    if (body.userId === 'E3') return send(401, { message: 'No password set for this account' });
    const t = body.password === 'right' && Object.keys(people).find((k) => people[k].userId === body.userId);
    return t ? send(200, { token: t, user: { ...people[t], role: 'employee' } }) : send(401, { message: 'Invalid credentials' });
  }
  const me = people[(req.headers.authorization || '').replace('Bearer ', '')];
  if (!me) return send(401, { message: 'Invalid token' });
  if (path === '/api/manager/me') return send(200, { isManager: me.manager });
  if (path === '/api/leave/me') return send(200, [{ _id: '64b000000000000000000001', employeeId: me.userId, requestType: 'leave', leaveType: 'Sick Leave', startDate: '05/08/2026', endDate: '05/08/2026', status: 'pending' }]);
  if (path === '/api/profile/assets') return send(200, []);
  if (path === '/api/attendance/summary') return send(200, { records: [] });
  if (path === '/api/profile') return send(200, { employeeId: me.userId, firstName: me.name, salary: 99999, bankAccount: 'SECRET', password: '$2a$x' });
  return send(404, { message: 'Not found' });
});

const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n); fail++; } };

(async () => {
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const hash = await bcrypt.hash('x', 4);
  for (const [email, access] of [['sales@x.com', [{ module: 'sales', role: 'Sales Head' }]], ['none@x.com', [{ module: 'design', role: 'Design Team' }]]]) {
    const u = new User({ name: email, email, employeeId: email, password: 'x', access }); u.password = hash; u.isActive = true; users.push(u);
  }
  const as = async (email) => {
    const token = (await request(app).post('/api/auth/login').send({ email, password: 'x' })).body.token;
    return (m, p, b, erm) => request(app)[m](`/api/erm/${p}`).set({ Authorization: `Bearer ${token}`, ...(erm ? { 'X-ERM-Token': erm } : {}) }).send(b);
  };
  const sales = await as('sales@x.com'), none = await as('none@x.com');
  const login = (userId, password, who = sales) => who('post', 'login', { userId, password });

  delete process.env.ERM_API_URL;
  const unset = await login('E1', 'right');
  ok('says so when no ERM address is set', unset.status === 503 && /ERM_API_URL/.test(unset.body.message));
  process.env.ERM_API_URL = `${url}/api/`;

  ok('Master CRM login comes first', (await request(app).post('/api/erm/login').send({ userId: 'E1', password: 'right' })).status === 401);
  const a = await login('E1', 'right');
  ok('existing ID and password', a.status === 200 && a.body.data.token === 'tok-a');
  ok('for every role', (await login('e2', 'right', none)).body.data.token === 'tok-b');
  const wrong = await login('E1', 'wrong');
  ok('wrong password', wrong.status === 401 && wrong.body.message === 'Invalid credentials');
  ok('account without a password', /no password set/i.test((await login('E3', 'x')).body.message));

  const noTok = await sales('get', 'leaves');
  ok('no ERM sign-in, no data', noTok.status === 403 && noTok.body.code === 'ERM_LOGIN');
  ok('a made-up ERM token is refused', (await sales('get', 'leaves', undefined, 'forged')).body.code === 'ERM_LOGIN');
  ok('everyone gets their own records', (await sales('get', 'leaves?employeeId=E2', undefined, 'tok-a')).body.data.every((l) => l.employeeId === 'E1') && (await sales('get', 'leaves?employeeId=E1', undefined, 'tok-b')).body.data.every((l) => l.employeeId === 'E2'));
  const prof = await sales('get', 'profile', undefined, 'tok-a');
  ok('salary, bank and password stay on the ERM server', prof.status === 200 && !/99999|SECRET|\$2a/.test(JSON.stringify(prof.body)));

  seen = [];
  ok('team pages closed to non-managers', (await sales('get', 'team/leaves', undefined, 'tok-b')).status === 403 && (await sales('post', 'team/leaves/64b000000000000000000001/decision', { decision: 'Approved' }, 'tok-b')).status === 403 && seen.every((s) => s === 'GET /api/manager/me'));
  seen = [];
  ok('other ERM routes are not reachable', (await sales('patch', 'leave/64b000000000000000000001/status', { status: 'approved' }, 'tok-b')).status === 404 && !seen.some((s) => s.includes('/status')));

  mode = 'broken';
  const broken = await sales('get', 'leaves', undefined, 'tok-a');
  ok('ERM errors are not passed on', broken.status === 502 && !/secrets/.test(broken.body.message));
  await new Promise((r) => { server.close(r); server.closeAllConnections(); });
  ok('ERM server down', (await sales('get', 'leaves', undefined, 'tok-a')).status === 503);

  console.log(`\n[erm_bridge.test] ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
