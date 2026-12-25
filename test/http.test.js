// End-to-end HTTP test of the Express app WITHOUT MongoDB:
// the User model's DB calls (findOne/findById/save) are backed by an in-memory store,
// so real routes, JWT auth and module gating are exercised through supertest.
process.env.JWT_SECRET = 'test-secret';
const assert = require('assert');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const User = require('../src/models/User');
const app = require('../src/app');

// --- in-memory user store ---
const store = [];
async function addUser(data) {
  const u = new User(data);
  u._id = new mongoose.Types.ObjectId();
  u.password = await bcrypt.hash(data.password, 10);
  u.isActive = data.isActive !== false;
  store.push(u);
  return u;
}
const matchOr = (or) => store.find((u) => or.some((c) =>
  (c.email && u.email === String(c.email).toLowerCase()) || (c.employeeId && u.employeeId === c.employeeId)));

// stub Mongoose DB methods
User.findOne = (q) => { const u = q.$or ? matchOr(q.$or) : store.find((x) => x.email === String(q.email || '').toLowerCase()); const p = Promise.resolve(u || null); p.select = () => Promise.resolve(u || null); return p; };
User.findById = (id) => Promise.resolve(store.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { console.log('  ✓', name); pass++; } else { console.log('  ✗', name); fail++; } };

(async () => {
  await addUser({ name: 'Indhumathi T', email: 'indhumathi@tescostructures.com', password: 'tesco123', access: [{ module: 'sales', role: 'Sales Coordinator' }] });
  await addUser({ name: 'Vimal R', email: 'vimal.md@tescostructures.com', password: 'tesco123', isSuperAdmin: true });

  // health
  const h = await request(app).get('/api/health');
  ok('GET /api/health → 200', h.status === 200 && h.body.status === 'ok');

  // module catalog
  const mods = await request(app).get('/api/modules');
  ok('GET /api/modules lists 6 modules', mods.status === 200 && Object.keys(mods.body.modules).length === 6);

  // login — bad password
  const bad = await request(app).post('/api/auth/login').send({ email: 'indhumathi@tescostructures.com', password: 'wrong' });
  ok('login wrong password → 401', bad.status === 401);

  // login — coordinator
  const login = await request(app).post('/api/auth/login').send({ email: 'indhumathi@tescostructures.com', password: 'tesco123' });
  ok('login → 200 + token + modules', login.status === 200 && !!login.body.token && login.body.user.modules.includes('sales'));
  const token = login.body.token;

  // protected without token
  const noTok = await request(app).get('/api/auth/me');
  ok('GET /me without token → 401', noTok.status === 401);

  // /me with token
  const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
  ok('GET /me with token → user', me.status === 200 && me.body.user.email === 'indhumathi@tescostructures.com');

  // module gate — coordinator CAN access sales
  const sales = await request(app).get('/api/sales/context').set('Authorization', `Bearer ${token}`);
  ok('GET /api/sales/context (has access) → 200', sales.status === 200 && sales.body.roles.includes('Sales Coordinator'));

  // module gate — coordinator CANNOT access hrms
  const hrms = await request(app).get('/api/hrms/context').set('Authorization', `Bearer ${token}`);
  ok('GET /api/hrms/context (no access) → 403', hrms.status === 403);

  // MD can access everything
  const mdLogin = await request(app).post('/api/auth/login').send({ email: 'vimal.md@tescostructures.com', password: 'tesco123' });
  const mdTok = mdLogin.body.token;
  const mdHrms = await request(app).get('/api/hrms/context').set('Authorization', `Bearer ${mdTok}`);
  ok('MD can access hrms → 200', mdHrms.status === 200 && mdHrms.body.isSuperAdmin === true);
  const mdProc = await request(app).get('/api/procurement/health').set('Authorization', `Bearer ${mdTok}`);
  ok('MD can access procurement → 200', mdProc.status === 200);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
