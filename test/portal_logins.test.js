// The login pages of the original portals send what the originals' own pages send, and show the
// originals' own answers: the chosen role, wrong logins, and the code for a forgotten password.
process.env.JWT_SECRET = 'test-secret';
const http = require('http');
const bcrypt = require('bcryptjs');
const request = require('supertest');

const User = require('../src/models/User');
const users = [];
User.findOne = (q) => { const m = JSON.stringify(q).toLowerCase(), u = users.find((x) => m.includes(`"${x.email}"`)) || null, p = Promise.resolve(u); p.select = () => p; return p; };
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

// ---- stand-in for the original servers: answers with what the test sets, keeps what it was sent
let seen = {}, answers = {};
const server = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const path = req.url.replace('/api', ''), [status, json] = answers[path] || [404, { message: 'Not found' }];
  if (raw) seen[path] = JSON.parse(raw);
  res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json));
});

const app = require('../src/app');
const { signToken } = require('../src/middleware/auth');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n); fail++; } };

(async () => {
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const url = `http://127.0.0.1:${server.address().port}`;
  for (const k of ['PROCUREMENT_API_URL', 'SALES_COORDINATOR_API_URL', 'SALES_MANAGER_API_URL', 'SALES_HEAD_API_URL', 'HRMS_API_URL', 'ERM_API_URL']) process.env[k] = url;
  const hash = await bcrypt.hash('x', 4);
  const u = new User({ name: 'Asha', email: 'asha@x.com', password: 'x', access: ['procurement', 'sales', 'hrms', 'design'].map((module) => ({ module, role: { procurement: 'Purchase Manager', sales: 'Sales Manager', hrms: 'HR Admin', design: 'Design Team' }[module] })) }); u.password = hash; u.isActive = true; users.push(u);
  const token = signToken(u);
  const post = (path, body) => request(app).post(`/api${path}`).set({ Authorization: `Bearer ${token}` }).send(body);

  // Procurement
  answers = { '/auth/login': [200, { token: 't1' }], '/auth/me': [200, { user: { id: 1, name: 'Pavi', email: 'p@x.com', designation: 'Purchase Head' } }] };
  let r = await post('/procurement/login', { userId: ' p@x.com ', password: 'pw', designation: 'Purchase Head' });
  ok('Procurement gets the role chosen on its page', r.status === 200 && seen['/auth/login'].designation === 'Purchase Head' && seen['/auth/login'].email === 'p@x.com');
  await post('/procurement/login', { userId: 'p@x.com', password: 'pw' });
  ok('and none when none was chosen', !('designation' in seen['/auth/login']));
  answers['/auth/login'] = [403, { message: 'This account is registered as Purchase Head. Please select "Purchase Head" to sign in.' }];
  r = await post('/procurement/login', { userId: 'p@x.com', password: 'pw', designation: 'Purchase Manager' });
  ok('the wrong role: its own message', r.status === 403 && /registered as Purchase Head/.test(r.body.message));

  ok('a forgotten password needs a Master CRM login', (await request(app).post('/api/procurement/forgot/send').send({ email: 'p@x.com' })).status === 401);
  answers['/auth/forgot-password'] = [200, { success: true, message: 'OTP generated.' }];
  r = await post('/procurement/forgot/send', { email: 'p@x.com' });
  ok('step 1: the code is asked for', r.status === 200 && !r.body.data.devOtp && seen['/auth/forgot-password'].email === 'p@x.com');
  answers['/auth/forgot-password'] = [404, { message: 'No Purchase Manager account with this email' }];
  ok('an unknown email: its own message', (await post('/procurement/forgot/send', { email: 'no@x.com' })).body.message === 'No Purchase Manager account with this email');
  answers['/auth/verify-otp'] = [200, { success: true }]; answers['/auth/reset-password'] = [200, { success: true }];
  r = await post('/procurement/forgot/verify', { email: 'p@x.com', otp: '123456' });
  ok('step 2: the code is checked', r.status === 200 && seen['/auth/verify-otp'].otp === '123456');
  r = await post('/procurement/forgot/reset', { email: 'p@x.com', otp: '123456', newPassword: 'new-pass-1' });
  ok('step 3: the new password is set', r.status === 200 && seen['/auth/reset-password'].newPassword === 'new-pass-1' && seen['/auth/reset-password'].otp === '123456');
  answers['/auth/verify-otp'] = [400, { message: 'Invalid OTP' }];
  const tries = []; for (let i = 0; i < 11; i++) tries.push((await post('/procurement/forgot/verify', { email: 'p@x.com', otp: String(i) })).status);
  ok('codes cannot be guessed without end', tries.slice(0, 10).every((s) => s === 400) && tries[10] === 429);

  // Sales
  answers = { '/auth/login': [200, { token: 't2' }], '/auth/me': [200, { user: { id: 2, name: 'Manu', role: 'Sales Manager' } }] };
  r = await post('/sales/login', { role: 'Sales Manager', userId: 'm@x.com', password: 'pw', designation: 'Business Development Executive' });
  ok('the Sales Manager portal gets the chosen designation', r.status === 200 && seen['/auth/login'].designation === 'Business Development Executive' && seen['/auth/login'].role === 'Sales Manager');
  answers['/auth/me'] = [200, { user: { id: 2, name: 'Hema', role: 'Sales Head' } }];
  await post('/sales/login', { role: 'Sales Head', userId: 'h@x.com', password: 'pw', designation: 'Manager' });
  ok('the other Sales portals do not', !('designation' in seen['/auth/login']));

  // HRMS and ERM
  answers = { '/auth/send-otp': [200, { success: true, delivered: false, message: 'OTP generated. Email service is not configured.' }], '/auth/reset-password': [200, { success: true, token: 't3', user: { name: 'HR', email: 'hr@x.com', role: 'admin', secret: 'no' } }], '/auth/login': [401, { message: 'Invalid credentials, as the ERM words it' }] };
  ok('HRMS: its own words about the code', (await post('/hrms/forgot/send', { email: 'hr@x.com' })).body.message === 'OTP generated. Email service is not configured.');
  r = await post('/hrms/forgot/reset', { resetToken: 'x', password: 'new-pass-1' });
  ok('HRMS: a new password signs in', r.body.data.token === 't3' && r.body.data.user.email === 'hr@x.com' && !r.body.data.user.secret);
  ok('ERM: its own words about a wrong login', (await post('/erm/login', { userId: 'a@x.com', password: 'no' })).body.message === 'Invalid credentials, as the ERM words it');

  console.log(`${pass} passed, ${fail} failed`);
  server.close(); process.exit(fail ? 1 : 0);
})();
