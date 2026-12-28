// Login roles: who may sign in as what, where they land, and accounts saved under former names.
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { patch } = require('./helpers/memModel');

const notes = patch(require('../src/models/master/Notification'), [])._store;
patch(require('../src/models/procurement/PurchaseOrder'), []); patch(require('../src/models/procurement/Supplier'), []);
const User = require('../src/models/User');
const { MODULES } = require('../src/config/modules');
const users = [];
// Built with hydrate, the way Mongoose builds an account it reads from the database.
const stored = (key, access, extra) => users.push({ _id: new mongoose.Types.ObjectId(), name: key, email: `${key}@x.com`, password: bcrypt.hashSync('x', 4), isActive: true, access, ...extra });
const read = (d) => (d ? User.hydrate(d) : null);
User.findOne = (q) => { const d = users.find((x) => (q.$or || []).some((c) => c.email === x.email)); const p = Promise.resolve(read(d)); p.select = () => p; return p; };
User.findById = (id) => Promise.resolve(read(users.find((u) => String(u._id) === String(id))));
User.prototype.save = async function () { const d = users.find((u) => String(u._id) === String(this._id)); d.access = this.toObject().access; return this; };

User.find = () => ({ sort: async () => users.map(read) });

const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c, info) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n, info || ''); fail++; } };
const login = async (key, role, password = 'x') => { const r = await request(app).post('/api/auth/login').send({ email: `${key}@x.com`, password, ...(role ? { role } : {}) }); return { status: r.status, ...r.body }; };
const get = (path, token) => request(app).get(`/api${path}`).set({ Authorization: `Bearer ${token}` });

(async () => {
  const all = Object.values(MODULES).flatMap((m) => m.roles);
  ok('no role name is used twice', new Set(all).size === all.length);
  for (const [id, m] of Object.entries(MODULES)) for (const role of m.roles) {
    const key = role.toLowerCase().replace(/ /g, '');
    stored(key, [{ module: id, role }]);
    const chosen = await login(key, role), plain = await login(key);
    ok(`${role} signs in and lands on ${id}`, chosen.status === 200 && chosen.home === id && plain.home === id && plain.user.home === id, chosen);
    const other = all.find((r) => r !== role && r !== 'ERM');
    ok(`${role} cannot sign in as ${other}`, (await login(key, other)).status === 403);
    ok(`${role} may open their own ERM`, (await login(key, 'ERM')).home === 'erm');
  }
  ok('a wrong password is refused before the role is looked at', (await login('hradmin', 'Sales Head', 'no')).status === 401);
  ok('an unknown role is refused', (await login('hradmin', 'Manager')).status === 403);

  stored('md', [], { isSuperAdmin: true });
  ok('MD lands on the Master dashboard', (await login('md')).home === null);
  const mdLogin = await login('md', 'Managing Director');
  ok('Managing Director signs in as such', mdLogin.status === 200 && mdLogin.home === null);
  ok('nobody else may sign in as Managing Director', (await login('saleshead', 'Managing Director')).status === 403);
  const setPrefs = async (key, body) => (await request(app).patch('/api/auth/preferences').set({ Authorization: `Bearer ${(await login(key)).token}` }).send(body)).status;
  ok('only an MD changes settings', (await setPrefs('md', { landing: 'HRMS' })) === 200 && (await setPrefs('saleshead', { landing: 'HRMS' })) === 403 && (await setPrefs('hradmin', { browserAlerts: true, idleLogout: true })) === 403);
  ok('browser alerts stay open to HR', (await setPrefs('hradmin', { browserAlerts: true })) === 200);
  ok('only an MD sees or creates logins', (await get('/users', mdLogin.token)).status !== 403 && (await get('/users', (await login('saleshead')).token)).status === 403);
  ok('MD may choose any role', (await login('md', 'Accounts Manager')).home === 'procurement');
  stored('two', [{ module: 'sales', role: 'Sales Manager' }, { module: 'execution', role: 'Execution Head' }]);
  ok('several departments land on the Master dashboard', (await login('two')).home === null);

  stored('old1', [{ module: 'procurement', role: 'Purchase Admin' }]);
  stored('old2', [{ module: 'hrms', role: 'HR Manager' }, { module: 'erm', role: 'Employee' }]);
  stored('old3', [{ module: 'erm', role: 'Employee' }, { module: 'erm', role: 'Manager' }]);
  const roles = (r) => r.user.access.map((g) => g.role).join();
  const a = await login('old1', 'Accounts Manager'), b = await login('old2', 'HR Admin'), c = await login('old3', 'ERM');
  ok('former Purchase Admin works as Accounts Manager', a.home === 'procurement' && roles(a) === 'Accounts Manager');
  ok('former HR Manager works as HR Admin', b.home === 'hrms' && roles(b) === 'HR Admin,ERM');
  ok('former Employee and Manager become one ERM role', c.home === 'erm' && roles(c) === 'ERM');
  ok('the new names are stored at login', users.find((u) => u.name === 'old1').access[0].role === 'Accounts Manager');

  notes.push({ _id: '1', module: 'procurement', title: 'earlier', roles: ['Purchase Admin'], readBy: [] });
  const seen = async (key) => JSON.stringify((await get('/notifications/procurement', (await login(key)).token)).body).includes('earlier');
  ok('earlier Purchase Admin notifications reach the Accounts Manager only', (await seen('accountsmanager')) && !(await seen('purchasemanager')));
  ok('Accounts Manager and HR cannot manage logins', (await get('/team/procurement', a.token)).status === 403 && (await get('/team/hrms', b.token)).status === 403);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
