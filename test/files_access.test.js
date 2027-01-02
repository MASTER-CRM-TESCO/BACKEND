// Who may open a stored file, and the staff list of Procurement without the Sales Head CRM.
process.env.JWT_SECRET = 'test-secret';
const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');

const files = [], records = {}; // records: collection → the file ids in it, by path
const hex = () => new mongoose.Types.ObjectId();
const stored = (module, by, more = {}) => { const f = { _id: hex(), filename: 'a.pdf', length: 1, metadata: { module, type: 'application/pdf', uploadedBy: by, ...more } }; files.push(f); return f; };
mongoose.mongo.GridFSBucket.prototype.find = ({ _id }) => ({ toArray: async () => files.filter((f) => String(f._id) === String(_id)) });
mongoose.connection.db = { collection: (name) => ({ findOne: async ({ $or }) => ($or.some((q) => Object.entries(q).some(([path, id]) => (records[name]?.[path] || []).includes(id))) ? { _id: 1 } : null) }) };

const router = require('../src/routes/files.routes');
const info = router.stack.find((l) => l.route && l.route.path === '/:id/info').route.stack[0].handle;
const user = (...modules) => ({ _id: hex(), isSuperAdmin: modules.includes('md'), canAccess: (m) => modules.includes('md') || modules.includes(m) || m === 'erm' });
const open = (who, f) => new Promise((resolve) => { info({ user: who, params: { id: String(f._id) } }, { json: () => resolve(200), status: (code) => ({ json: () => resolve(code) }) }, (e) => resolve(e.status)); });

test('a file of a module opens in that module, for its uploader and for an MD', async () => {
  const by = user('sales'), f = stored('sales', by._id);
  for (const who of [by, user('sales'), user('md')]) assert.equal(await open(who, f), 200);
  for (const m of ['design', 'execution', 'procurement', 'hrms', 'erm']) assert.equal(await open(user(m), f), 403, m);
});
test('a file that was passed on opens for the other departments, but not for HRMS or ERM', async () => {
  const order = stored('sales', hex()), lead = stored('sales', hex()), shared = stored('design', hex(), { share: 'x' });
  records.sales_orders = { 'attachments.id': [String(order._id)] }; records.sales_leads = { 'attachments.id': [String(lead._id)] };
  for (const m of ['design', 'execution', 'procurement']) { assert.equal(await open(user(m), order), 200, m); assert.equal(await open(user(m), lead), 403, m); assert.equal(await open(user(m), shared), 200, m); }
  for (const m of ['hrms', 'erm']) for (const f of [order, shared]) assert.equal(await open(user(m), f), 403, m);
});
test('a file of another module opens when a record of one’s own module holds it', async () => {
  const f = stored('execution', hex()); records.procurement_orders = { 'attachments.id': [String(f._id)] };
  assert.equal(await open(user('procurement'), f), 200); assert.equal(await open(user('sales'), f), 403);
});
test('an old HRMS or ERM file opens for its owner only', async () => {
  const me = user('hrms'), f = stored('hrms', me._id);
  assert.equal(await open(me, f), 200); assert.equal(await open(user('hrms'), f), 403);
});

test('Procurement accounts come from Master CRM while the Sales Head CRM is not connected', async () => {
  delete process.env.SALES_HEAD_API_URL;
  const User = require('../src/models/User'), PortalPerson = require('../src/models/master/PortalPerson');
  const g = (role) => [{ module: 'procurement', role }], id = hex();
  User.find = async () => [
    User.hydrate({ _id: hex(), name: 'Pat', email: 'pat@x.com', access: g('Purchase Manager'), isActive: true, portal: [{ door: 'procurement', id: 'p1' }] }),
    User.hydrate({ _id: id, name: 'New', email: 'new@x.com', access: g('Purchase Manager'), isActive: true, portal: [] }),
  ];
  const person = (name, pid, role) => ({ name, email: `${name.toLowerCase()}@x.com`, links: { procurement: { id: pid, role } } });
  PortalPerson.find = () => ({ lean: async () => [person('Pat', 'p1', 'Purchase Manager'), person('New', 'p2', 'Purchase Manager'), person('Amy', 'p3', 'Accounts Manager'), person('Raj', 'p4', 'Purchase Manager')] });
  const rows = await require('../src/portals/procurement').staff.list({});
  assert.deepEqual(rows.map((r) => [r.name, r._id, r.role]), [['Pat', 'p1', 'Purchase Manager'], ['New', String(id), 'Purchase Manager'], ['Amy', 'p3', 'Accounts Manager'], ['Raj', 'p4', 'Purchase Manager']]);
});
