const express = require('express');
const router = express.Router();
const Supplier = require('../../models/procurement/Supplier');
const Order = require('../../models/procurement/PurchaseOrder');
const Project = require('../../models/procurement/Project');
const ClientOrder = require('../../models/procurement/ProjectPayment');
const Payment = require('../../models/procurement/Payment');
const Challan = require('../../models/procurement/DeliveryChallan');
const Form = require('../../models/procurement/ProjectForm');
const Material = require('../../models/execution/MaterialRequest');
const Handover = require('../../models/execution/Handover');
const DesignRequest = require('../../models/design/DesignRequest');
const Submittal = require('../../models/design/Submittal');
const { crud, handle, byId, freeId, pickFields, settle, same: equal, HttpError } = require('../../lib/crud');
const { check } = require('../../lib/validate');
const { notify } = require('../../lib/notify');
const { num, inr } = require('../../lib/money');
const { ymd } = require('../../lib/dates');
const { raise } = require('../../lib/designRequests');
const X = require('../../lib/execution');
const P = require('../../lib/procurement');
const { text, poKey, same, isAdmin } = P;

const send = (res, data, status = 200) => res.status(status).json({ success: true, data });
const plain = (d) => (d.toObject ? d.toObject() : { ...d });
const adminOnly = (req, what) => { if (!isAdmin(req.user)) throw new HttpError(403, `Only an Accounts Manager can ${what}.`); };
const need = async (Model, id, key, label) => {
  const doc = await Model.findOne(byId(id, key));
  if (!doc) throw new HttpError(404, `${label} not found.`);
  return doc;
};
const save = (Model, doc, set) => Model.findOneAndUpdate({ _id: doc._id }, set, { new: true, runValidators: true });
const list = (Model) => Model.find({}).sort({ createdAt: -1 }).limit(5000);
const refs = (v, max = 30) => (Array.isArray(v) ? v : []).filter((f) => f && f.id).slice(0, max);
const names = (v) => [...new Set((Array.isArray(v) ? v : []).map(text).filter(Boolean))];

router.get('/context', (req, res) => res.json({ success: true, module: 'procurement', roles: req.user.rolesIn('procurement'), isSuperAdmin: req.user.isSuperAdmin }));
router.get('/health', (req, res) => res.json({ success: true, module: 'procurement', status: 'ok' }));

// ---- Purchase orders ----
const allOrders = async () => { const [lines, vendors] = await Promise.all([Order.find({}), Supplier.find({})]); return P.groupOrders(lines, vendors); };
const oneOrder = async (po) => {
  const lines = await Order.find({ po: poKey(po) });
  if (!lines.length) throw new HttpError(404, `Purchase order ${poKey(po)} was not found.`);
  return P.groupOrders(lines, await Supplier.find({ vid: lines[0].vid || '-' }))[0];
};
const orderView = (req, g) => (isAdmin(req.user) ? g : P.withoutPayments(g));
const nextPo = (groups) => `PO-${String(Math.max(0, ...groups.map((g) => parseInt((/(\d+)\D*$/.exec(g.po) || [])[1], 10) || 0)) + 1).padStart(3, '0')}`;
const HEADER = ['poDate', 'vid', 'vendorName', 'loading', 'transport', 'transportGst', 'chargesGstPct', 'taxType', 'paymentMethod', 'terms', 'notes', 'deliveryDate', 'deliveryAddress', 'client', 'fabAddress', 'fabMobile', 'siteEngineer', 'siteMobile', 'siteAddress'];
const LINE = ['material', 'description', 'spec', 'hsn', 'make', 'expDate', 'dueDate'];
// In the order of the form, because the lines of an order are also listed by id.
const lineId = (i = 0) => `L${Date.now().toString(36)}${String(i).padStart(3, '0')}${Math.random().toString(36).slice(2, 7)}`;

// Checks an order form and returns its lines. `old` is the saved order when editing.
async function orderLines(b, old, admin) {
  const fab = (old ? old.poType : b.poType) === 'fabricator', quick = !!b.quick && !old;
  const h = Object.fromEntries(HEADER.map((k) => [k, b[k] !== undefined ? b[k] : old ? old[k] : undefined]).filter(([, v]) => v !== undefined));
  const projects = b.projects !== undefined ? names(b.projects) : old ? old.projects : [];
  if (!h.poDate) throw new HttpError(400, 'Choose the PO date.');
  if (!text(h.vid) && !text(h.vendorName)) throw new HttpError(400, fab ? 'Select a fabricator or enter the fabricator name.' : 'Select a vendor or enter the vendor name.');
  if (text(h.vid)) {
    const v = await Supplier.findOne({ vid: h.vid });
    if (!v) throw new HttpError(400, 'Select a vendor from the list.');
    if (v.status === 'Blocked' && (!old || old.vid !== h.vid)) throw new HttpError(400, `${v.name} is blocked. Change the status before raising an order.`);
    h.vendorName = v.name;
  }
  if (!projects.length) throw new HttpError(400, fab ? 'Enter the project / site.' : 'Select at least one project.');
  const err = check(h, { poDate: ['date'], deliveryDate: ['date'], loading: ['amount'], transport: ['amount'], chargesGstPct: ['amount'], taxType: [['cgst_sgst', 'igst']], paymentMethod: [P.METHODS] }, { labels: { poDate: 'PO date', chargesGstPct: 'Charges GST %' } });
  if (err) throw new HttpError(400, err);
  if (fab) Object.assign(h, { loading: 0, transport: 0, chargesGstPct: 0 });

  const items = b.items !== undefined ? (Array.isArray(b.items) ? b.items : []) : old ? old.items : [];
  if (!items.length) throw new HttpError(400, 'Add at least one material item.');
  const word = fab ? 'Work row' : 'Item';
  return items.map((it, i) => {
    const n = `${word} ${i + 1}`, prev = old && old.items.find((x) => x.id === it.id), qty = num(it.qty), rate = num(it.rate), received = num(it.received);
    if (!text(it.material)) throw new HttpError(400, `${n}: enter the ${fab ? 'description of work' : 'material'}.`);
    if (!quick && qty <= 0) throw new HttpError(400, `${n}: ordered quantity must be more than 0.`);
    if (!quick && rate <= 0) throw new HttpError(400, `${n}: rate must be more than 0.`);
    if (qty < 0 || rate < 0 || received < 0 || num(it.gstPct) < 0) throw new HttpError(400, `${n}: amounts cannot be negative.`);
    if (received > qty) throw new HttpError(400, `${n}: received can't be more than ordered.`);
    const bad = check(it, { expDate: ['date'], dueDate: ['date'] }, { labels: { expDate: 'Expected delivery', dueDate: 'Payment due' } });
    if (bad) throw new HttpError(400, `${n}: ${bad}`);
    const project = projects.find((p) => same(p, it.project)) || (projects.length === 1 || quick ? projects[0] : '');
    if (!project) throw new HttpError(400, `${n}: choose the project for this material.`);
    const dates = admin || !prev ? {} : { dueDate: prev.dueDate }; // a Purchase Manager is not shown payment dates
    const paid = admin && it.paid !== undefined ? num(it.paid) : prev ? num(prev.paid) : 0;
    if (paid < 0) throw new HttpError(400, `${n}: amounts cannot be negative.`);
    return { ...h, paid, projects, project, sort: i, ...Object.fromEntries(LINE.map((k) => [k, text(it[k])])), ...dates, id: prev ? prev.id : lineId(i), unit: text(it.unit) || 'Nos', qty, rate, received, gstPct: fab ? 0 : num(it.gstPct), weight: num(it.weight) };
  });
}

// The amount paid is the sum of the vendor payments, kept on the order's first line. Until
// there is a payment, it is the amount typed on the order itself.
async function syncPaid(po) {
  if (Order.remote) return; // the original portal does this with every payment
  const lines = (await Order.find({ po })).sort((a, b) => num(a.sort) - num(b.sort)), paid = (await Payment.find({ po })).reduce((s, p) => s + num(p.amount), 0);
  for (const [i, l] of lines.entries()) { const v = i ? 0 : paid; if (num(l.paid) !== v) await save(Order, l, { paid: v }); }
}

router.get('/orders', handle(async (req, res) => { const g = await allOrders(); res.json({ success: true, data: g.map((x) => orderView(req, x)), next: nextPo(g) }); }));
router.get('/orders/:po', handle(async (req, res) => send(res, orderView(req, await oneOrder(req.params.po)))));

router.post('/orders', handle(async (req, res) => {
  const b = req.body || {}, po = poKey(b.po) || nextPo(await allOrders());
  if (!/^[A-Z0-9][A-Z0-9 _./-]*$/.test(po)) throw new HttpError(400, 'The PO number can use letters, numbers, dashes and slashes only.');
  if (await Order.findOne({ po })) throw new HttpError(409, `${po} already exists. Open that order to change it.`);
  const mr = b.mrRef ? await need(Material, String(b.mrRef), 'ref', 'Material request') : null;
  if (mr && (mr.status !== 'Approved' || mr.poRef)) throw new HttpError(400, mr.poRef ? `${mr.ref} already has purchase order ${mr.poRef}.` : 'Approve the material request before creating its purchase order.');
  const lines = await orderLines(b, null, isAdmin(req.user));
  const extra = { po, poType: b.poType === 'fabricator' ? 'fabricator' : '', mrRef: mr ? mr.ref : '', createdBy: req.user.name };
  const files = { invoice: b.invoice && b.invoice.id ? b.invoice : null, attachments: refs(b.attachments) };
  let warning;
  if (Order.remote) {
    await Order.checkFiles(files);
    await Order.saveLines(po, { create: lines.map((l) => ({ ...l, ...extra })) });
    try { await Order.saveFiles(po, files); } catch (e) { warning = `${po} was created, but its files were not stored: ${e.message}`; }
  } else for (const l of lines) await Order.create({ ...l, ...extra, ...files });
  if (mr) {
    try {
      await save(Material, mr, { status: 'PO Created', poRef: po, statusLog: logged(mr, 'PO Created', req, `Purchase order ${po} created`) });
      tellRequester(mr, 'Purchase order created', `${mr.material}: ${po} has been raised.`);
    } catch (e) { if (!Order.remote) throw e; warning = `${po} was created, but ${mr.ref} could not be marked: ${e.message}`; }
  }
  res.status(201).json({ success: true, data: orderView(req, await oneOrder(po)), ...(warning ? { warning } : {}) });
}));

// What the person changed on the order form, against the order as it is now. Lines are compared one
// by one, so a delivery booked in the original portal meanwhile is not undone by this form.
function settleOrder(body, old) {
  const was = body._was;
  if (!was || typeof was !== 'object') return body;
  const { items, attachments, ...head } = body, out = settle(head, was, old, { vid: 'Vendor' });
  delete out._was;
  if (Array.isArray(attachments)) out.attachments = attachments; // compared file by file
  if (!Array.isArray(items) || !Array.isArray(was.items)) return items === undefined ? out : { ...out, items };
  const by = (list) => new Map(list.filter((i) => i.id).map((i) => [i.id, i])), then = by(was.items), now = by(old.items), mine = by(items), taken = [];
  const next = items.filter((i) => !i.id || now.has(i.id) || !then.has(i.id)).map((i) => {
    const a = then.get(i.id), c = now.get(i.id);
    if (!a || !c) return i;
    const line = { ...c };
    for (const k of Object.keys(i)) {
      if (equal(i[k], a[k])) continue;
      if (!equal(c[k], a[k]) && !equal(c[k], i[k])) taken.push(`${c.material || 'Item'}: ${k === 'received' ? 'received quantity' : k}`);
      line[k] = i[k];
    }
    return line;
  });
  // A line that was changed here but deleted there, or the other way round.
  for (const [id, a] of then) if (!now.has(id) && mine.has(id) && !equal(mine.get(id), a)) taken.push(a.material || 'Item');
  if (taken.length) throw Object.assign(new HttpError(409, `${taken.join(', ')} changed meanwhile. Close the form, look at the new values and try again.`), { code: 'CHANGED' });
  for (const [id, c] of now) if (!then.has(id) && !mine.has(id)) next.push(c); // added there meanwhile
  return { ...out, items: next };
}

router.patch('/orders/:po', handle(async (req, res) => {
  const old = await oneOrder(req.params.po), b = settleOrder(req.body || {}, old), had = (req.body || {})._was || {}, files = {};
  if ('invoice' in b) files.invoice = b.invoice && b.invoice.id ? b.invoice : null;
  if ('attachments' in b) files.attachments = refs(b.attachments);
  const saved = await Order.find({ po: old.po });
  if (Order.remote) {
    const before = { attachments: had.attachments || old.attachments, invoice: old.invoice };
    await Order.checkFiles(files, before);
    if (Object.keys(b).some((k) => !['invoice', 'attachments'].includes(k))) {
      const lines = await orderLines(b, old, isAdmin(req.user)), create = [], change = [];
      for (const l of lines) {
        const doc = saved.find((s) => s.id === l.id);
        if (!doc) { create.push({ ...l, poType: old.poType, mrRef: old.mrRef || '', createdBy: old.createdBy || req.user.name }); continue; }
        const diff = Object.fromEntries(Object.entries(l).filter(([k, v]) => k !== 'sort' && !equal(doc[k], v)));
        if (Object.keys(diff).length) change.push({ ...diff, id: l.id });
      }
      // The amount paid belongs to the payment entries once there are any.
      if (await Payment.countDocuments({ po: old.po })) for (const l of [...create, ...change]) delete l.paid;
      await Order.saveLines(saved[0].portalPo, { create, change: change.filter((l) => Object.keys(l).length > 1), remove: saved.filter((s) => !lines.some((l) => l.id === s.id)).map((s) => s.id) });
    }
    await Order.saveFiles(old.po, files, before);
    return send(res, orderView(req, await oneOrder(old.po)));
  }
  if (Object.keys(b).some((k) => !['invoice', 'attachments'].includes(k))) {
    const lines = await orderLines(b, old, isAdmin(req.user)), first = plain(saved[0]);
    const keep = { po: old.po, poType: old.poType, invoice: first.invoice || null, attachments: first.attachments || [], mrRef: first.mrRef || '', createdBy: first.createdBy, ...files };
    for (const l of lines) { const doc = saved.find((s) => s.id === l.id); if (doc) await save(Order, doc, { ...l, ...keep }); else await Order.create({ ...l, ...keep }); }
    for (const s of saved) if (!lines.some((l) => l.id === s.id)) await Order.findOneAndDelete({ _id: s._id });
    if (await Payment.countDocuments({ po: old.po })) await syncPaid(old.po);
  } else for (const s of saved) await save(Order, s, files);
  send(res, orderView(req, await oneOrder(old.po)));
}));

// The paid amount typed on an order that has no payment entries yet.
router.post('/orders/:po/paid', handle(async (req, res) => {
  adminOnly(req, 'change what was paid');
  const g = await oneOrder(req.params.po), paid = Number((req.body || {}).paid);
  if (!Number.isFinite(paid) || paid < 0) throw new HttpError(400, 'Paid amount cannot be negative.');
  if (await Payment.countDocuments({ po: g.po })) throw new HttpError(409, 'This PO has payment entries. Edit those instead.');
  const lines = (await Order.find({ po: g.po })).sort((a, b) => num(a.sort) - num(b.sort));
  for (const [i, l] of lines.entries()) await save(Order, l, { paid: i ? 0 : paid });
  send(res, await oneOrder(g.po));
}));

router.delete('/orders/:po', handle(async (req, res) => {
  const g = await oneOrder(req.params.po);
  if (await Payment.countDocuments({ po: g.po }) || g.paid > 0) throw new HttpError(409, 'This PO has recorded payments and cannot be deleted. Delete its payments first.');
  if (Order.remote) await Order.removeOrder(g.po); else await Order.deleteMany({ po: g.po });
  res.json({ success: true });
}));

// Orders whose project name matches no project can be moved onto one.
router.post('/orders-relink', handle(async (req, res) => {
  adminOnly(req, 'move purchase orders between projects');
  const from = text((req.body || {}).from), to = text((req.body || {}).to);
  if (!from || !to) throw new HttpError(400, 'Pick the project to move these purchase orders into.');
  if (!(await Project.findOne({ name: to }))) throw new HttpError(400, 'Pick a project from the list.');
  send(res, { moved: await renameProject(from, to) });
}));

// A line whose project is not one of its order's projects goes back to the order's first project.
router.post('/orders-reconcile', handle(async (req, res) => {
  adminOnly(req, 'correct project mappings');
  const lines = await Order.find({}), wrong = lines.filter((l) => (l.projects || []).length && !l.projects.some((p) => same(p, l.project)));
  for (const l of wrong) await save(Order, l, { project: l.projects[0] });
  send(res, { scanned: lines.length, fixed: wrong.length, orders: [...new Set(wrong.map((l) => l.po))] });
}));

// ---- Vendors and fabricators ----
router.get('/vendors', handle(async (req, res) => {
  const [rows, orders] = await Promise.all([list(Supplier), allOrders()]), admin = isAdmin(req.user), type = req.query.type;
  send(res, rows.filter((v) => !type || P.isFab(v) === (type === 'Fabricator')).map((d) => {
    const v = plain(d), mine = orders.filter((g) => g.vid === v.vid), sum = (k) => mine.reduce((s, g) => s + g[k], 0);
    return { ...v, status: P.isOngoing(v.status) ? 'Ongoing' : v.status, orders: mine.length, value: sum('value'), ...(admin ? { paid: sum('paid'), out: sum('out'), unpaidOrders: mine.filter((g) => g.payment !== 'Paid').length } : {}) };
  }));
}));
const tenDigits = (b) => { if (text(b.mobile) && !/^\d{10}$/.test(text(b.mobile))) throw new HttpError(400, 'Mobile number should be 10 digits.'); };
const vendorInput = (b) => {
  tenDigits(b);
  if (b.gst !== undefined) { b.gst = text(b.gst).toUpperCase(); if (b.gst && b.gst.length !== 15) throw new HttpError(400, 'GSTIN should be 15 characters.'); }
};
crud(router, 'vendors', Supplier, {
  idField: 'vid', idPrefix: (b) => (P.isFab(b || {}) ? 'FAB' : 'VEN'), pad: 3, ownId: /^[A-Z0-9_.~:@+-]+$/, counterKey: 'procurement_vendors',
  rules: { name: ['required'], email: ['email'], creditLimit: ['amount'], status: [P.VENDOR_STATUS], type: [['Supplier', 'Fabricator']] }, labels: { vid: 'The ID', name: 'Name' },
  before: {
    create: vendorInput,
    update: (b, prev) => { delete b.type; vendorInput(b, prev); },
    async remove(v) { const n = await Order.countDocuments({ vid: v.vid }); if (n) throw new HttpError(409, `${v.name} has ${n} purchase order line(s) and cannot be deleted. Set the status to Inactive instead.`); },
  },
});

// ---- Projects ----
const TRACKED = { name: 'Name', code: 'Code', status: 'Status', client: 'Client', budget: 'Budget', creationDate: 'Creation Date', projectLocation: 'Project Location', contactDetails: 'Contact Details', mobileNumber: 'Mobile', altMobile: 'Alternate Mobile', emailWhatsapp: 'Email / WhatsApp', gstNumber: 'GST Number', billingName: 'Billing Name', siteAddress: 'Site Address', billingAddress: 'Billing Address', salespersonName: 'Salesperson', dateOfOrder: 'Date of Order', proposalRefNo: 'Proposal Ref', leadRef: 'Lead Ref', typeOfProject: 'Type of Project', projectSize: 'Project Size', materialDescription: 'Material Description', startDate: 'Start Date', tentativeCompletionDate: 'Completion Date', quotedPrice: 'Quoted Price', notes: 'Notes' };
// Client prices are for the Accounts Manager only.
const projectView = (req, d) => {
  const p = plain(d);
  p.status = P.isOngoing(p.status) ? 'Ongoing' : p.status;
  if (isAdmin(req.user)) return p;
  const { quotedPrice, paymentTerms, ...rest } = p;
  return { ...rest, history: (p.history || []).map((h) => ({ ...h, changes: (h.changes || []).filter((c) => c.field !== TRACKED.quotedPrice) })).filter((h) => h.action !== 'updated' || h.changes.length) };
};
async function freeName(name, except) {
  if (!text(name)) throw new HttpError(400, 'Project name is required.');
  if ((await Project.find({})).some((p) => same(p.name, name) && p.id !== except)) throw new HttpError(409, `A project named "${text(name)}" already exists.`);
}
// Records point at a project by its name, so a new name has to follow into them.
async function renameProject(from, to) {
  const lines = await Order.find({ $or: [{ project: from }, { projects: from }] });
  if (Order.remote && lines.length) await Order.relink(from, to);
  else for (const l of lines) await save(Order, l, { project: l.project === from ? to : l.project, projects: (l.projects || []).map((p) => (p === from ? to : p)) });
  for (const [Model, field] of [[Payment, 'project'], [ClientOrder, 'project'], [ClientOrder, 'customerName'], [Challan, 'project']]) await Model.updateMany({ [field]: from }, { [field]: to });
  return new Set(lines.map((l) => l.po)).size;
}
// Every project has one client order in Payment Progress.
async function clientOrderFor(p, by) {
  if ((await ClientOrder.find({})).some((r) => same(r.project, p.name) || same(r.customerName, p.name))) return;
  await ClientOrder.create({ id: await freeId(ClientOrder, 'procurement_client-payments', { idPrefix: 'PPM', pad: 3 }), project: p.name, customerName: p.name, clientName: p.client || '', totalOrderValue: num(p.quotedPrice || p.budget), condition: 'Payment Pending', payments: [], createdBy: by });
}
const projectInput = (b) => {
  if (b.gstNumber) b.gstNumber = text(b.gstNumber).toUpperCase();
  if (b.paymentTerms) {
    b.paymentTerms = b.paymentTerms.filter((t) => text(t.term) || num(t.percentage)).map((t) => ({ term: text(t.term), percentage: num(t.percentage), value: num(t.value) }));
    const total = b.paymentTerms.reduce((s, t) => s + t.percentage, 0);
    if (total && Math.abs(total - 100) > 0.01) throw new HttpError(400, 'Total payment percentage must be exactly 100%.');
  }
  if (b.budgetHeads) b.budgetHeads = b.budgetHeads.map((h) => ({ head: text(h.head), performa: num(h.performa), approved: num(h.approved), poValue: num(h.poValue), actual: num(h.actual), remarks: text(h.remarks) })).filter((h) => h.head || h.performa || h.approved || h.poValue || h.actual || h.remarks);
};
router.get('/projects', handle(async (req, res) => {
  const [rows, orders, pays] = await Promise.all([list(Project), allOrders(), Payment.find({})]), admin = isAdmin(req.user);
  send(res, rows.map((d) => {
    const { history, ...p } = projectView(req, d), mine = [];
    // An order for several projects counts here with this project's share.
    for (const g of orders) for (const r of P.paymentRows(g, pays.filter((x) => x.po === g.po))) if (r.split ? same(r.project, p.name) : g.projects.some((n) => same(n, p.name))) mine.push(r);
    const sum = (k) => mine.reduce((s, r) => s + r[k], 0);
    return { ...p, poCount: mine.length, poValue: sum('value'), ...(admin ? { paid: sum('paid'), out: sum('out') } : {}) };
  }));
}));
router.get('/projects/:id', handle(async (req, res) => {
  const d = await need(Project, req.params.id, 'id', 'Project'), admin = isAdmin(req.user);
  const [orders, challans, forms, designs, pays, clients] = await Promise.all([allOrders(), Challan.find({ project: d.name }).sort({ createdAt: -1 }), Form.find({ projectId: d.id }).sort({ createdAt: -1 }), DesignRequest.find({ source: 'procurement', projectId: d.id }).sort({ createdAt: -1 }), Payment.find({}), ClientOrder.find({})]);
  const mine = orders.filter((g) => g.projects.some((n) => same(n, d.name))), share = {};
  for (const g of mine) share[g.po] = P.paymentRows(g, pays.filter((p) => p.po === g.po)).find((r) => !r.split || same(r.project, d.name));
  const files = await Submittal.find({ requestId: { $in: designs.map((r) => r.id) } });
  send(res, {
    project: projectView(req, d),
    orders: mine.map((g) => orderView(req, { ...g, value: share[g.po].value, paid: share[g.po].paid, out: share[g.po].out, payment: share[g.po].status })),
    challans, designs: designs.map((r) => ({ ...plain(r), submittals: files.filter((f) => f.requestId === r.id) })), forms: forms.filter((f) => admin || f.kind === 'design'),
    ...(admin ? { vendorPayments: mine.flatMap((g) => share[g.po].payments.map((p) => ({ ...plain(p), vendorName: g.vendorName }))), client: clients.filter((r) => same(r.project, d.name) || same(r.customerName, d.name)).map((r) => P.clientOrder(r))[0] || null } : {}),
  });
}));
crud(router, 'projects', Project, {
  idPrefix: 'PRJ', pad: 3, counterKey: 'procurement_projects', locked: ['history', 'handoverRef'],
  rules: { name: ['required'], status: [P.PROJECT_STATUS], budget: ['amount'], quotedPrice: ['amount'], creationDate: ['date'], dateOfOrder: ['date'], startDate: ['date'], tentativeCompletionDate: ['date'] }, labels: { name: 'Project name' },
  view: (d, req) => projectView(req, d),
  can: { create: (req) => isAdmin(req.user) },
  guarded: { quotedPrice: (req) => isAdmin(req.user), paymentTerms: (req) => isAdmin(req.user) },
  before: {
    async create(b, req) { b.name = text(b.name); await freeName(b.name); projectInput(b); b.creationDate = b.creationDate || ymd(); b.history = [{ action: 'created', by: req.user.name, at: new Date(), changes: [] }]; },
    async update(b, prev, req) {
      if ('name' in b) { b.name = text(b.name); if (b.name !== prev.name) await freeName(b.name, prev.id); }
      projectInput(b);
      const show = (v) => (v == null ? '' : String(v)), changes = Object.keys(TRACKED).filter((k) => k in b && show(prev[k]) !== show(b[k])).map((k) => ({ field: TRACKED[k], from: show(prev[k]), to: show(b[k]) }));
      if (changes.length) b.history = [...(prev.history || []), { action: 'updated', by: req.user.name, at: new Date(), changes }];
    },
    async remove(p) {
      const n = new Set((await Order.find({ $or: [{ project: p.name }, { projects: p.name }] })).map((l) => l.po)).size;
      if (n) throw new HttpError(409, `This project has ${n} purchase order(s). Remove them before deleting the project.`);
    },
  },
  after: {
    create: (p, req) => clientOrderFor(p, req.user.name),
    async update(p, old) { if (p.name !== old.name) await renameProject(old.name, p.name); },
  },
});

// A purchase order typed on the project form: a new order for this project, or a document for
// one that already belongs to it.
router.post('/projects/:id/attach-po', handle(async (req, res) => {
  const p = await need(Project, req.params.id, 'id', 'Project'), b = req.body || {}, po = poKey(b.poNumber), files = refs([b.file]);
  if (!/^[A-Z0-9][A-Z0-9 _./-]*$/.test(po)) throw new HttpError(400, 'Enter a PO number.');
  const err = check(b, { poDate: ['date'], poAmount: ['amount'] }, { labels: { poDate: 'PO date', poAmount: 'PO amount' } });
  if (err) throw new HttpError(400, err);
  const lines = await Order.find({ po });
  if (!lines.length) {
    await Order.create({ id: lineId(), sort: 0, po, poType: '', poDate: text(b.poDate) || ymd(), project: p.name, projects: [p.name], material: 'Purchase Order', qty: 1, unit: 'Lot', rate: num(b.poAmount), gstPct: 0, attachments: files, createdBy: req.user.name });
    return res.status(201).json({ success: true, message: `${po} created` });
  }
  if (!lines.some((l) => [l.project, ...(l.projects || [])].some((n) => same(n, p.name)))) throw new HttpError(409, `belongs to ${lines[0].project || 'another project'}`);
  if (files.length && Order.remote) { await Order.checkFiles({ attachments: files }); await Order.saveFiles(po, { attachments: [...(lines[0].attachments || []), ...files] }, { attachments: lines[0].attachments }); }
  else if (files.length) for (const l of lines) await save(Order, l, { attachments: [...(l.attachments || []), ...files] });
  res.json({ success: true, message: files.length ? `document added to ${po}` : `${po} is already linked` });
}));

// Proposals, handover forms and design records of a project.
const KINDS = { proposal: 'FRM-PR', handover: 'FRM-HO', design: 'FRM-DS' };
const formGate = (req, kind) => { if (kind !== 'design') adminOnly(req, 'use proposals and handover forms'); };
const formInput = (b, kind) => {
  const data = b.data && typeof b.data === 'object' ? b.data : {};
  if (kind === 'proposal' && !text(data.clientName)) throw new HttpError(400, 'Enter the client name.');
  if (kind === 'design' && !text(data.title)) throw new HttpError(400, 'Enter a design title.');
  return { data, ref: text(kind === 'proposal' ? data.referenceCode : kind === 'design' ? data.revision : data.proposalRef), title: text(kind === 'proposal' ? data.structure || data.subject : kind === 'design' ? data.title : data.structureSummary || data.projectName), date: text(kind === 'handover' ? data.dateOfOrder : data.date) };
};
// Bank details typed on the last proposal, so they are entered once and never kept in the code.
router.get('/forms-bank', handle(async (req, res) => { adminOnly(req, 'use proposals'); const [f] = await Form.find({ kind: 'proposal' }).sort({ updatedAt: -1 }).limit(1); send(res, (f && f.data && f.data.bank) || {}); }));
router.post('/projects/:id/forms', handle(async (req, res) => {
  const p = await need(Project, req.params.id, 'id', 'Project'), b = req.body || {};
  if (!KINDS[b.kind]) throw new HttpError(400, 'Choose the kind of form.');
  formGate(req, b.kind);
  send(res, await Form.create({ ...formInput(b, b.kind), id: await freeId(Form, `procurement_forms_${b.kind}`, { idPrefix: KINDS[b.kind], pad: 3 }), kind: b.kind, projectId: p.id, createdBy: req.user.name }), 201);
}));
router.patch('/forms/:id', handle(async (req, res) => {
  const f = await need(Form, req.params.id, 'id', 'Form'), b = req.body || {};
  formGate(req, f.kind);
  send(res, await save(Form, f, { ...(b.data ? formInput(b, f.kind) : {}), ...(b.files ? { files: refs(b.files, 100) } : {}) }));
}));
router.delete('/forms/:id', handle(async (req, res) => {
  const f = await need(Form, req.params.id, 'id', 'Form');
  formGate(req, f.kind);
  await Form.findOneAndDelete({ _id: f._id });
  res.json({ success: true });
}));
router.post('/design-requests', handle(async (req, res) => {
  const b = req.body || {}, p = await need(Project, String(b.projectId || ''), 'id', 'Project');
  if (!text(b.designType)) throw new HttpError(400, 'Requirement is required.');
  const body = pickFields(DesignRequest, b, ['id', 'status', 'assignedDesigner', 'history', 'feedback', 'approvedFiles', 'comments', 'source', 'sourceUser']);
  send(res, await raise({ ...body, projectId: p.id, projectName: p.name, clientName: p.client || p.name, location: p.projectLocation, handoverRef: p.handoverRef, requestFrom: 'Procurement' }, req.user, 'procurement'), 201);
}));

// ---- Payments to vendors ----
const PAY = { rules: { date: ['required', 'date'], method: [P.METHODS], dueDate: ['date'] }, labels: { date: 'Payment date', method: 'Payment method' } };
const amountOf = (b) => { if (!(num(b.amount) > 0)) throw new HttpError(400, 'Enter an amount greater than 0.'); return num(b.amount); };
const ledger = (b) => {
  const out = { amount: amountOf(b), ...Object.fromEntries(['date', 'method', 'refNo', 'remarks', 'dueDate'].map((k) => [k, text(b[k])])) }, err = check(out, PAY.rules, { labels: PAY.labels });
  if (err) throw new HttpError(400, err);
  return out;
};
async function vendorPayment(b, self) {
  const g = await oneOrder(b.po || ''), choices = [...new Set(g.items.map((i) => text(i.project)).filter(Boolean))], body = ledger(b);
  const project = choices.length > 1 ? choices.find((c) => same(c, b.project)) : choices[0] || '';
  if (project === undefined) throw new HttpError(400, 'Choose which project this payment is for.');
  // Two equal payments on one day are normal; the same reference number is not.
  const twin = body.refNo && (await Payment.find({ po: g.po })).find((p) => (!self || p.id !== self.id) && num(p.amount) === body.amount && p.date === body.date && text(p.project) === project && same(p.refNo, body.refNo));
  if (twin) throw new HttpError(409, `This payment is already recorded as ${twin.id}.`);
  return { ...body, po: g.po, vid: g.vid, project };
}
router.use(['/vendor-payments', '/client-payments'], (req, res, next) => (isAdmin(req.user) ? next() : res.status(403).json({ success: false, message: 'Payments are open to the Accounts Manager only.' })));
router.get('/vendor-payments', handle(async (req, res) => {
  const [orders, pays] = await Promise.all([allOrders(), Payment.find({}).sort({ createdAt: -1 })]);
  send(res, orders.flatMap((g) => P.paymentRows(g, pays.filter((p) => p.po === g.po))));
}));
router.post('/vendor-payments', handle(async (req, res) => {
  const body = await vendorPayment(req.body || {});
  const g = await oneOrder(body.po);
  // An amount typed on the order before its first payment entry stays in the total.
  if (g.paid > 0 && !(await Payment.countDocuments({ po: body.po }))) await Payment.create({ po: body.po, vid: g.vid, project: body.project, amount: g.paid, date: g.poDate || body.date, method: '', remarks: 'Paid earlier, recorded on the order', id: await freeId(Payment, 'procurement_vendor-payments', { idPrefix: 'PMT', pad: 3 }), createdBy: req.user.name, events: [{ action: 'recorded', by: req.user.name, at: new Date() }] });
  const p = await Payment.create({ ...body, id: await freeId(Payment, 'procurement_vendor-payments', { idPrefix: 'PMT', pad: 3 }), createdBy: req.user.name, events: [{ action: 'recorded', by: req.user.name, at: new Date() }] });
  await syncPaid(body.po);
  send(res, p, 201);
}));
router.patch('/vendor-payments/:id', handle(async (req, res) => {
  const p = await need(Payment, req.params.id, 'id', 'Payment'), body = await vendorPayment({ ...plain(p), ...settle(req.body || {}, (req.body || {})._was, p), po: p.po }, p);
  const doc = await save(Payment, p, { ...body, events: [...(p.events || []), { action: 'changed', by: req.user.name, at: new Date(), from: `${inr(p.amount)} on ${p.date}` }] });
  await syncPaid(p.po);
  send(res, doc);
}));
router.delete('/vendor-payments/:id', handle(async (req, res) => {
  const p = await need(Payment, req.params.id, 'id', 'Payment');
  await Payment.findOneAndDelete({ _id: p._id });
  await syncPaid(p.po);
  res.json({ success: true });
}));

// ---- Payments from clients ----
const clientInput = async (b, self) => {
  const project = text(b.project), clientName = text(b.clientName), name = project || clientName;
  if (!name) throw new HttpError(400, 'Choose a project or enter a client name.');
  if (!(num(b.totalOrderValue) > 0)) throw new HttpError(400, 'Enter the order value.');
  const err = check(b, { dueDate: ['date'] });
  if (err) throw new HttpError(400, err);
  if (project && (await ClientOrder.find({})).some((r) => same(r.project || r.customerName, project) && (!self || r.id !== self.id))) throw new HttpError(409, `${project} already has a client order. Open it to record receipts.`);
  return { project, clientName, customerName: name, totalOrderValue: num(b.totalOrderValue), paymentTerms: text(b.paymentTerms), dueDate: text(b.dueDate), notes: text(b.notes) };
};
const collected = (payments, value) => {
  const collectionSoFar = payments.reduce((s, p) => s + num(p.amount), 0);
  return { payments, collectionSoFar, condition: !payments.length ? 'Payment Pending' : value > 0 && collectionSoFar >= value ? 'Completed' : 'Ongoing' };
};
// The collection record kept on a project's page: condition, collection and installments.
const recordInput = (b, had = []) => {
  if (!Array.isArray(b.installments)) return null;
  const rows = b.installments.filter((p) => num(p.amount) > 0 || text(p.date)), err = check(b, { condition: [['Payment Pending', 'Ongoing', 'Completed']], collectionSoFar: ['amount'], collectionAmount: ['amount'], collectionDate: ['date'], collectionMethod: [P.METHODS] });
  if (err) throw new HttpError(400, err);
  // `n` is the receipt the row came from, so its method and reference stay with it.
  const payments = rows.map((p) => { const e = check(p, { date: ['date'] }); if (e || num(p.amount) <= 0) throw new HttpError(400, e || 'Every installment needs an amount.'); return { ...(p.n != null && had[p.n] ? had[p.n] : {}), amount: num(p.amount), date: text(p.date) }; });
  return { payments, condition: b.condition || 'Payment Pending', collectionSoFar: payments.length ? payments.reduce((s, p) => s + p.amount, 0) : num(b.collectionSoFar), collectionAmount: num(b.collectionAmount), collectionDate: text(b.collectionDate), collectionMethod: text(b.collectionMethod), update: text(b.update) };
};
const receiptsOf = (r) => (r.payments || []).map((p) => plain(p));
router.get('/client-payments', handle(async (req, res) => send(res, (await list(ClientOrder)).map((r) => P.clientOrder(r)))));
router.post('/client-payments', handle(async (req, res) => {
  const body = await clientInput(req.body || {});
  send(res, P.clientOrder(await ClientOrder.create({ ...body, ...(recordInput(req.body || {}) || collected([], 0)), id: await freeId(ClientOrder, 'procurement_client-payments', { idPrefix: 'PPM', pad: 3 }), createdBy: req.user.name })), 201);
}));
router.patch('/client-payments/:id', handle(async (req, res) => {
  const r = await need(ClientOrder, req.params.id, 'id', 'Client order'), body = await clientInput({ ...plain(r), ...settle(req.body || {}, (req.body || {})._was, r) }, r);
  send(res, P.clientOrder(await save(ClientOrder, r, { ...body, ...(recordInput(req.body || {}, receiptsOf(r)) || (receiptsOf(r).length ? collected(receiptsOf(r), body.totalOrderValue) : {})) })));
}));
router.post('/client-payments/:id/receipts', handle(async (req, res) => {
  const r = await need(ClientOrder, req.params.id, 'id', 'Client order'), had = receiptsOf(r), body = ledger(req.body || {});
  // An amount collected before receipts were listed stays in the total.
  if (!had.length && num(r.collectionSoFar) > 0) had.push({ amount: num(r.collectionSoFar), date: '', method: '', refNo: '', remarks: 'Collected earlier' });
  if (body.refNo && had.some((p) => num(p.amount) === body.amount && p.date === body.date && same(p.refNo, body.refNo))) throw new HttpError(409, 'This receipt is already recorded.');
  send(res, P.clientOrder(await save(ClientOrder, r, collected([...had, { ...body, by: req.user.name }], num(r.totalOrderValue)))), 201);
}));
router.delete('/client-payments/:id/receipts/:n', handle(async (req, res) => {
  const r = await need(ClientOrder, req.params.id, 'id', 'Client order'), had = receiptsOf(r), n = Number(req.params.n);
  if (!had[n]) throw new HttpError(404, 'Receipt not found.');
  send(res, P.clientOrder(await save(ClientOrder, r, collected(had.filter((_, i) => i !== n), num(r.totalOrderValue)))));
}));
router.delete('/client-payments/:id', handle(async (req, res) => {
  await ClientOrder.findOneAndDelete({ _id: (await need(ClientOrder, req.params.id, 'id', 'Client order'))._id });
  res.json({ success: true });
}));

// ---- Delivery challans ----
const challanInput = async (b, prev) => {
  if ('items' in b || !prev) {
    b.items = (Array.isArray(b.items) ? b.items : []).filter((i) => text(i.material) || num(i.qty)).map((i) => ({ material: text(i.material), qty: num(i.qty), unit: text(i.unit) || 'Nos', make: text(i.make), weight: num(i.weight), remarks: text(i.remarks) }));
    if (!b.items.length) throw new HttpError(400, 'Add at least one material line.');
    if (b.items.some((i) => !i.material)) throw new HttpError(400, 'Every material line needs a description.');
    if (b.items.some((i) => i.qty < 0)) throw new HttpError(400, 'Quantity cannot be negative.');
  }
  if (b.po) { b.po = poKey(b.po); if (!(await Order.findOne({ po: b.po }))) throw new HttpError(400, `Purchase order ${b.po} was not found.`); }
  if (b.vid && !(await Supplier.findOne({ vid: b.vid }))) throw new HttpError(400, 'Select a vendor from the list.');
};
crud(router, 'challans', Challan, {
  idPrefix: 'DC', pad: 3, counterKey: 'procurement_challans',
  rules: { date: ['required', 'date'], status: [P.CHALLAN_STATUS], value: ['amount'], driverMobile: ['phone'], consigneeMobile: ['phone'], purpose: [P.PURPOSES] }, labels: { date: 'DC date' },
  before: { create: (b) => challanInput(b), update: challanInput },
});

// ---- Material requests from Execution ----
const logged = (m, to, req, note) => [...(m.statusLog || []), { to, by: req.user.name, portal: 'procurement', note, at: new Date() }];
// The Execution Head and the person who asked both hear every decision.
const tellRequester = (m, title, message) => {
  X.heads({ type: 'material', title, message, link: `/execution/material-requests?open=${m.ref}` });
  if (m.engineerName) X.member(m.engineerName, { type: 'material', title, message, link: X.siteLink(m.projectId) });
};
const request = async (req) => {
  const m = await need(Material, req.params.ref, 'ref', 'Material request');
  if (!m.forwarded) throw new HttpError(404, 'Material request not found.');
  return m;
};
router.get('/material-requests', handle(async (req, res) => send(res, await Material.find({ forwarded: true }).sort({ createdAt: -1 }).limit(2000))));
router.get('/material-requests/:ref', handle(async (req, res) => send(res, await request(req))));
router.post('/material-requests/:ref/decision', handle(async (req, res) => {
  const m = await request(req), { decision } = req.body || {}, reason = text((req.body || {}).rejectReason);
  if (!['Approved', 'Rejected'].includes(decision)) throw new HttpError(400, 'Choose Approved or Rejected.');
  if (decision === 'Approved' && m.status !== 'Pending Approval') throw new HttpError(400, `This request is already "${m.status}".`);
  if (decision === 'Rejected' && !['Pending Approval', 'Approved'].includes(m.status)) throw new HttpError(400, `A request that is "${m.status}" can no longer be rejected.`);
  if (decision === 'Rejected' && !reason) throw new HttpError(400, 'Enter a reason to reject.');
  const yes = decision === 'Approved';
  const doc = await save(Material, m, { status: decision, rejectReason: yes ? '' : reason, statusLog: logged(m, decision, req, yes ? 'Approved by Procurement' : reason) });
  tellRequester(m, `Material request ${decision.toLowerCase()} by Procurement`, yes ? `${m.material}: approved for purchase.` : `${m.material}: ${reason}`);
  send(res, doc);
}));
router.post('/material-requests/:ref/stage', handle(async (req, res) => {
  const m = await request(req), { stage } = req.body || {};
  if (!P.STAGES.includes(stage)) throw new HttpError(400, `Stage must be one of: ${P.STAGES.join(', ')}.`);
  if (m.status !== 'PO Created') throw new HttpError(400, 'Create the purchase order first.');
  if (m.deliveryStage === stage) throw new HttpError(400, `This request is already marked ${stage}.`);
  const doc = await save(Material, m, { deliveryStage: stage, statusLog: logged(m, stage, req, `Delivery stage for ${m.poRef}`) });
  tellRequester(m, `Material ${stage.toLowerCase()}`, `${m.material}${m.poRef ? ` (${m.poRef})` : ''}: ${stage}.`);
  send(res, doc);
}));

// ---- Handovers from Sales ----
router.get('/handovers', handle(async (req, res) => send(res, await list(Handover))));
router.get('/handovers/:ref', handle(async (req, res) => send(res, await need(Handover, req.params.ref, 'ref', 'Handover'))));
const pendingHandover = async (req) => {
  adminOnly(req, 'accept or reject handovers');
  const h = await need(Handover, req.params.ref, 'ref', 'Handover');
  if ((h.procStatus || 'pending') !== 'pending') throw new HttpError(400, `Procurement has already ${h.procStatus} this handover.`);
  return h;
};
const reviewed = (h, req, procStatus, note, more) => save(Handover, h, { procStatus, procReviewedBy: req.user.name, procReviewedAt: new Date(), procHistory: [...(h.procHistory || []), { status: procStatus === 'accepted' ? 'Accepted' : 'Rejected', by: req.user.name, note, at: new Date() }], ...more });
const tellSales = (h, title, message) => {
  const n = { type: 'project', title, message, link: '/sales/order-confirmation' }, people = [...new Set([h.salespersonName, h.salesManager].filter(Boolean))];
  notify('sales', { roles: ['Sales Head'], ...n });
  people.forEach((userName) => notify('sales', { userName, ...n }));
};
router.post('/handovers/:ref/accept', handle(async (req, res) => {
  const h = await pendingHandover(req), d = h.details || {}, all = await Project.find({});
  const base = text(h.projectName) || text(h.clientName) || `Handover ${h.ref}`;
  let p = all.find((x) => x.handoverRef === h.ref);
  if (!p) {
    // Procurement may already have added this job by hand; then the handover belongs to that project.
    const own = all.find((x) => !x.handoverRef && same(x.name, base) && (!text(x.client) || same(x.client, h.clientName)));
    if (own) p = await save(Project, own, { handoverRef: h.ref, leadRef: own.leadRef || h.leadId || h.ref, client: text(own.client) || h.clientName, history: [...(own.history || []), { action: 'updated', by: req.user.name, at: new Date(), changes: [], note: `Linked to Sales handover ${h.ref}` }] });
  }
  if (!p) {
    // Two orders can describe the same kind of job, so the handover number keeps the names apart.
    const name = all.some((x) => same(x.name, base)) ? `${base} (${h.ref})` : base;
    p = await Project.create({
      id: await freeId(Project, 'procurement_projects', { idPrefix: 'PRJ', pad: 3 }), name, client: h.clientName, quotedPrice: num(h.value), status: 'Ongoing', creationDate: ymd(), handoverRef: h.ref, leadRef: h.leadId || h.ref,
      proposalRefNo: d.proposalRef, projectLocation: h.location, contactDetails: d.contact, billingName: d.billingName, mobileNumber: d.mobile, altMobile: d.altMobile, emailWhatsapp: d.emailWhatsapp, gstNumber: d.gst, siteAddress: d.siteAddress, billingAddress: d.billingAddress,
      salespersonName: h.salespersonName, dateOfOrder: d.dateOfOrder, typeOfProject: d.type, projectSize: d.size, design3D: !!d.design3d, design2D: !!d.design2d, transportationScope: d.transportClientScope, scaffoldingScope: d.scaffoldingClientScope,
      startDate: d.startDate, tentativeCompletionDate: d.completionDate, leadTimePromised: d.leadTime, paymentTerms: (d.paymentTerms || []).map((t) => ({ term: t.term, percentage: num(t.percentage), value: num(t.value) })),
      notes: `Created from Sales handover ${h.ref}`, createdBy: req.user.name, history: [{ action: 'created', by: req.user.name, at: new Date(), changes: [], note: `From Sales handover ${h.ref}` }],
    });
  }
  await clientOrderFor(p, req.user.name);
  const doc = await reviewed(h, req, 'accepted', `Project ${p.id} added to Projects`, { procProjectId: p.id, procRejectReason: '' });
  tellSales(h, 'Handover accepted by Procurement', `${h.ref} · ${h.clientName || p.name}: project ${p.id} is in Procurement Projects.`);
  res.json({ success: true, data: doc, projectId: p.id });
}));
router.post('/handovers/:ref/reject', handle(async (req, res) => {
  const h = await pendingHandover(req), reason = text((req.body || {}).reason);
  if (!reason) throw new HttpError(400, 'Enter a rejection reason.');
  const doc = await reviewed(h, req, 'rejected', reason, { procRejectReason: reason });
  tellSales(h, 'Handover rejected by Procurement', `${h.ref} · ${h.clientName || ''}: ${reason}`);
  send(res, doc);
}));

// ---- Dashboard ----
router.get('/dashboard', handle(async (req, res) => {
  const [orders, vendors, projects] = await Promise.all([allOrders(), Supplier.find({}), Project.find({})]);
  const sum = (rows, k) => rows.reduce((s, r) => s + num(r[k]), 0), active = (rows) => rows.filter((r) => P.isOngoing(r.status)).length;
  const fabs = vendors.filter(P.isFab), sups = vendors.filter((v) => !P.isFab(v));
  const out = {
    success: true, purchaseOrders: { count: orders.length, totalValue: sum(orders, 'value') },
    vendors: { total: sups.length, active: active(sups) }, fabricators: { total: fabs.length, active: active(fabs) }, projects: { total: projects.length, ongoing: active(projects), budget: sum(projects, 'budget') },
  };
  if (isAdmin(req.user)) {
    const [clients, records] = await Promise.all([ClientOrder.find({}), Payment.countDocuments({})]), money = clients.map((r) => P.clientOrder(r));
    out.clientPayments = { totalOrderValue: sum(money, 'totalOrderValue'), received: sum(money, 'received'), outstanding: sum(money, 'out') };
    out.vendorPayments = { totalPaid: sum(orders, 'paid'), outstanding: sum(orders, 'out'), overdue: sum(orders.filter((g) => g.payOverdueDays > 0 || g.overdueDays > 0), 'out'), records };
  }
  res.json(out);
}));

module.exports = router;
