// View Individual Accounts: who may view, whose account, view only, and the log of every visit.
process.env.JWT_SECRET = 'test-secret';
const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');
const request = require('supertest');
const { patch } = require('./helpers/memModel');

const model = (m, n, seed) => patch(require(`../src/models/${m}/${n}`), seed);
const lead = (id, manager, by) => ({ id, name: `Client ${id}`, manager, status: 'NEW LEAD', history: [{ timestamp: '28-12-2026, 09:00', message: 'Lead created', by }], createdBy: by });
const leads = model('sales', 'Lead', [lead('LD-1', 'Sam', 'Cora'), lead('LD-2', 'Mia', 'Cora'), lead('LD-3', 'Sam', 'Sam')]);
for (const n of ['Appointment', 'Quotation', 'Order', 'Payment', 'Pipeline']) model('sales', n);
model('design', 'DesignRequest', [{ id: 'REQ-1', projectName: 'A', assignedDesigner: 'Dan', status: 'Assigned' }, { id: 'REQ-2', projectName: 'B', assignedDesigner: 'Eve', status: 'Assigned' }]);
model('design', 'Submittal'); model('design', 'Document');
model('procurement', 'Supplier', [{ vid: 'VEN-001', name: 'Steel', status: 'Ongoing' }]); model('procurement', 'PurchaseOrder'); model('procurement', 'Payment');
model('master', 'Notification');

const AccountView = require('../src/models/master/AccountView');
const views = [];
let broken = false;
const hit = (d, f) => Object.entries(f).every(([k, v]) => (k === 'lastAt' ? d.lastAt >= v.$gte : v === null ? !d[k] : String(d[k]) === String(v)));
const change = (d, u) => { Object.assign(d, u.$set || {}); for (const [k, v] of Object.entries(u.$addToSet || {})) if (!d[k].includes(v)) d[k].push(v); for (const [k, v] of Object.entries(u.$inc || {})) d[k] += v; };
AccountView.findOneAndUpdate = async (f) => views.find((d) => hit(d, f)) || null;
AccountView.create = async (d) => { if (broken) throw new Error('disk full'); const x = { _id: new mongoose.Types.ObjectId(), pages: [], blocked: 0, ...d }; views.push(x); return x; };
AccountView.updateOne = async (f, u) => change(views.find((d) => String(d._id) === String(f._id)), u);
AccountView.updateMany = async (f, u) => views.filter((d) => hit(d, f)).forEach((d) => change(d, u));
AccountView.find = (f) => ({ sort: () => ({ limit: async () => views.filter((d) => hit(d, f)) }) });

const User = require('../src/models/User');
const users = [];
const add = (name, access, extra = {}) => { const u = { _id: new mongoose.Types.ObjectId(), name, email: `${name.toLowerCase()}@x.com`, employeeId: `TES-${name}`, password: 'hash', isActive: true, access: access.map(([module, role]) => ({ module, role })), ...extra }; users.push(u); return String(u._id); };
const id = {
  md: add('Max', [], { isSuperAdmin: true }), head: add('Hana', [['sales', 'Sales Head']]), sm: add('Sam', [['sales', 'Sales Manager']]), sc: add('Cora', [['sales', 'Sales Coordinator']]),
  both: add('Bo', [['sales', 'Sales Manager'], ['sales', 'Sales Head']]), dt: add('Dan', [['design', 'Design Team']]), dh: add('Dora', [['design', 'Design Head']]),
  pm: add('Pat', [['procurement', 'Purchase Manager']]), am: add('Amy', [['procurement', 'Accounts Manager']]), et: add('Eli', [['execution', 'Execution Team']]), eh: add('Edna', [['execution', 'Execution Head']]), hr: add('Hugo', [['hrms', 'HR Admin']]),
};
const read = (d) => (d ? User.hydrate(d) : null);
User.findById = async (x) => read(users.find((u) => String(u._id) === String(x)));
User.find = (f) => ({ sort: async () => users.filter((u) => (!f._id || String(u._id) === String(f._id)) && !(f.isSuperAdmin && u.isSuperAdmin) && u.access.some((g) => g.module === f['access.module'])).map(read) });

const { signToken } = require('../src/middleware/auth');
const app = require('../src/app');
const call = (who, method, path, view, body) => { const r = request(app)[method](`/api${path}`).set('Authorization', `Bearer ${signToken({ _id: id[who] })}`); if (view) r.set('X-View-Account', id[view] || view); return body ? r.send(body) : r; };
const ids = (r) => r.body.data.map((x) => x.id).sort();

test('the list holds the team members of each module, with their IDs, and no head', async () => {
  const names = async (m) => (await call('md', 'get', `/accounts/${m}`)).body.data.map((u) => u.name);
  assert.deepEqual(await names('sales'), ['Cora', 'Sam']);
  assert.deepEqual(await names('design'), ['Dan']);
  assert.deepEqual(await names('execution'), ['Eli']);
  assert.deepEqual(await names('procurement'), ['Pat']);
  const { body } = await call('md', 'get', '/accounts/sales');
  assert.equal(body.data[1].employeeId, 'TES-Sam');
  assert.ok(!/password|hash/.test(JSON.stringify(body)));
});

test('HRMS and ERM have no viewing', async () => {
  for (const m of ['hrms', 'erm', 'constructor']) assert.equal((await call('md', 'get', `/accounts/${m}`)).status, 403);
  assert.equal((await call('md', 'get', '/notifications/hrms', 'hr')).status, 403);
});

test('only a Managing Director may list, open or view', async () => {
  for (const who of ['head', 'sm', 'sc', 'both']) {
    assert.equal((await call(who, 'get', '/accounts/sales')).status, 403);
    assert.equal((await call(who, 'get', '/accounts/sales/log')).status, 403);
    assert.equal((await call(who, 'post', `/accounts/sales/${id.sm}/open`)).status, 403);
    assert.equal((await call(who, 'get', '/sales/leads', 'sm')).status, 403);
  }
});

test('the MD sees what the employee sees', async () => {
  assert.deepEqual(ids(await call('md', 'get', '/sales/leads', 'sm')), ['LD-1', 'LD-3']);
  assert.deepEqual(ids(await call('md', 'get', '/sales/leads', 'sc')), ['LD-1', 'LD-2', 'LD-3']);
  assert.deepEqual(ids(await call('md', 'get', '/design/requests', 'dt')), ['REQ-1']);
  assert.deepEqual(ids(await call('md', 'get', '/design/requests')), ['REQ-1', 'REQ-2']);
  const ctx = (await call('md', 'get', '/sales/context', 'sm')).body;
  assert.deepEqual([ctx.roles, ctx.isSuperAdmin], [['Sales Manager'], false]);
  assert.equal((await call('md', 'get', '/overview/sales', 'sm')).body.data[0][0], '2');
  assert.ok(!('out' in (await call('md', 'get', '/procurement/vendors', 'pm')).body.data[0]), 'money stays hidden in the account of a Purchase Manager');
  assert.equal((await call('md', 'get', '/sales/approvals', 'sm')).status, 403);
});

test('heads, the Accounts Manager, other MDs and people of another module cannot be viewed', async () => {
  for (const [m, path, who] of [['sales', '/sales/leads', 'head'], ['sales', '/sales/leads', 'both'], ['sales', '/sales/leads', 'dt'], ['sales', '/sales/leads', 'md'], ['design', '/design/requests', 'dh'], ['execution', '/execution/projects', 'eh'], ['procurement', '/procurement/vendors', 'am'], ['sales', '/sales/leads', 'someone']]) {
    assert.equal((await call('md', 'get', path, who)).status, 404, who);
    assert.equal((await call('md', 'post', `/accounts/${m}/${id[who] || who}/open`)).status, 404, who);
  }
});

test('viewing changes nothing', async () => {
  const before = JSON.stringify([leads._store, users]);
  for (const [method, path] of [['post', '/sales/leads'], ['patch', '/sales/leads/LD-1'], ['delete', '/sales/leads/LD-1'], ['post', '/sales/leads/LD-1/follow-up'], ['post', '/notifications/sales/read-all']]) {
    const r = await call('md', method, path, 'sm', { name: 'X' });
    assert.equal(r.status, 403, path); assert.match(r.body.message, /view only/);
  }
  assert.equal(JSON.stringify([leads._store, users]), before);
});

test('activities are those that the records carry the name of', async () => {
  const of = async (who) => (await call('md', 'get', `/accounts/sales/${id[who]}/activity`)).body.data;
  assert.deepEqual((await of('sm')).map((a) => [a.id, a.what, a.at]), [['LD-3', 'Lead created', '2026-12-28T09:00']]);
  assert.deepEqual((await of('sc')).map((a) => a.id).sort(), ['LD-1', 'LD-2']);
});

test('every visit is in the log, once, with pages, refused changes and its end', async () => {
  await call('md', 'post', `/accounts/sales/${id.sm}/close`);
  views.length = 0;
  await call('md', 'post', `/accounts/sales/${id.sm}/open`);
  await Promise.all(['/sales/leads', '/sales/orders', '/sales/leads'].map((p) => call('md', 'get', p, 'sm')));
  await call('md', 'delete', '/sales/leads/LD-1', 'sm');
  await call('md', 'post', `/accounts/sales/${id.sm}/close`);
  const [v, ...more] = (await call('md', 'get', '/accounts/sales/log')).body.data;
  assert.equal(more.length, 0);
  assert.deepEqual([v.viewerName, v.accountName, v.employeeId, v.role, v.blocked, [...v.pages].sort()], ['Max', 'Sam', 'TES-Sam', 'Sales Manager', 1, ['leads', 'orders']]);
  assert.ok(v.startedAt && v.endedAt);
  await call('md', 'get', '/sales/leads', 'sm');
  assert.equal(views.length, 2, 'a new visit after closing');
});

test('nothing is shown when the visit cannot be logged', async () => {
  broken = true;
  await call('md', 'post', `/accounts/sales/${id.sc}/close`);
  const again = await call('md', 'get', '/sales/leads', 'sc');
  broken = false;
  assert.equal(again.status, 500); assert.equal(again.body.data, undefined);
});
