// Auth profile + change-password — the endpoints the Account / Settings pages now call.
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');

const User = require('../src/models/User');
const users = [];
async function addUser(d) {
  const u = new User(d); u._id = new mongoose.Types.ObjectId();
  u._pw = await bcrypt.hash(d.password, 10); u.isActive = true;
  u.comparePassword = async function (pw) { return bcrypt.compare(pw, this._pw); };
  u.toSafeJSON = function () { return { id: this._id, name: this.name, phone: this.phone, designation: this.designation }; };
  u.save = async function () { if (this.password && this.password !== d.password) { this._pw = await bcrypt.hash(this.password, 10); } return this; };
  users.push(u); return u;
}
User.findOne = (q) => { const u = q.$or ? users.find((x) => q.$or.some((c) => c.email && x.email === String(c.email).toLowerCase())) : null; const p = Promise.resolve(u || null); p.select = () => Promise.resolve(u || null); return p; };
User.findById = (id) => { const u = users.find((x) => String(x._id) === String(id)) || null; const p = Promise.resolve(u); p.select = () => Promise.resolve(u); return p; };

mongoose.Model.updateMany = async () => ({ modifiedCount: 0 }); // renames follow into records
require('./helpers/memModel').patch(require('../src/models/hrms/Employee'), []);
const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  \u2713', n); pass++; } else { console.log('  \u2717', n); fail++; } };

(async () => {
  await addUser({ name: 'Vimal R', email: 'v@x.com', password: 'oldpass1', access: [{ module: 'hrms', role: 'HR Head' }] });
  const token = (await request(app).post('/api/auth/login').send({ email: 'v@x.com', password: 'oldpass1' })).body.token;
  const A = { Authorization: `Bearer ${token}` };

  const prof = await request(app).patch('/api/auth/profile').set(A).send({ name: 'Vimal Raj', phone: '98765', designation: 'MD' });
  ok('Profile update succeeds', prof.status === 200 && prof.body.user.name === 'Vimal Raj' && prof.body.user.phone === '98765');

  const wrong = await request(app).post('/api/auth/change-password').set(A).send({ currentPassword: 'nope', newPassword: 'newpass1' });
  ok('Change password rejects wrong current (401)', wrong.status === 401);

  const short = await request(app).post('/api/auth/change-password').set(A).send({ currentPassword: 'oldpass1', newPassword: '123' });
  ok('Change password rejects short new (400)', short.status === 400);

  const good = await request(app).post('/api/auth/change-password').set(A).send({ currentPassword: 'oldpass1', newPassword: 'newpass1' });
  ok('Change password succeeds with correct current', good.status === 200 && good.body.success === true);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
