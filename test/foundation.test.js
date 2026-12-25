// Logic tests for the auth/RBAC foundation. No live MongoDB required:
// we construct (unsaved) Mongoose docs and exercise pure methods + middleware.
process.env.JWT_SECRET = 'test-secret';
const assert = require('assert');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../src/models/User');
const { requireModule, requireRole, signToken } = require('../src/middleware/auth');
const { isValidAccess, MODULE_IDS } = require('../src/config/modules');

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ✓', name); pass++; } catch (e) { console.log('  ✗', name, '→', e.message); fail++; } };

console.log('Module registry');
t('valid grant accepted', () => assert.ok(isValidAccess('sales', 'Sales Head')));
t('invalid role rejected', () => assert.ok(!isValidAccess('sales', 'President')));
t('invalid module rejected', () => assert.ok(!isValidAccess('nope', 'Sales Head')));
t('all 6 modules present', () => assert.strictEqual(MODULE_IDS.length, 6));

console.log('User access methods');
const coord = new User({ name: 'Indhumathi', email: 'i@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Coordinator' }] });
const md = new User({ name: 'MD', email: 'md@x.com', password: 'x', isSuperAdmin: true });
const multi = new User({ name: 'Multi', email: 'm@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Manager' }, { module: 'erm', role: 'Employee' }] });

t('coordinator can access sales', () => assert.ok(coord.canAccess('sales')));
t('coordinator cannot access hrms', () => assert.ok(!coord.canAccess('hrms')));
t('coordinator has correct role', () => assert.ok(coord.canAccess('sales', 'Sales Coordinator') && !coord.canAccess('sales', 'Sales Head')));
t('MD can access every module', () => assert.ok(MODULE_IDS.every((m) => md.canAccess(m))));
t('MD allowedModules = all', () => assert.strictEqual(md.allowedModules().length, 6));
t('multi-grant allowedModules', () => assert.deepStrictEqual(multi.allowedModules().sort(), ['erm', 'sales']));
t('rolesIn returns module roles', () => assert.deepStrictEqual(coord.rolesIn('sales'), ['Sales Coordinator']));
t('toSafeJSON omits password', () => assert.ok(!('password' in coord.toSafeJSON()) && Array.isArray(coord.toSafeJSON().modules)));

console.log('Password hashing');
t('bcrypt compare works', async () => {
  const hash = await bcrypt.hash('secret123', 10);
  const u = new User({ name: 'x', email: 'h@x.com', password: hash });
  assert.ok(await u.comparePassword('secret123'));
  assert.ok(!(await u.comparePassword('wrong')));
});

console.log('JWT');
t('sign + verify round-trip', () => {
  const token = signToken({ _id: 'abc123' });
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  assert.strictEqual(decoded.id, 'abc123');
});

console.log('requireModule / requireRole middleware');
const mkRes = () => { const r = { code: 200, body: null }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const run = (mw, user) => { let nexted = false; const res = mkRes(); mw({ user }, res, () => { nexted = true; }); return { nexted, res }; };

t('requireModule allows access holder', () => assert.ok(run(requireModule('sales'), coord).nexted));
t('requireModule blocks non-holder (403)', () => { const r = run(requireModule('hrms'), coord); assert.ok(!r.nexted && r.res.code === 403); });
t('requireModule allows MD everywhere', () => assert.ok(run(requireModule('procurement'), md).nexted));
t('requireRole enforces role', () => { assert.ok(run(requireRole('sales', 'Sales Coordinator'), coord).nexted); assert.ok(!run(requireRole('sales', 'Sales Head'), coord).nexted); });
t('requireRole lets MD through', () => assert.ok(run(requireRole('sales', 'Sales Head'), md).nexted));

setTimeout(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}, 300);
