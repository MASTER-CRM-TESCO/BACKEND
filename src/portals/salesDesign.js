// The third department of a confirmed Sales order: the Design Head. When the order has 2D or 3D
// design in its scope, a design request is raised for it, and what Design decides is written back
// on the order. In the original portals somebody had to raise that request by hand.
//
// While Design works on its original CRM the request goes through the Sales Portal, the way Sales
// raises one there. Otherwise it is one of Master CRM's own design requests.
const mongoose = require('mongoose');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { linked, link, linkFor, within } = require('./core');
const { requestOf } = require('./design');
const { waiting } = require('./files');
const { BUCKET, assertRoom, shareFile } = require('../lib/storage');
const { HttpError } = require('../lib/crud');
const { notify } = require('../lib/notify');
const { raise, tellHead, entry } = require('../lib/designRequests');
const Order = require('../models/sales/Order');
const Lead = require('../models/sales/Lead');
const DesignRequest = require('../models/design/DesignRequest');

const enc = encodeURIComponent, text = (v) => String(v ?? '').trim();
const alike = (a, b) => text(a).toLowerCase().replace(/\s+/g, ' ') === text(b).toLowerCase().replace(/\s+/g, ' ');
const ownSales = () => require('./ownSales');
const plain = (d) => (d && d.toObject ? d.toObject() : d);
const wanted = (o) => !!(o.design2d || o.design3d);
// The Sales Portal takes a file as text inside a request of at most 2 MB.
const MOST = 1400 * 1024;

// ---- What the Design Head gets ----
const TYPES = [[/peb|pre.?engineer/i, 'PEB'], [/mangalore|tile/i, 'Mangalore Tile Roofing'], [/glass/i, 'Glass Roofing'], [/tensile/i, 'Tensile'], [/resident|villa|house/i, 'Residential']];
const typeOf = (t) => (TYPES.find(([re]) => re.test(t || '')) || [0, 'Other'])[1];
const designOf = (o) => (o.design2d && o.design3d ? '2D + 3D' : o.design3d ? '3D Render' : '2D Drawing');
const SPEC = { plotLength: ['Plot length', 'ft'], plotWidth: ['Plot width', 'ft'], totalArea: ['Total area', 'sqft'], buildingLength: ['Building length', 'ft'], buildingWidth: ['Building width', 'ft'], buildingArea: ['Building area', 'sqft'], roofSlope: ['Roof slope'], structureGrade: ['Structure grade'], purlinType: ['Purlin type'], windSpeed: ['Wind speed', 'm/s'], snowLoad: ['Snow load', 'kN/m²'], sheetType: ['Roofing sheet type'], sheetThickness: ['Roofing sheet thickness'], wallCladding: ['Wall cladding'], gutterProvision: ['Gutter provision'], doorsWindows: ['Doors and windows'] };
// Prices and payment terms are left out: Design never got them.
function describe(o, lead, links) {
  const lines = [
    o.designNote, `Sales order ${o.id}, lead ${o.leadId || '-'}, proposal ${o.proposalRef || '-'}`, `Project: ${[o.type, o.size].filter(Boolean).join(', ')}`,
    o.length && o.width && `Length x width: ${o.length} x ${o.width} ${o.unit || 'ft'}`, `Site: ${o.siteAddress || o.location}`, o.mapLink && `Map: ${o.mapLink}`,
    (o.startDate || o.completionDate) && `Planned: ${o.startDate || '?'} to ${o.completionDate || '?'}`, `Site engineer visit: ${o.siteEngineerVisit ? 'completed' : 'not completed'}`, o.salesperson && `Salesperson: ${o.salesperson}`,
    ...Object.entries((lead && lead.designDetails) || {}).filter(([k, v]) => SPEC[k] && text(v)).map(([k, v]) => `${SPEC[k][0]}: ${[v, SPEC[k][1]].filter(Boolean).join(' ')}`),
    ...links.map((f) => `File ${f.name}: ${f.url}`),
  ];
  return lines.filter(Boolean).join('\n');
}
const bodyOf = (o, lead, links = []) => ({
  projectName: [o.client, o.type].filter(Boolean).join(' - '), projectType: typeOf(o.type), service: o.type || '', location: o.location || '', dueDate: o.designDue || '', priority: o.priority || 'Medium',
  description: describe(o, lead, links), handoverRef: o.handoverRef || '',
});

// ---- Sending it ----
// The files of the order that the request does not have yet. Returns the ones it did not take.
async function sendFiles(H, r, files, user) {
  const there = new Set((r.attachments || []).map((f) => f.name)), left = [];
  for (const ref of files.filter((f) => !there.has(f.name))) {
    try {
      const f = await waiting({ user }, ref, true);
      if (f.size > MOST) throw new HttpError(413, 'Too large');
      await H.write('POST', `/design-requests/${enc(r.id)}/attachments`, { name: f.name, type: f.type, size: f.size, dataBase64: await f.base64() });
    } catch (e) { if (!e.status) throw e; left.push(ref); }
  }
  return left;
}
const large = (f) => Number(f.size) > MOST;

/**
 * Raises the design request of an order, or adds new files to it. `changed` says that the order
 * itself was edited after the request was raised. Returns what the person has to know.
 * Called one at a time for each order (see ownSales.inTurn).
 */
async function send(id, req, { changed = false } = {}) {
  const o = await Order.findById(id).lean();
  if (!o || !wanted(o)) return null;
  const keep = (r) => Order.updateOne({ _id: o._id }, stateOf(r)), lead = o.leadId ? plain(await Lead.findOne({ id: o.leadId })) : null, files = o.attachments || [];
  if (!linked('design')) return sendHere(o, req, lead, changed);

  const not = `The design request of ${o.id} has not been sent to the Design Head.`;
  if (!linked('handover')) return `${not} Raise it in the Sales Portal, which is not connected to Master CRM yet.`;
  try {
    const H = await linkFor(req, 'handover');
    if (!H) return `${not} Sign in to the Sales Portal first.`;
    H.fresh();
    let r = o.designId ? await H.get(`/design-requests/${enc(o.designId)}`).then((x) => x.request, (e) => { if (e.status === 404) return null; throw e; }) : null;
    // A colleague's request is not shown to a member of the Sales Team, so it may well be there.
    if (o.designId && !r && H.session.role !== 'Sales Head') return null;
    if (!r) r = (await H.get('/design-requests')).requests.find((x) => x.salesProjectId === o.id && alike(x.customerName, o.client)) || null;
    const isNew = !r;
    if (isNew) {
      const links = [];
      for (const f of files.filter(large)) links.push({ name: f.name, url: await shareFile(f.id, req) });
      r = (await H.write('POST', '/design-requests', { ...bodyOf(o, lead, links), customerName: o.client, requirement: designOf(o), salesProjectId: o.id })).request;
      // Kept at once: if a file fails, a second click must not raise a second request.
      await keep(requestOf(r));
    }
    const left = (await sendFiles(H, r, files.filter((f) => !(isNew && large(f))), req.user)).filter((f) => !String(r.description || '').includes(`File ${f.name}: `));
    r = (await H.get(`/design-requests/${enc(r.id)}`)).request;
    await keep(requestOf(r));
    const said = [];
    if (left.length) said.push(`${r.id} is with the Design Head, but without ${left.map((f) => `“${f.name}”`).join(', ')}. Send ${left.length > 1 ? 'these files' : 'this file'} to the Design team yourself.`);
    if (changed && !isNew && !['Approved', 'Completed'].includes(requestOf(r).status)) said.push(`The Design Head already has ${r.id}. The Sales Portal cannot change it, so tell the Design team what is different.`);
    return said.join(' ') || null;
  } catch (e) {
    if (!e.status) throw e;
    return `${not} ${e.message}`;
  }
}
/**
 * The same for an order of the Sales CRM, when Sales works there. That CRM has no place for the
 * design request on an order, so it is found again by the order's number. `may` says that this is
 * the moment to raise one: older orders got theirs by hand, and must not get a second one.
 */
async function sendLinked(o, req, may) {
  if (!wanted(o) || !may) return null;
  const not = `The design request of ${o.id} has not been sent to the Design Head.`, b = req.body || {};
  const full = { ...o, designNote: text(b.designNote), designDue: text(b.designDue) };
  if (!linked('design')) {
    if (await DesignRequest.findOne({ projectId: o.id, source: 'sales' })) return null;
    await raise({ ...bodyOf(full, null), clientName: o.client, designType: designOf(o), leadId: o.leadId, attachments: o.attachments || [], requestFrom: 'Sales Team', projectId: o.id }, req.user, 'sales');
    return null;
  }
  if (!linked('handover')) return `${not} Raise it in the Sales Portal, which is not connected to Master CRM yet.`;
  try {
    const H = await linkFor(req, 'handover');
    if (!H) return `${not} Sign in to the Sales Portal and save the order again, or raise it there.`;
    H.fresh();
    // Also one that somebody raised by hand for the same client.
    if ((await H.get('/design-requests')).requests.some((x) => alike(x.customerName, o.client) && (!x.salesProjectId || x.salesProjectId === o.id))) return null;
    const lead = o.leadId ? plain(await Lead.findOne({ id: o.leadId })) : null, files = o.attachments || [], links = [];
    for (const f of files.filter(large)) links.push({ name: f.name, url: await shareFile(f.id, req) });
    const r = (await H.write('POST', '/design-requests', { ...bodyOf(full, lead, links), customerName: o.client, requirement: designOf(o), salesProjectId: o.id })).request;
    const left = await sendFiles(H, r, files.filter((f) => !large(f)), req.user);
    return left.length ? `${r.id} is with the Design Head, but without ${left.map((f) => `“${f.name}”`).join(', ')}. Send ${left.length > 1 ? 'these files' : 'this file'} to the Design team yourself.` : null;
  } catch (e) {
    if (!e.status) throw e;
    return `${not} ${e.message}`;
  }
}
// Design works in Master CRM itself.
async function sendHere(o, req, lead, changed) {
  const old = o.designId && plain(await DesignRequest.findOne({ id: o.designId }));
  const facts = { ...bodyOf(o, lead), clientName: o.client, designType: designOf(o), leadId: o.leadId, attachments: o.attachments || [] };
  if (!old) {
    const r = await raise({ ...facts, requestFrom: 'Sales Team', projectId: o.id }, req.user, 'sales');
    await Order.updateOne({ _id: o._id }, stateOf(r));
  } else if (changed && !['Approved', 'Completed'].includes(old.status)) {
    // The Design Head may have set another priority or date meanwhile.
    const { priority, dueDate, ...rest } = facts, have = new Set((old.attachments || []).map((f) => f.id));
    const doc = await DesignRequest.findOneAndUpdate({ id: old.id }, { ...rest, attachments: [...(old.attachments || []), ...facts.attachments.filter((f) => !have.has(f.id))], history: [...(old.history || []), entry(req.user.name, 'Order changed by Sales')] }, { new: true });
    tellHead(doc, 'Design request changed by Sales', `${doc.id} · ${doc.projectName}`);
  }
  return null;
}

// ---- What Design decides, written back on the order ----
const BACK = ['Rejected', 'Revision'];
function stateOf(r) {
  const said = [...(r.feedback || [])].reverse().find((f) => /reject|changes/i.test(f.action || ''));
  return {
    designId: r.id, designStatus: r.status, designReason: BACK.includes(r.status) && said ? said.text || '' : '', designer: r.assignedDesigner && r.assignedDesigner !== 'Unassigned' ? r.assignedDesigner : '', designBy: r.approvedBy || '',
    designFiles: r.status === 'Approved' || r.status === 'Completed' ? (r.approvedFiles || []).filter((f) => f.id).map((f) => ({ id: f.id, name: f.name, size: f.size, type: f.type || '' })) : [],
  };
}
const TITLE = { Approved: 'Design approved', Rejected: 'Design rejected, back with the designer', Revision: 'Design Head asked for changes' };
// The Design CRM keeps newer files where the Sales Portal cannot read them. So when someone who is
// signed in to Design reads an approved request, its files are put with the order here.
const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });
const drop = (files) => Promise.all((files || []).filter((f) => f.here).map((f) => bucket().delete(new mongoose.Types.ObjectId(f.here)).catch(() => {})));
const MAX = 100 * 1048576;
const bring = (orderId, L) => ownSales().inTurn(`files-${orderId}`, async () => {
  const o = await Order.findById(orderId).lean();
  for (const f of (o && o.designFiles) || []) {
    if (f.here) continue;
    const r = await L.raw(`/files/${enc(f.id)}`);
    if (!r.ok || !r.body || Number(r.headers.get('content-length')) > MAX) continue;
    await assertRoom(Number(r.headers.get('content-length')) || Number(f.size) || 0);
    const type = (r.headers.get('content-type') || 'application/octet-stream').split(';')[0], out = bucket().openUploadStream(f.name, { metadata: { module: 'design', type, uploadedByName: L.session.name } });
    await pipeline(Readable.fromWeb(r.body), out);
    const kept = await Order.updateOne({ _id: o._id, designFiles: { $elemMatch: { id: f.id, here: { $exists: false } } } }, { $set: { 'designFiles.$.here': String(out.id) } });
    if (!kept.modifiedCount) await bucket().delete(out.id); // approved anew meanwhile
  }
}).catch((e) => console.error('[design files]', e.message));

const same = (o, set) => Object.entries(set).every(([k, v]) => JSON.stringify(o[k] ?? (Array.isArray(v) ? [] : '')) === JSON.stringify(v));
function tell(o, title, message) {
  const n = { type: 'design', title, message: `${o.id} · ${o.client}: ${message}`, link: `/sales/order-confirmation?open=${enc(o.id)}` };
  notify('sales', { roles: ['Sales Head'], ...n });
  [...new Set([o.salesperson, o.manager].filter(Boolean))].forEach((userName) => notify('sales', { userName, ...n }));
}
// Called with design requests whenever somebody reads or decides them, in Sales or in Design.
async function note(rows) {
  const mine = rows.map(plain).filter((r) => r.source === 'sales');
  if (linked('sales') || !mine.length) return;
  const L = link() && link().id === 'design' ? link() : null;
  const later = [];
  await within(null, async () => {
    for (const o of await Order.find({ designId: { $in: mine.map((r) => r.id) } }).lean()) {
      const r = mine.find((x) => x.id === o.designId), set = stateOf(r), had = o.designFiles || [];
      set.designFiles = set.designFiles.map((f) => { const h = had.find((x) => x.id === f.id && x.here); return h ? { ...f, here: h.here } : f; });
      if (L && set.designFiles.some((f) => !f.here)) later.push(o._id);
      if (same(o, set)) continue;
      const news = TITLE[r.status] && (o.designStatus !== r.status || (BACK.includes(r.status) && (o.designReason || '') !== set.designReason));
      // Two people may read at the same moment; only one of them records the change and tells Sales.
      const done = await Order.findOneAndUpdate({ _id: o._id, designId: o.designId, designStatus: o.designStatus, designReason: o.designReason }, set);
      if (done) await drop(had.filter((f) => !set.designFiles.some((x) => x.here === f.here)));
      if (done && news) tell(o, TITLE[r.status], r.status === 'Approved' ? `${r.id}, ${set.designFiles.length} file(s) ready to open.` : `${r.id}${set.designReason ? `, ${set.designReason}` : ''}`);
    }
    for (const id of later) bring(id, L); // in the background: a drawing can be large
  });
}
// The record itself must never fail because of this.
const noted = (rows) => note(rows).catch((e) => console.error('[design request]', e.message));
// The Design Head deleted the request: the order can be sent again.
async function gone(id) {
  if (linked('sales')) return;
  await within(null, async () => {
    const o = await Order.findOneAndUpdate({ designId: id }, { designId: '', designStatus: 'Removed', designReason: '', designer: '', designFiles: [] });
    if (o) await drop(o.designFiles);
    if (o) tell(o, 'Design request deleted by Design', `${id} no longer exists. Send the order to Design again if a design is still needed.`);
  }).catch((e) => console.error('[design request]', e.message));
}

// Brings the orders up to date for whoever opens them.
async function refresh(req) {
  if (linked('sales')) return;
  const open = await Order.find({ designId: { $nin: ['', null] } }).lean();
  if (!open.length) return;
  if (!linked('design')) { await noted(await DesignRequest.find({ id: { $in: open.map((o) => o.designId) } })); return; }
  const H = linked('handover') ? await linkFor(req, 'handover').catch(() => null) : null;
  if (!H) return;
  const all = await H.get('/design-requests').then((x) => x.requests, () => null);
  if (!all) return;
  await noted(all.map((r) => requestOf(r)));
  if (H.session.role !== 'Sales Head') return;
  // The list ends at 500, so one that is missing is looked up before it counts as deleted.
  const there = new Set(all.map((r) => r.id));
  for (const o of open.filter((x) => !there.has(x.designId))) await H.get(`/design-requests/${enc(o.designId)}`).catch((e) => (e.status === 404 ? gone(o.designId) : null));
}

module.exports = { wanted, send, sendLinked, noted, gone, refresh, drop };
