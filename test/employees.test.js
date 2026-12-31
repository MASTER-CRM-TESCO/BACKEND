// What a Managing Director gave an employee, against what the portals confirm (lib/employees.js), and
// who may use Settings > User & Role Management.
process.env.JWT_SECRET = 'test-secret';
const request = require('supertest');
const User = require('../src/models/User');
const users = [];
const matches = (u, c) => Object.entries(c).every(([k, v]) => (k === 'portal' ? (u.portal || []).some((l) => v.$elemMatch.door.$in.includes(l.door) && l.id === v.$elemMatch.id) : v instanceof RegExp ? v.test(u[k] || '') : k === '_id' ? !(v.$nin || [v.$ne]).map(String).includes(String(u._id)) : u[k] === v));
User.findOne = (q) => { const { $or, ...rest } = q, u = users.find((x) => ($or || [{}]).some((c) => matches(x, c)) && matches(x, rest)) || null, p = Promise.resolve(u); p.select = () => p; return p; };
User.find = (q) => { const { $or, ...rest } = q; return Promise.resolve(users.filter((x) => ($or || [{}]).some((c) => matches(x, c)) && matches(x, rest))); };
User.countDocuments = () => Promise.resolve(1);
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

const employees = require('../src/lib/employees');
const app = require('../src/app');
const { signToken } = require('../src/middleware/auth');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n, x === undefined ? '' : JSON.stringify(x)); fail++; } };
const refused = (fn) => { try { fn(); return ''; } catch (e) { return `${e.status} ${e.message}`; } };

(async () => {
  const asha = new User({ name: 'Asha', employeeId: 'T1', email: 'asha@x.com', access: [{ module: 'design', role: 'Design Team' }], portal: [{ door: 'design', id: 'd1' }] });
  const tom = new User({ name: 'Tom', employeeId: 'T2', username: 'tom', access: [{ module: 'execution', role: 'Execution Team' }] });
  const md = new User({ name: 'The MD', employeeId: 'M1', email: 'md@x.com', password: 'x'.repeat(8), isSuperAdmin: true });
  users.push(asha, tom, md);
  ok('an account without a password is never opened with one', (await asha.comparePassword('')) === false && (await asha.comparePassword(undefined)) === false);
  ok('no email is stored as none', new User({ name: 'x', email: '' }).email === undefined && md.toSafeJSON().password === undefined);

  const design = (role, id = 'd1') => ({ door: 'design', module: 'design', id, role }), exec = { door: 'execution', module: 'execution', id: 'e1', role: 'Execution Head' }, ermAcc = { door: 'erm', module: 'erm', id: 'p1', role: 'ERM' };
  ok('same role on both sides opens', employees.admit(asha, [design('Design Team')]).length === 1);
  ok('ERM comes along', employees.admit(asha, [design('Design Team'), ermAcc]).length === 2);
  ok('a department that was not given stays closed', employees.admit(asha, [design('Design Team'), exec]).map((a) => a.module).join() === 'design');
  ok('a higher role in the portal is not taken over', /^403 .*Design Head/.test(refused(() => employees.admit(asha, [design('Design Head'), ermAcc]))));
  ok('another portal account with the same email is refused', /^403 .*another account/.test(refused(() => employees.admit(asha, [design('Design Team', 'd9')]))));
  ok('a login of another department is refused', /^403/.test(refused(() => employees.admit(asha, [exec]))));
  ok('a Managing Director does not come in through a portal', /^401/.test(refused(() => employees.admit(md, [design('Design Head')]))));
  asha.isActive = false; ok('deactivated is refused', /^403 .*deactivated/.test(refused(() => employees.admit(asha, [design('Design Team')])))); asha.isActive = true;

  ok('found by the checked account, whatever was typed', (await employees.find([{ doors: ['design'], id: 'd1', email: 'new@x.com' }], 'something')) === asha);
  ok('found by the username while not checked', (await employees.find([{ doors: ['execution'], id: 'e1', email: '' }], 'TOM')) === tom);
  ok('the same username in another portal is somebody else', (await employees.find([{ doors: ['design'], id: 'd5', email: 'thomas@x.com' }], 'asha')) === null);

  const as = (u) => ({ Authorization: `Bearer ${signToken(u)}` });
  const sent = await Promise.all([['get', '/users'], ['get', '/users/log'], ['get', '/users/people'], ['put', '/users/entry'], ['post', '/users'], ['patch', `/users/${tom._id}`], ['post', `/users/${md._id}/password`], ['post', `/users/${tom._id}/check`], ['delete', `/users/${asha._id}`]].map(([m, p]) => request(app)[m](`/api${p}`).set(as(tom)).send(m === 'get' ? undefined : { isSuperAdmin: true, newPassword: 'taken-over-1' })));
  ok('only a Managing Director manages users', sent.every((r) => r.status === 403), sent.map((r) => r.status));
  let r = await request(app).post('/api/users').set(as(md)).send({ name: 'Asha B', employeeId: 't1', email: 'b@x.com', password: 'x'.repeat(8), access: asha.access });
  ok('an Employee ID is used once', r.status === 409 && /Asha/.test(r.body.message), r.body);
  ok('and the answer shows whose it is, without secrets', r.body.code === 'CONFLICT' && r.body.conflicts[0].other.employeeId === 'T1' && r.body.conflicts[0].fields[0].field === 'employeeId' && !/password|token/i.test(JSON.stringify(r.body)), r.body);
  r = await request(app).patch(`/api/users/${tom._id}`).set(as(md)).send({ employeeId: 'T1', email: 'tom@x.com', resolve: [{ id: String(asha._id), action: 'move', fields: ['email'] }] }); ok('an answer to another question does not count', r.status === 409 && tom.employeeId === 'T2', r.body);
  r = await request(app).patch(`/api/users/${md._id}`).set(as(md)).send({ isActive: false }); ok('nobody closes their own access', r.status === 400);
  r = await request(app).delete(`/api/users/${md._id}`).set(as(md)); ok('nor deletes their own account', r.status === 400 && /own account/.test(r.body.message), r.body);
  const before = as(md); md.sessionsFrom = new Date(Date.now() + 5); ok('a reset ends earlier sessions', (await request(app).get('/api/auth/me').set(before)).status === 401);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
