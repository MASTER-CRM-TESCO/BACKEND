// The Procurement module on the records of the original Procurement Portal.
const express = require('express');
const crypto = require('crypto');
const portalApi = require('../lib/portalApi');
const { handle, HttpError } = require('../lib/crud');
const { num, inr } = require('../lib/money');
const { ymd } = require('../lib/dates');
const P = require('../lib/procurement');
const { link, linkFor, linked, sendFile, fileHeaders, portals } = require('./core');
const { remoteModel, after } = require('./remoteModel');
const { waiting, fileChanges } = require('./files');
const { handoverOf, materialOf } = require('./handover');

const { text, poKey, same } = P, enc = encodeURIComponent;
const ROLES = { 'Purchase Manager': 'Purchase Manager', 'Purchase Head': 'Accounts Manager', 'Accounts Manager': 'Accounts Manager' };
const isAdmin = (L) => L.session.role === 'Accounts Manager';
const strip = (o, ...keys) => { const out = { ...o }; for (const k of ['_id', '__v', 'createdAt', 'updatedAt', ...keys]) delete out[k]; return out; };
const doc = (d) => ({ ...d, _id: String(d._id) });
// A Purchase Manager gets nothing about money received or paid from the portal, not even a list.
const money = (path) => async (L) => (isAdmin(L) ? (await L.get(path)).map(doc) : []);

// ---- Files: the portal takes them inside the request, up to 12 MB ----
const MAX = 12 * 1048576;
const DOCS = /\.(pdf|jpe?g|png|xls|xlsx)$/i, FORMS = /\.(pdf|jpe?g|png|xls|xlsx|doc|docx|dwg|dxf|zip)$/i, PHOTO = /\.(pdf|jpe?g|png)$/i;
async function ready(L, ref, kinds, said) {
  const f = await waiting(L, ref);
  if (f.size > MAX) throw new HttpError(413, `“${f.name}” is larger than 12 MB, the limit of the Procurement Portal.`);
  if (kinds && !kinds.test(f.name)) throw new HttpError(415, `“${f.name}” cannot be stored in the Procurement Portal. Allowed: ${said}.`);
  return f;
}
const readyAll = async (L, refs, ...a) => { const out = []; for (const r of refs) out.push(await ready(L, r, ...a)); return out; };
const DOC_KINDS = 'PDF, JPG, PNG and Excel', FORM_KINDS = 'PDF, JPG, PNG, Word, Excel, DWG, DXF and ZIP';
const bodyOf = async (f) => ({ name: f.name, type: f.type, size: f.size, dataBase64: await f.base64() });
const ref = (f, path) => ({ id: f.fileId, name: f.name, size: f.size || 0, type: f.type || '', ...(f.category ? { category: f.category } : {}), path });

// ---- Purchase orders ----
const invoiceRef = (po, inv, legacy) => (inv ? { id: `invoice-${new Date(inv.updatedAt || 0).getTime()}`, name: inv.name || 'invoice.pdf', size: inv.size || 0, type: inv.type || 'application/pdf', path: `/procurement/original/invoices/${enc(po)}` }
  : legacy && legacy.url ? { id: 'invoice-link', name: legacy.name || 'Invoice', url: legacy.url } : null);
// Older lines hold the PO number with spaces or in small letters; the portal treats them as one order.
const lineOf = (l) => ({ ...doc(l), po: poKey(l.po), portalPo: l.po, attachments: [] });
const linesOf = async (L) => {
  const [rows, invoices] = await Promise.all([L.get('/orders'), L.get('/invoices')]), stored = new Map(invoices.map((i) => [poKey(i.po), i]));
  return rows.map((l) => { const o = lineOf(l), i = stored.get(o.po); return { ...o, invoice: invoiceRef(i ? i.po : o.po, i, l.invoice) }; });
};
const send = (l) => strip(l, 'sort', 'portalPo', 'invoice', 'attachments');
const newFileId = () => crypto.randomUUID();
const orderExtras = {
  // All lines of one order in a single save. Existing lines send only what was changed.
  async saveLines(L, po, { create = [], change = [], remove = [] }) {
    const lines = [...create.map((l) => ({ status: 'Approved', ...send(l) })), ...change.map((l) => send(l))];
    if (!lines.length && !remove.length) return;
    const now = await L.write('PUT', `/orders/po/${enc(po)}/bulk`, { lines, deleteIds: remove });
    // Two people can take the same new number at the same moment. The later one steps back.
    if (create.length && !change.length && !remove.length && now.some((l) => !create.some((c) => c.id === l.id))) {
      await L.write('PUT', `/orders/po/${enc(po)}/bulk`, { lines: [], deleteIds: create.map((l) => l.id) });
      throw new HttpError(409, `${po} was just used for another order. Save again to get the next number.`);
    }
  },
  // Checked before the order is saved, so a file that cannot be stored stops the whole save.
  async checkFiles(L, { invoice, attachments }, had = {}) {
    const { added } = fileChanges(had.attachments, attachments || []);
    await readyAll(L, added, DOCS, DOC_KINDS);
    if (invoice && invoice.id && invoice.id !== (had.invoice || {}).id) await ready(L, invoice, PHOTO, 'PDF, JPG and PNG');
  },
  async saveFiles(L, po, files, had = {}) {
    const lines = (await L.get('/orders')).filter((l) => poKey(l.po) === po), key = lines[0] ? lines[0].po : po;
    if ('attachments' in files) {
      const { added, removed } = fileChanges(had.attachments, files.attachments);
      for (const f of await readyAll(L, added, DOCS, DOC_KINDS)) { await L.write('POST', `/files/${enc(key)}`, { fileId: newFileId(), ...(await bodyOf(f)) }); await f.done(); }
      for (const f of removed) await L.write('DELETE', `/files/${enc(key)}/${enc(f.id)}`);
    }
    if (!('invoice' in files) || (files.invoice || {}).id === (had.invoice || {}).id) return;
    let meta = null;
    if (files.invoice) {
      const f = await ready(L, files.invoice, PHOTO, 'PDF, JPG and PNG');
      await L.write('PUT', `/invoices/${enc(key)}`, await bodyOf(f));
      meta = { name: f.name, type: f.type, size: f.size, stored: 'db', po: key, uploadedAt: new Date().toISOString() };
      await f.done();
    } else await L.write('DELETE', `/invoices/${enc(key)}`);
    // The portal's own pages look for the invoice on the order lines.
    for (const l of lines) await L.write('PUT', `/orders/${enc(l.id)}`, { invoice: meta });
  },
  async removeOrder(L, po) {
    for (const key of new Set((await L.get('/orders')).filter((l) => poKey(l.po) === po).map((l) => l.po))) await L.write('DELETE', `/orders/po/${enc(key)}`);
  },
  relink: (L, from, to) => L.write('POST', '/orders/relink', { from, to }),
};

// ---- Projects, forms ----
const historyOf = (h) => ({ action: h.action || 'updated', by: h.byName || '', at: h.at, changes: h.changes || [], note: h.summary || '' });
const project = async (L, id) => (await L.get('/projects')).find((p) => p.id === id);
const kindFields = (d) => Object.fromEntries(['data', 'ref', 'title', 'date'].filter((k) => k in d).map((k) => [k, d[k]]));
const formFile = (id) => (f) => ref(f, `/procurement/original/forms/${enc(id)}/${enc(f.fileId)}`);

// Every material request. The portal answers 500 at most, so a longer history is read in parts.
const FULL = 500, MR_STATUS = ['Pending Approval', 'Approved', 'PO Created', 'Rejected'];
async function materials(L) {
  const all = new Map(), add = (rows) => { rows.forEach((m) => all.set(String(m._id), m)); return rows.length >= FULL; };
  if (add(await L.get('/material-requests'))) {
    const parts = await Promise.all(MR_STATUS.map((s) => L.get(`/material-requests?status=${enc(s)}`)));
    if (parts.map(add).some(Boolean)) {
      const names = new Set([...(await L.get('/projects')).map((p) => p.name), ...[...all.values()].map((m) => m.projectName)].filter(Boolean));
      for (const n of names) add(await L.get(`/material-requests?project=${enc(n)}`));
    }
  }
  return [...all.values()].map((m) => materialOf(m, '/procurement/original/material-requests'));
}

const simple = (path, model) => ({
  list: async (L) => (await L.get(path)).map(doc),
  create: async (L, d) => doc(await L.write('POST', path, strip(d))),
  update: async (L, d, set) => doc(await L.write('PUT', `${path}/${enc(d[model.key || 'id'])}`, strip(set, model.key || 'id'))),
  remove: (L, d) => L.write('DELETE', `${path}/${enc(d[model.key || 'id'])}`),
  nextId: async (L, prefix, pad) => after(await L.get(path), model.key || 'id', prefix, pad), ...model,
});

const models = {
  ProcSupplier: remoteModel(simple('/suppliers', { key: 'vid' })),
  ProcPurchaseOrder: remoteModel({
    list: linesOf, extras: orderExtras,
    // The files of an order are listed one order at a time.
    async hydrate(L, rows) {
      const key = rows.length && rows.every((l) => l.po === rows[0].po) ? rows[0].portalPo : null;
      if (!key) return rows;
      const files = (await L.get(`/files/${enc(key)}`)).map((f) => ref(f, `/procurement/original/orders/${enc(key)}/files/${enc(f.fileId)}`));
      return rows.map((l) => ({ ...l, attachments: files }));
    },
    async create(L, d) {
      await orderExtras.checkFiles(L, d);
      const l = await L.write('POST', '/orders', { status: 'Approved', ...send(d) });
      await orderExtras.saveFiles(L, d.po, { attachments: d.attachments || [], ...(d.invoice ? { invoice: d.invoice } : {}) });
      return lineOf(l);
    },
    update: async (L, d, set) => { const s = send(set); return Object.keys(s).length ? lineOf(await L.write('PUT', `/orders/${enc(d.id)}`, s)) : d; },
    remove: (L, d) => L.write('DELETE', `/orders/${enc(d.id)}`),
    nextId: async () => null,
  }),
  // The portal writes the total of an order's payments onto its lines itself, and its own log.
  ProcPayment: remoteModel(simple('/payments', {
    list: money('/payments'),
    create: async (L, d) => doc(await L.write('POST', '/payments', strip(d, 'id', 'events', 'createdBy'))),
    update: async (L, d, set) => { const s = strip(set, 'id', 'events', 'createdBy'); return Object.keys(s).length ? doc(await L.write('PUT', `/payments/${enc(d.id)}`, s)) : d; },
    nextId: async (L, prefix, pad) => after(await money('/payments')(L), 'id', prefix, pad),
  })),
  ProcProjectPayment: remoteModel(simple('/project-payments', { list: money('/project-payments'), nextId: async (L, prefix, pad) => after(await money('/project-payments')(L), 'id', prefix, pad) })),
  ProcProject: remoteModel(simple('/projects', {
    async hydrate(L, rows) { return rows.length === 1 ? [{ ...rows[0], history: (await L.get(`/projects/${enc(rows[0].id)}/history`)).map(historyOf).reverse() }] : rows; },
    create: async (L, d) => doc(await L.write('POST', '/projects', strip(d, 'id', 'history'))),
    update: async (L, d, set) => { const s = strip(set, 'id', 'history'); return Object.keys(s).length ? doc(await L.write('PUT', `/projects/${enc(d.id)}`, s)) : d; },
  })),
  ProcChallan: remoteModel(simple('/challans', {
    list: async (L) => (await L.get('/challans')).map((c) => ({ ...doc(c), document: c.docName ? { id: `doc-${c.id}-${c.docSize || 0}-${c.docName}`, name: c.docName, type: c.docType || '', size: c.docSize || 0, path: `/procurement/original/challans/${enc(c.id)}` } : null })),
    create: (L, d) => challan(L, d, (b) => L.write('POST', '/challans', b)),
    update: (L, d, set) => challan(L, set, (b) => L.write('PUT', `/challans/${enc(d.id)}`, b)),
  })),
  ProcProjectForm: remoteModel({
    async list(L) {
      const [forms, projects] = await Promise.all([L.get('/forms'), L.get('/projects')]);
      // Older forms carry only the project's name.
      return forms.map((f) => ({ ...doc(f), id: f.formId, projectId: f.projectId || (projects.find((p) => same(p.name, f.project)) || {}).id || '', data: f.data || {}, files: [] }));
    },
    hydrate: (L, forms) => Promise.all(forms.map(async (f) => ({ ...f, files: (await L.get(`/forms/${enc(f.id)}/files`)).map(formFile(f.id)) }))),
    async create(L, d) { const p = await project(L, d.projectId) || {}; const f = await L.write('POST', '/forms', { kind: d.kind, project: p.name || '', projectId: d.projectId, projectCode: p.code || '', ...kindFields(d) }); return { ...doc(f), id: f.formId, files: [] }; },
    async update(L, d, set) {
      if ('files' in set) {
        const { added, removed } = fileChanges(d.files, set.files), files = await readyAll(L, added, FORMS, FORM_KINDS);
        for (const [i, f] of files.entries()) { await L.write('POST', `/forms/${enc(d.id)}/files`, { fileId: newFileId(), category: added[i].category || 'support', ...(await bodyOf(f)) }); await f.done(); }
        for (const f of removed) await L.write('DELETE', `/forms/${enc(d.id)}/files/${enc(f.id)}`);
      }
      const s = kindFields(set), f = Object.keys(s).length ? doc(await L.write('PUT', `/forms/${enc(d.id)}`, s)) : {};
      return { ...f, id: d.id, projectId: d.projectId, files: (await L.get(`/forms/${enc(d.id)}/files`)).map(formFile(d.id)) };
    },
    remove: (L, d) => L.write('DELETE', `/forms/${enc(d.id)}`),
    nextId: async (L, prefix, pad) => after(await L.get('/forms'), 'formId', prefix, pad),
  }),
  ExecMaterialRequest: remoteModel({
    list: materials,
    async update(L, m, set) {
      const act = (step, body) => L.write('PATCH', `/material-requests/${enc(m._id)}/${step}`, body);
      const r = set.status === 'Approved' ? await act('approve') : set.status === 'Rejected' ? await act('reject', { rejectReason: set.rejectReason }) : set.status === 'PO Created' ? await act('link-po', { po: set.poRef }) : set.deliveryStage ? await act('delivery-stage', { stage: set.deliveryStage }) : null;
      return r ? materialOf(r, '/procurement/original/material-requests') : m;
    },
  }),
  ExecHandover: remoteModel({
    async list(L) { const rows = (await L.get('/sales-handovers')).handovers.map((h) => handoverOf(h, '/procurement/original/handovers')); await require('./ownSales').noted(rows); return rows; },
    hydrate: async (L, rows) => (rows.length === 1 ? [handoverOf((await L.get(`/sales-handovers/${enc(rows[0]._id)}`)).handover, '/procurement/original/handovers')] : rows),
  }),
  DesignRequest: remoteModel({
    async list(L) {
      const { requestOf } = require('./design'), [rows, projects] = await Promise.all([L.get('/design-requests'), L.get('/projects')]);
      return rows.map((r) => ({ ...requestOf(r, [], '/procurement/original/design-files'), notes: r.description || '', projectId: r.procurementProjectId || (r.source === 'procurement' ? (projects.find((p) => (r.procurementProjectCode && p.code === r.procurementProjectCode) || same(p.name, r.projectName)) || {}).id : '') || '' }));
    },
    async create(L, d) {
      const files = await readyAll(L, d.attachments || []), p = await project(L, d.projectId) || {};
      let r = await L.write('POST', '/design-requests', {
        projectName: d.projectName, customerName: d.clientName, procurementProjectId: d.projectId, procurementProjectCode: p.code || '', requirement: d.designType, service: d.service || '', projectType: d.projectType || '', location: d.location || '',
        description: d.description || d.notes || '', dueDate: d.dueDate || '', priority: d.priority || 'Medium', requestedByUser: L.session.name, requestedBy: `${L.session.name} (Procurement)`,
      });
      for (const f of files) { r = (await L.write('POST', `/design-requests/${enc(r.id)}/attachments`, await bodyOf(f))).request; await f.done(); }
      return { ...require('./design').requestOf(r, [], '/procurement/original/design-files'), projectId: d.projectId };
    },
    nextId: async () => 'REQ', // the portal gives the number
  }),
  DesignSubmittal: remoteModel({ list: async () => [] }), // the portal shows the approved files only
};

async function challan(L, set, save) {
  const { document, ...rest } = strip(set, 'id'), body = { ...rest };
  let f = null;
  if (document && document.id && !document.path) {
    f = await ready(L, document, PHOTO, 'PDF, JPG and PNG');
    Object.assign(body, { docName: f.name, docType: f.type, docSize: f.size, docData: await f.base64() });
  } else if ('document' in set && !document) Object.assign(body, { docName: '', docType: '', docSize: 0, docData: '' });
  const c = await save(body);
  if (f) await f.done();
  return { ...doc(c), document: c.docName ? { id: `doc-${c.id}-${c.docSize || 0}-${c.docName}`, name: c.docName, type: c.docType || '', size: c.docSize || 0, path: `/procurement/original/challans/${enc(c.id)}` } : null };
}

// ---- Routes that differ from Master CRM's own ----
const router = express.Router();
router.get('/original/invoices/:po', handle((req, res) => sendFile(res, `/invoices/${enc(req.params.po)}`)));
router.get('/original/orders/:po/files/:id', handle((req, res) => sendFile(res, `/files/${enc(req.params.po)}/${enc(req.params.id)}`)));
router.get('/original/forms/:id/:file', handle((req, res) => sendFile(res, `/forms/${enc(req.params.id)}/files/${enc(req.params.file)}`)));
router.get('/original/material-requests/:id/boq/:file', handle((req, res) => sendFile(res, `/material-requests/${enc(req.params.id)}/boq/${enc(req.params.file)}`)));
router.get('/original/handovers/:id/attachments/:file', handle((req, res) => sendFile(res, `/sales-handovers/${enc(req.params.id)}/attachments/${enc(req.params.file)}`)));
router.get('/original/challans/:id', handle(async (req, res) => {
  const d = await link().call(`/challans/${enc(req.params.id)}/doc`), bytes = Buffer.from(String(d.dataBase64).split(',').pop(), 'base64');
  fileHeaders(res, { name: d.name, type: d.type, size: bytes.length });
  res.end(bytes);
}));
// Newer design files are kept where only the Design CRM can read them. It accepts the same sign-in.
router.get('/original/design-files/:id', handle((req, res) => {
  const L = link(), d = portals.design, file = enc(req.params.id);
  return sendFile(res, `/design-requests/files/${file}`, { or: () => (d && d.configured() ? d.api.raw(`/files/${file}`, { token: L.session.token }) : Promise.reject(new HttpError(404, 'This file is stored in the Design CRM. Open it there, or in the Design module.'))) });
}));

// The portal creates the project and its client order itself when a handover is accepted.
async function pending(L, req) {
  if (!isAdmin(L)) throw new HttpError(403, 'Only an Accounts Manager can accept or reject handovers.');
  L.fresh();
  const h = await models.ExecHandover.bound(L).findOne({ ref: req.params.ref });
  if (!h) throw new HttpError(404, 'Handover not found.');
  if (h.procStatus !== 'pending') throw new HttpError(409, `Procurement has already ${h.procStatus} this handover.`);
  return h;
}
const now = (L, h) => models.ExecHandover.bound(L).findOne({ ref: h.ref });
router.post('/handovers/:ref/accept', handle(async (req, res) => {
  const L = link(), h = await pending(L, req), r = await L.write('POST', `/sales-handovers/${enc(h._id)}/accept`);
  res.json({ success: true, data: await now(L, h), projectId: r.projectId });
}));
router.post('/handovers/:ref/reject', handle(async (req, res) => {
  const L = link(), h = await pending(L, req), reason = text((req.body || {}).reason);
  if (!reason) throw new HttpError(400, 'Enter a rejection reason.');
  await L.write('POST', `/sales-handovers/${enc(h._id)}/reject`, { reason });
  res.json({ success: true, data: await now(L, h) });
}));

// ---- Notifications: the portal's own, and the orders that are late today ----
const notifications = {
  async list(L) {
    const [mr, ho, lines, vendors] = await Promise.all([L.get('/material-requests/notifications'), L.get('/sales-handovers/notifications'), L.get('/orders'), L.get('/suppliers')]), today = ymd();
    const requests = await L.get('/material-requests'), refOf = (id) => (requests.find((m) => String(m._id) === id) || {}).ref || id;
    const late = P.groupOrders(lines.map(lineOf), vendors, today).flatMap((g) => [
      ...(g.overdueDays > 0 ? [{ _id: `late-${g.po}-${g.expDate}`, type: 'delivery', title: 'Delivery overdue', message: `${g.po} from ${g.vendorName} is ${g.overdueDays} day(s) late.`, link: `/procurement/purchase-orders?open=${enc(g.po)}`, createdAt: g.expDate, isRead: false }] : []),
      ...(isAdmin(L) && g.payOverdueDays > 0 ? [{ _id: `due-${g.po}-${g.dueDate}`, type: 'payment', title: 'Vendor payment overdue', message: `${inr(g.out)} to ${g.vendorName} for ${g.po}.`, link: `/procurement/payment-progress?tab=vendor&open=${enc(g.po)}`, createdAt: g.dueDate, isRead: false }] : []),
    ]);
    return [
      ...mr.items.map((n) => ({ _id: `mr-${n.id}-${n.status}`, type: 'material', title: n.title, message: n.message, link: `/procurement/material-requests?open=${enc(refOf(n.id))}`, createdAt: n.requestedAt, isRead: !n.unread })),
      ...ho.items.map((n) => ({ _id: `ho-${n.id}`, type: 'handover', title: n.title, message: n.message, link: `/procurement/sales-handovers?open=${enc(n.ref || '')}`, createdAt: n.createdAt, isRead: !!n.read })), ...late,
    ];
  },
};

// ---- Staff, for View Individual Accounts ----
// The Procurement Portal has no list of its logins. They are managed in the Sales Head CRM, whose
// server gives the list; it is asked as the person signed in to Sales, when there is one.
// Without that server, the list holds the people Master CRM knows: those an MD added for Procurement
// and those who have logged in with their Procurement login. The id is the one in the portal.
async function known() {
  const User = require('../models/User'), PortalPerson = require('../models/master/PortalPerson');
  const [users, people] = await Promise.all([
    User.find({ 'access.module': 'procurement', isSuperAdmin: { $ne: true } }),
    PortalPerson.find({ 'links.procurement.id': { $exists: true } }).lean(),
  ]);
  const rows = users.map((u) => ({
    _id: String((u.portal.find((p) => p.door === 'procurement' && p.id) || {}).id || u._id),
    name: u.name, email: u.email || '', employeeId: u.employeeId || '', designation: u.designation || '', isActive: u.isActive,
    role: u.rolesIn('procurement').includes('Accounts Manager') ? 'Accounts Manager' : u.rolesIn('procurement')[0],
  }));
  const has = (p) => rows.some((r) => r._id === String(p.links.procurement.id) || (r.email && r.email === String(p.email || '').toLowerCase()));
  for (const p of people) if (!has(p)) rows.push({ _id: String(p.links.procurement.id), name: p.name || p.email, email: p.email || '', employeeId: '', designation: '', isActive: true, role: p.links.procurement.role });
  return rows;
}
const staff = {
  head: isAdmin,
  async list(L) {
    const sales = portals.sales, server = 'SALES_HEAD_API_URL';
    if (!sales || !sales.api.configured(server)) return known();
    const S = linked('sales') ? await linkFor(L.req, 'sales').catch(() => null) : null;
    const r = await sales.api.send('/purchase-managers', { base: server, token: S && S.session.server === server ? S.session.token : undefined });
    if (r.status === 401 || r.status === 403) throw new HttpError(403, 'The logins of the Procurement Portal are kept in the Sales Head CRM. Sign in to the Sales module as Sales Head first.');
    return sales.api.answer(r, 'GET', '/purchase-managers').map((u) => ({ _id: String(u.id || u._id), name: u.name, email: u.email, employeeId: u.employeeId || '', designation: u.designation || '', isActive: u.isActive !== false, role: ROLES[u.designation || 'Purchase Manager'] }));
  },
};

// ---- A forgotten password: the three steps of the portal's login page, with its own answers ----
const step = async (path, body) => api.answer(await api.send(path, { method: 'POST', body, safe: true }), 'POST', path);
const forgot = {
  // A portal that is not set up for production answers with the code itself, and its page shows it.
  send: async (b) => { const r = await step('/auth/forgot-password', { email: text(b.email) }); return r.devOtp ? { devOtp: String(r.devOtp) } : {}; },
  verify: async (b) => { await step('/auth/verify-otp', { email: text(b.email), otp: text(b.otp) }); return {}; },
  reset: async (b) => { await step('/auth/reset-password', { email: text(b.email), otp: text(b.otp), newPassword: String(b.newPassword || '') }); return {}; },
};

const api = portalApi({ name: 'Procurement Portal', env: 'PROCUREMENT_API_URL', code: 'PROCUREMENT_LOGIN', records: 'the Procurement Portal' });
module.exports = {
  id: 'procurement', name: 'Procurement Portal', forgot, api, models, router, staff, notifications, configured: () => api.configured(),
  // The portal refuses the login when the role chosen on its login page is not the account's.
  async login(b) {
    const r = await api.send('/auth/login', { method: 'POST', body: { email: text(b.userId), password: String(b.password), ...(text(b.designation) ? { designation: text(b.designation) } : {}) }, safe: true });
    return { token: (r.json || {}).token, r };
  },
  who: ({ user }) => ({ id: String(user.id || user._id), name: user.name, email: user.email, employeeId: user.employeeId, role: user.isActive === false ? null : ROLES[user.designation || 'Purchase Manager'] }),
};
