// Procurement module routes via Express with in-memory models.
process.env.JWT_SECRET = 'test-secret';
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const request = require('supertest');
const { patch } = require('./helpers/memModel');

const notes = patch(require('../src/models/master/Notification'), [])._store;
patch(require('../src/models/procurement/Supplier'), [
  { vid: 'VEN-001', name: 'Jindal', type: 'Supplier', status: 'Active' }, { vid: 'VEN-002', name: 'Old Vendor', type: 'Supplier', status: 'Blocked' }, { vid: 'FAB-001', name: 'Annai', type: 'Fabricator', status: 'Ongoing' },
]);
patch(require('../src/models/procurement/PurchaseOrder'), []);
patch(require('../src/models/procurement/Project'), [{ id: 'PRJ-001', name: 'Comfort', client: 'Acme', status: 'Active', quotedPrice: 900000, budget: 500000 }]);
patch(require('../src/models/procurement/ProjectPayment'), [{ id: 'PPM-001', project: 'Comfort', customerName: 'Comfort', totalOrderValue: 900000, collectionSoFar: 100000 }]);
patch(require('../src/models/procurement/Payment'), []);
patch(require('../src/models/procurement/DeliveryChallan'), []);
patch(require('../src/models/procurement/ProjectForm'), []);
patch(require('../src/models/design/Submittal'), []);
patch(require('../src/models/design/DesignRequest'), []);
patch(require('../src/models/execution/MaterialRequest'), [
  { ref: 'MR-1', material: 'Bolts', projectName: 'Comfort', projectId: 'PRJ-1001', engineerName: 'SURESH', status: 'Pending Approval', forwarded: true },
  { ref: 'MR-2', material: 'Paint', status: 'Pending Approval', forwarded: true },
  { ref: 'MR-3', material: 'Pipe', status: 'Pending Head Approval', forwarded: false },
]);
patch(require('../src/models/execution/Handover'), [
  { ref: 'HO-1', clientName: 'Ravi', projectName: 'PEB · 900 sqft', value: 800000, salespersonName: 'Praveen', location: 'Hosur', details: { type: 'PEB', gst: '33AAAAA0000A1Z5', paymentTerms: [{ term: 'Advance', percentage: 100, value: 800000 }] } },
  { ref: 'HO-2', clientName: 'Mani', projectName: 'PEB · 900 sqft', value: 1000, procStatus: 'pending' },
]);
const CounterMod = require('../src/models/sales/Counter');
const seqs = {}; CounterMod.Counter.findByIdAndUpdate = (k) => { seqs[k] = (seqs[k] || 0) + 1; return Promise.resolve({ seq: seqs[k] }); };

const User = require('../src/models/User');
const users = [];
async function addUser(d) { const u = new User(d); u._id = new mongoose.Types.ObjectId(); u.password = await bcrypt.hash(d.password, 10); u.isActive = true; users.push(u); return u; }
User.findOne = (q) => { const u = q.$or ? users.find((x) => q.$or.some((c) => c.email && x.email === String(c.email).toLowerCase())) : null; const p = Promise.resolve(u || null); p.select = () => Promise.resolve(u || null); return p; };
User.findById = (id) => Promise.resolve(users.find((u) => String(u._id) === String(id)) || null);
User.prototype.save = async function () { return this; };

const app = require('../src/app');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n); fail++; } };
const login = async (e) => (await request(app).post('/api/auth/login').send({ email: e, password: 'x' })).body.token;

(async () => {
  await addUser({ name: 'PM', email: 'pm@x.com', password: 'x', access: [{ module: 'procurement', role: 'Purchase Manager' }] });
  await addUser({ name: 'Admin', email: 'admin@x.com', password: 'x', access: [{ module: 'procurement', role: 'Accounts Manager' }] });
  await addUser({ name: 'Sales', email: 'sales@x.com', password: 'x', access: [{ module: 'sales', role: 'Sales Coordinator' }] });
  const pm = await login('pm@x.com'), admin = await login('admin@x.com'), sales = await login('sales@x.com');
  const call = (m, t, p, b) => { const r = request(app)[m](`/api/procurement/${p}`).set({ Authorization: `Bearer ${t}` }); return b ? r.send(b) : r; };
  const G = (t, p) => call('get', t, p), S = (t, p, b) => call('post', t, p, b || {}), U = (t, p, b) => call('patch', t, p, b), D = (t, p) => call('delete', t, p);

  ok('sales user cannot access procurement → 403', (await G(sales, 'vendors')).status === 403);
  ok('fabricators are listed apart', (await G(pm, 'vendors?type=Fabricator')).body.data.length === 1 && (await G(pm, 'vendors?type=Supplier')).body.data.length === 2);
  ok('an active vendor of the old records shows as Ongoing', (await G(pm, 'vendors')).body.data[0].status === 'Ongoing');
  ok('vendor needs a name, 10-digit mobile, 15-character GSTIN', (await S(pm, 'vendors', {})).status === 400 && (await S(pm, 'vendors', { name: 'x', mobile: '123' })).status === 400 && (await S(pm, 'vendors', { name: 'x', gst: '33' })).status === 400);
  const v3 = await S(pm, 'vendors', { name: 'New Vendor' });
  ok('vendor gets the next free VEN number', v3.status === 201 && v3.body.data.vid === 'VEN-003');
  ok('fabricator gets a FAB number', /^FAB-\d{3}$/.test((await S(pm, 'vendors', { name: 'New Fab', type: 'Fabricator' })).body.data.vid));
  ok('own vendor ID is kept, a used one is refused', (await S(pm, 'vendors', { vid: 'ven-900', name: 'Own' })).body.data.vid === 'VEN-900' && (await S(pm, 'vendors', { vid: 'VEN-001', name: 'Twice' })).status === 409);

  const item = { material: 'MS Beam', qty: 10, rate: 1000, unit: 'MT', gstPct: 18 };
  ok('order needs vendor, project, material, quantity and rate', (await Promise.all([{ projects: ['Comfort'], items: [item] }, { vid: 'VEN-001', items: [item] }, { vid: 'VEN-001', projects: ['Comfort'] }, { vid: 'VEN-001', projects: ['Comfort'], items: [{ ...item, qty: 0 }] }, { vid: 'VEN-001', projects: ['Comfort'], items: [{ ...item, rate: 0 }] }].map((b) => S(pm, 'orders', { poDate: '2026-12-20', ...b })))).every((r) => r.status === 400));
  ok('blocked vendor cannot get an order', (await S(pm, 'orders', { poDate: '2026-12-20', vid: 'VEN-002', projects: ['Comfort'], items: [item] })).status === 400);
  const o1 = (await S(pm, 'orders', { poDate: '2026-12-20', vid: 'VEN-001', projects: ['Comfort'], items: [item, { material: 'Paint', qty: 5, rate: 100, gstPct: 5 }], loading: 100, transport: 200, transportGst: false, chargesGstPct: 18 })).body.data;
  ok('order total: GST per item, charges, transport without GST', o1.po === 'PO-001' && o1.value === Math.round(10000 + 500 + 100 + 1800 + 25 + 18 + 200));
  ok('a Purchase Manager is not shown payments', !('paid' in o1) && !('payment' in o1) && 'paid' in (await G(admin, 'orders/PO-001')).body.data);
  ok('the same PO number is refused', (await S(pm, 'orders', { po: 'po-001', poDate: '2026-12-20', vid: 'VEN-001', projects: ['Comfort'], items: [item] })).status === 409);
  ok('received cannot be more than ordered', (await U(pm, 'orders/PO-001', { items: [{ ...o1.items[0], received: 11 }] })).status === 400);
  const o1b = (await U(pm, 'orders/PO-001', { items: [{ ...o1.items[0], received: 4 }, { ...item, material: 'Bolts' }] })).body.data;
  ok('editing keeps, adds and removes lines', o1b.items.length === 2 && o1b.items[0].id === o1.items[0].id && o1b.items[1].material === 'Bolts' && o1b.delivery === 'Partial');
  ok('vendor with orders cannot be deleted', (await D(pm, 'vendors/VEN-001')).status === 409);
  ok('vendor without orders can', (await D(pm, 'vendors/VEN-900')).status === 200);
  const fab = (await S(pm, 'orders', { poType: 'fabricator', poDate: '2026-12-20', vid: 'FAB-001', projects: ['Comfort'], items: [{ material: 'Erection', qty: 100, rate: 10, unit: 'Kg', gstPct: 18 }] })).body.data;
  ok('fabricator work order carries no GST', fab.value === 1000 && fab.poType === 'fabricator');

  ok('Purchase Manager cannot see or record payments → 403', (await G(pm, 'vendor-payments')).status === 403 && (await S(pm, 'vendor-payments', { po: 'PO-001', amount: 1, date: '2026-12-21' })).status === 403 && (await G(pm, 'client-payments')).status === 403);
  ok('payment needs an amount and a date', (await S(admin, 'vendor-payments', { po: 'PO-001', date: '2026-12-21' })).status === 400 && (await S(admin, 'vendor-payments', { po: 'PO-001', amount: 10 })).status === 400);
  const pay = await S(admin, 'vendor-payments', { po: 'PO-001', amount: 5000, date: '2026-12-21', method: 'UPI', refNo: 'A1' });
  ok('payment is tied to the only project', pay.status === 201 && pay.body.data.project === 'Comfort');
  ok('the same payment twice → 409', (await S(admin, 'vendor-payments', { po: 'PO-001', amount: 5000, date: '2026-12-21', refNo: 'A1' })).status === 409);
  ok('order shows the paid amount', (await G(admin, 'orders/PO-001')).body.data.paid === 5000);
  ok('changing the payment changes the order', (await U(admin, `vendor-payments/${pay.body.data.id}`, { amount: 6000 })).status === 200 && (await G(admin, 'orders/PO-001')).body.data.paid === 6000);
  ok('editing the order keeps what was paid', (await U(pm, 'orders/PO-001', { items: [{ ...item, material: 'Plate' }] })).status === 200 && (await G(admin, 'orders/PO-001')).body.data.paid === 6000);
  ok('order with payments cannot be deleted', (await D(pm, 'orders/PO-001')).status === 409);
  ok('after deleting the payment it can', (await D(admin, `vendor-payments/${pay.body.data.id}`)).status === 200 && (await D(pm, 'orders/PO-001')).status === 200 && (await G(pm, 'orders/PO-001')).status === 404);

  ok('Purchase Manager cannot create a project → 403', (await S(pm, 'projects', { name: 'X' })).status === 403);
  ok('Purchase Manager does not see client prices', !('quotedPrice' in (await G(pm, 'projects')).body.data[0]) && !('quotedPrice' in (await U(pm, 'projects/PRJ-001', { budget: 600000 })).body.data) && (await U(pm, 'projects/PRJ-001', { quotedPrice: 1 })).status === 403);
  ok('project name must be new', (await S(admin, 'projects', { name: ' comfort ' })).status === 409);
  ok('payment terms must add up to 100%', (await S(admin, 'projects', { name: 'Y', paymentTerms: [{ term: 'a', percentage: 40 }] })).status === 400);
  const p2 = (await S(admin, 'projects', { name: 'Tower', client: 'Zed', budget: 1000, quotedPrice: 5000 })).body.data;
  ok('a new project opens its client order', p2.id === 'PRJ-002' && (await G(admin, 'client-payments')).body.data.some((r) => r.project === 'Tower' && r.totalOrderValue === 5000));
  const split = (await S(pm, 'orders', { poDate: '2026-12-22', vid: 'VEN-003', projects: ['Comfort', 'Tower'], items: [{ ...item, project: 'Comfort' }, { ...item, rate: 3000, project: 'Tower' }] })).body.data;
  ok('payment for a shared order must name the project', (await S(admin, 'vendor-payments', { po: split.po, amount: 100, date: '2026-12-23' })).status === 400 && (await S(admin, 'vendor-payments', { po: split.po, amount: 100, date: '2026-12-23', project: 'Tower' })).status === 201);
  const rows = (await G(admin, 'vendor-payments')).body.data.filter((r) => r.po === split.po);
  ok('shared order is tracked per project', rows.length === 2 && rows[0].value === 11800 && rows[1].value === 35400 && rows[1].paid === 100 && rows[0].paid === 0);
  await U(admin, 'projects/PRJ-002', { name: 'Tower B' });
  ok('a new project name follows into orders and payments', (await G(pm, `orders/${split.po}`)).body.data.projects.includes('Tower B') && (await G(admin, 'projects/PRJ-002')).body.data.vendorPayments.length === 1 && (await G(admin, 'projects/PRJ-002')).body.data.client.project === 'Tower B');
  ok('changes are kept in the history', (await G(admin, 'projects/PRJ-002')).body.data.project.history.length === 2);
  ok('project with orders cannot be deleted', (await D(admin, 'projects/PRJ-002')).status === 409 && (await D(pm, 'projects/PRJ-002')).status === 409);

  const rec = await S(admin, 'client-payments/PPM-001/receipts', { amount: 50000, date: '2026-12-24', method: 'Cheque', refNo: 'CHQ 77' });
  ok('receipt adds to what was collected before', rec.status === 201 && rec.body.data.received === 150000 && rec.body.data.status === 'Partial');
  ok('the same receipt twice → 409', (await S(admin, 'client-payments/PPM-001/receipts', { amount: 50000, date: '2026-12-24', refNo: 'chq 77' })).status === 409);
  ok('full amount completes the order', (await S(admin, 'client-payments/PPM-001/receipts', { amount: 750000, date: '2026-12-25' })).body.data.condition === 'Completed');
  ok('deleting a receipt reopens it', (await D(admin, 'client-payments/PPM-001/receipts/2')).body.data.condition === 'Ongoing');
  ok('one client order per project', (await S(admin, 'client-payments', { project: 'Comfort', totalOrderValue: 5 })).status === 409);

  ok('only forwarded material requests are listed', (await G(pm, 'material-requests')).body.data.length === 2 && (await S(pm, 'material-requests/MR-3/decision', { decision: 'Approved' })).status === 404);
  ok('no order before approval', (await S(pm, 'orders', { poDate: '2026-12-20', vid: 'VEN-001', projects: ['Comfort'], items: [item], mrRef: 'MR-1' })).status === 400);
  ok('approve request', (await S(pm, 'material-requests/MR-1/decision', { decision: 'Approved' })).body.data.status === 'Approved' && (await S(pm, 'material-requests/MR-1/decision', { decision: 'Approved' })).status === 400);
  ok('reject needs a reason', (await S(pm, 'material-requests/MR-2/decision', { decision: 'Rejected' })).status === 400 && (await S(pm, 'material-requests/MR-2/decision', { decision: 'Rejected', rejectReason: 'Not available' })).body.data.rejectReason === 'Not available');
  ok('status cannot be set to PO Created by hand', (await S(pm, 'material-requests/MR-1/decision', { decision: 'PO Created' })).status === 400 && (await S(pm, 'material-requests/MR-1/stage', { stage: 'Dispatched' })).status === 400);
  const mo = (await S(pm, 'orders', { quick: true, poDate: '2026-12-20', vid: 'VEN-001', projects: ['Comfort'], items: [{ material: 'Bolts M20', qty: 0, rate: 0 }], mrRef: 'MR-1' })).body.data;
  const mr = (await G(pm, 'material-requests/MR-1')).body.data;
  ok('order from a request links both ways', mr.status === 'PO Created' && mr.poRef === mo.po && mo.mrRef === 'MR-1');
  ok('delivery stage is recorded', (await S(pm, 'material-requests/MR-1/stage', { stage: 'Dispatched' })).body.data.deliveryStage === 'Dispatched' && (await S(pm, 'material-requests/MR-1/stage', { stage: 'Lost' })).status === 400);
  ok('Execution hears each step', notes.filter((n) => n.module === 'execution' && n.userName === 'SURESH').length === 3);

  ok('challan needs a date, a line and a known PO', (await S(pm, 'challans', { items: [{ material: 'x', qty: 1 }] })).status === 400 && (await S(pm, 'challans', { date: '2026-12-20', items: [] })).status === 400 && (await S(pm, 'challans', { date: '2026-12-20', po: 'PO-999', items: [{ material: 'x' }] })).status === 400);
  const dc = await S(pm, 'challans', { date: '2026-12-20', po: mo.po, items: [{ material: 'Bolts', qty: 5 }], status: 'Partial' });
  ok('challan saved, edited, deleted', dc.body.data.id === 'DC-001' && (await U(pm, 'challans/DC-001', { status: 'Received' })).body.data.items.length === 1 && (await D(pm, 'challans/DC-001')).status === 200);

  ok('Purchase Manager cannot accept a handover → 403', (await S(pm, 'handovers/HO-1/accept')).status === 403);
  const acc = await S(admin, 'handovers/HO-1/accept');
  const made = (await G(admin, `projects/${acc.body.projectId}`)).body.data;
  ok('accepting creates the project and its client order', made.project.client === 'Ravi' && made.project.gstNumber === '33AAAAA0000A1Z5' && made.client.totalOrderValue === 800000);
  ok('accepting twice → 400', (await S(admin, 'handovers/HO-1/accept')).status === 400);
  ok('reject needs a reason', (await S(admin, 'handovers/HO-2/reject')).status === 400);
  const acc2 = await S(admin, 'handovers/HO-2/accept');
  ok('a second job of the same kind gets its own project', acc2.body.projectId !== acc.body.projectId && (await G(admin, `projects/${acc2.body.projectId}`)).body.data.project.name === 'PEB · 900 sqft (HO-2)');
  ok('Sales hears the decision', notes.some((n) => n.module === 'sales' && n.userName === 'Praveen'));

  const f = await S(admin, 'projects/PRJ-001/forms', { kind: 'proposal', data: { clientName: 'Acme', structure: 'PEB', bank: { name: 'Bank A' } } });
  ok('proposal saved; Purchase Manager cannot use proposals', f.body.data.id === 'FRM-PR-001' && (await S(pm, 'projects/PRJ-001/forms', { kind: 'proposal', data: { clientName: 'x' } })).status === 403 && (await D(pm, 'forms/FRM-PR-001')).status === 403);
  ok('design record needs a title', (await S(pm, 'projects/PRJ-001/forms', { kind: 'design', data: {} })).status === 400 && (await S(pm, 'projects/PRJ-001/forms', { kind: 'design', data: { title: '3D' } })).status === 201);
  ok('design request reaches the Design team', (await S(pm, 'design-requests', { projectId: 'PRJ-001', designType: '2D + 3D' })).body.data.source === 'procurement');

  const d1 = (await G(pm, 'dashboard')).body, d2 = (await G(admin, 'dashboard')).body;
  ok('dashboard counts orders, vendors and projects', d1.purchaseOrders.count === 3 && d1.fabricators.total === 2 && d1.projects.total === 4);
  ok('payments on the dashboard only for the Accounts Manager', !d1.clientPayments && !d1.vendorPayments && d2.vendorPayments.records === 1 && d2.clientPayments.received === 150000);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
