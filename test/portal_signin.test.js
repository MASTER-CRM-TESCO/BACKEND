// The main login takes the email and password of a person's own portal: the portal checks them and
// decides the role. Stand-in servers for the originals, and a store in memory for the database.
process.env.JWT_SECRET = 'test-secret';
const http = require('http');
const bcrypt = require('bcryptjs');
const request = require('supertest');

const User = require('../src/models/User');
const PortalPerson = require('../src/models/master/PortalPerson');
const users = [], people = [];
const later = (v) => { const p = Promise.resolve(v); p.select = () => p; p.sort = () => p; return p; };
User.findOne = (q) => { const m = JSON.stringify(q).toLowerCase(); return later(users.find((x) => m.includes(`"${x.email}"`)) || null); };
User.findById = (id) => later(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };
PortalPerson.findOne = (q) => later(people.find((p) => p.logins.includes(q.logins)) || null);
PortalPerson.findById = (id) => later(people.find((p) => String(p._id) === String(id)) || null);
PortalPerson.findOneAndUpdate = async ({ key }, u) => {
  let p = people.find((x) => x.key === key);
  if (!p) people.push(p = { _id: `p${people.length + 1}`, key, logins: [], links: {}, absent: {}, preferences: {} });
  for (const [k, v] of Object.entries(u.$set)) { const [a, b] = k.split('.'); if (b) p[a][b] = v; else p[k] = v; }
  for (const k of Object.keys(u.$unset)) { const [a, b] = k.split('.'); delete p[a][b]; }
  p.logins.push(u.$addToSet.logins);
  return p;
};

// ---- stand-ins: Design and Procurement, each with its own accounts and passwords
const stands = {
  design: [{ _id: 'd1', name: 'Asha', email: 'asha@x.com', role: 'design_head', pw: 'design-pw' }, { _id: 'd2', name: 'Bala', email: 'bala@x.com', role: 'design_team', pw: 'bala-pw' }, { _id: 'd3', name: 'Not The MD', email: 'md@x.com', role: 'design_head', pw: 'fake-pw' }],
  procurement: [{ _id: 'p1', id: 'p1', name: 'Pavi', email: 'pavi@x.com', designation: 'Purchase Manager', pw: 'pavi-pw' }],
};
let down = false;
const serve = (id) => http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const say = (s, j) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (down) return say(502, {});
  const list = stands[id];
  if (req.url.endsWith('/auth/login')) {
    const b = JSON.parse(raw || '{}'), who = JSON.stringify(b).toLowerCase(), u = list.find((x) => who.includes(`"${x.email}"`) && x.pw === b.password && !x.off);
    return u ? say(200, { token: `${id}-${u._id}` }) : say(401, { message: 'Invalid email or password' });
  }
  const u = list.find((x) => req.headers.authorization === `Bearer ${id}-${x._id}` && !x.off);
  if (!u) return say(401, { message: 'Invalid token' });
  return say(200, { user: { ...u, pw: undefined } });
});

const app = require('../src/app');
const login = (email, password) => request(app).post('/api/auth/login').send({ email, password });
const me = (r, headers) => request(app).get('/api/auth/me').set({ Authorization: `Bearer ${r.body.token}`, ...headers });
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n, x === undefined ? '' : JSON.stringify(x).slice(0, 400)); fail++; } };

(async () => {
  const servers = [];
  for (const id of ['design', 'procurement']) {
    const s = serve(id); await new Promise((r) => { s.listen(0, '127.0.0.1', r); }); servers.push(s);
    process.env[`${id.toUpperCase()}_API_URL`] = `http://127.0.0.1:${s.address().port}`;
  }
  const old = new User({ name: 'Old Session', email: 'old@x.com', password: 'x', access: [{ module: 'procurement', role: 'Purchase Manager' }] }); users.push(old);
  let was = await request(app).get('/api/auth/me').set({ Authorization: `Bearer ${require('../src/middleware/auth').signToken(old)}` });
  ok('a session without a portal sign-in ends, rather than ask for a second login', was.status === 401);
  users.pop();
  users.push(new User({ name: 'The MD', email: 'md@x.com', password: await bcrypt.hash('md-pw', 4), isSuperAdmin: true }));

  let r = await login('asha@x.com', 'design-pw');
  ok('a Design Head signs in with the Design password', r.status === 200 && r.body.home === 'design' && r.body.user.access[0].role === 'Design Head', r.body);
  ok('and is signed in to Design as well', r.body.sessions?.design?.token === 'design-d1' && !r.body.sessions.procurement);
  ok('no password and no account of Master CRM is made', !JSON.stringify(people).includes('design-pw') && users.length === 1);
  const mine = { 'X-Design-Token': 'design-d1' };
  let x = await me(r, mine); ok('the session works', x.status === 200 && x.body.user.modules.join() === 'design,erm', x.body);
  x = await me(r, {}); ok('not without the sign-in of the portal', x.status === 401);
  x = await me(r, { 'X-Design-Token': 'design-d2' }); ok("nor with somebody else's", x.status === 401);
  x = await request(app).get('/api/procurement/context').set({ Authorization: `Bearer ${r.body.token}`, ...mine }); ok('Procurement stays closed', x.status === 403, x.body);
  x = await request(app).get('/api/users').set({ Authorization: `Bearer ${r.body.token}`, ...mine }); ok('so does the user directory', x.status === 403);

  r = await login('bala@x.com', 'bala-pw'); ok('Design Team', r.body.user?.access[0].role === 'Design Team' && r.body.home === 'design', r.body);
  r = await login('pavi@x.com', 'pavi-pw'); ok('Procurement', r.body.user?.access[0].role === 'Purchase Manager' && r.body.home === 'procurement', r.body);
  const as = (role, email = 'bala@x.com', password = 'bala-pw') => request(app).post('/api/auth/login').send({ email, password, role });
  r = await as('Design Team'); ok('the right role chosen', r.status === 200 && r.body.home === 'design', r.body);
  r = await as('Design Head'); ok('a role that the login does not have is refused', r.status === 403 && /Choose Design Team/.test(r.body.message) && !r.body.token, r.body);
  r = await as('Managing Director'); ok('nobody becomes an MD by choosing it', r.status === 403 && !r.body.token, r.body);
  r = await as('Design Head', 'bala@x.com', 'wrong'); ok('a wrong password says nothing about roles', r.status === 401 && !/Design Team/.test(r.body.message), r.body);
  r = await login('pavi@x.com', 'wrong'); ok('wrong password', r.status === 401 && !r.body.token);
  r = await login('nobody@x.com', 'x'); ok('unknown person', r.status === 401 && !r.body.token);

  r = await login('md@x.com', 'fake-pw'); ok("a portal account with the MD's email does not open the MD's login", r.status === 401 && !r.body.token, r.body);
  r = await login('md@x.com', 'md-pw'); ok('the MD signs in with the Master CRM password', r.status === 200 && r.body.user.isSuperAdmin === true, r.body);

  down = true;
  r = await login('new@x.com', 'x'); ok('portals not answering: said so, not "wrong password"', r.status === 503 && !r.body.token, r.body);
  down = false;
  stands.design.push({ name: 'Nobody', email: 'noid@x.com', role: 'design_team', pw: 'noid-pw' });
  r = await login('noid@x.com', 'noid-pw'); ok('an answer without an account id opens nothing', r.status !== 200 && !r.body.token, r.body);
  stands.design[1].off = true;
  r = await login('bala@x.com', 'bala-pw'); ok('an account closed in the portal is closed here', r.status === 401);

  servers.forEach((s) => s.close());
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
