// The Sales module on the records of the original Sales portals: the Coordinator, Manager and
// Sales Head CRMs (three servers on the same records) and the Sales Portal, which holds the
// handovers to Execution and Procurement and has login accounts of its own.
const express = require('express');
const portalApi = require('../lib/portalApi');
const { handle, HttpError } = require('../lib/crud');
const { num, inr } = require('../lib/money');
const { ymd } = require('../lib/dates');
const { shareFile } = require('../lib/storage');
const { LEAD_STATUS, STAGES, APPT_STATUS, stageOf, isUnassigned } = require('../lib/salesRules');
const { link, linkFor, within, linked, asService, fileHeaders, sendFile } = require('./core');
const { remoteModel, after } = require('./remoteModel');
const { waiting, fileChanges, sendForm } = require('./files');
const { handoverOf } = require('./handover');

const enc = encodeURIComponent, text = (v) => String(v ?? '').trim(), FILES = '/sales/original', MB = 1048576;
const lower = (v) => text(v).toLowerCase(), title = (s) => lower(s).replace(/(^|[\s-])\w/g, (c) => c.toUpperCase());
const digits = (v) => text(v).replace(/\D/g, '');
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

// ---- The servers ----
const HEAD = 'SALES_HEAD_API_URL', COORD = 'SALES_COORDINATOR_API_URL';
const SERVERS = { 'Sales Coordinator': COORD, 'Sales Manager': 'SALES_MANAGER_API_URL', 'Sales Head': HEAD };
// Each person uses the server of their own role. Two kinds of record go through the server whose
// data model keeps all their fields: the others drop the lead of an opportunity, or the reason,
// type and attachments of a quotation.
const keeper = (path) => (path.startsWith('/pipeline') ? COORD : path.startsWith('/quotations') ? HEAD : undefined);
const isManager = (L) => L.session.role === 'Sales Manager';
const list = (L, kind) => L.get(`/${kind}`, keeper(`/${kind}`));
const save = (L, method, path, body) => L.write(method, path, body, keeper(path));

// ---- Words: the originals spell these in several ways ----
const STATUS = { 'NEW LEAD': 'New Lead', HOT: 'Hot', WARM: 'Warm', COLD: 'Cold', 'APPT FIXED': 'Appointment Fixed', 'QUOTATION SEND': 'Quotation Send', NEGOTIATION: 'Negotiation', 'ORDER CONFIRMED': 'Order Confirmed', 'PAYMENT COLLECTION': 'Payment Collection', COMPLETED: 'Completed', JUNK: 'Junk', LOST: 'Lost' };
function statusOf(s) {
  const x = lower(s);
  if (LEAD_STATUS.includes(x.toUpperCase())) return x.toUpperCase();
  return [['hot', 'HOT'], ['warm', 'WARM'], ['cold', 'COLD'], ['junk', 'JUNK'], ['lost', 'LOST'], ['app', 'APPT FIXED'], ['quotation', 'QUOTATION SEND'], ['qutation', 'QUOTATION SEND'], ['negot', 'NEGOTIATION'], ['payment', 'PAYMENT COLLECTION'], ['complet', 'COMPLETED'], ['order', 'ORDER CONFIRMED']].find(([k]) => x.includes(k))?.[1] || 'NEW LEAD';
}
const SOURCE = { linkedin: 'LINKEDIN LEADS', meta: 'META LEADS', 'meta ads': 'META LEADS', google: 'GOOGLE ADS', 'google leads': 'GOOGLE ADS', organic: 'ORGANIC LEADS' };
const SOURCE_NAMES = { 'LINKEDIN LEADS': 'LinkedIn Leads', WHATSAPP: 'WhatsApp' };
const sourceOf = (s) => SOURCE[lower(s)] || text(s).toUpperCase();
const toSource = (s) => SOURCE_NAMES[s] || title(s);

// Dates and times: "Jan 5, 2026", "05-01-2026, 04:30 PM", "2026-01-05T16:30", "04:30 PM".
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'], two = (n) => String(n).padStart(2, '0');
function dayOf(v) {
  const s = text(v); let m;
  if ((m = /^(\d{4}-\d{2}-\d{2})/.exec(s))) return m[1];
  if ((m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(s))) return `${m[3]}-${two(m[2])}-${two(m[1])}`;
  if ((m = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/.exec(s)) && MONTHS.includes(lower(m[1]))) return `${m[3]}-${two(MONTHS.indexOf(lower(m[1])) + 1)}-${two(m[2])}`;
  if ((m = /^(\d{1,2}) ([A-Za-z]{3})[a-z]*,? (\d{4})/.exec(s)) && MONTHS.includes(lower(m[2]))) return `${m[3]}-${two(MONTHS.indexOf(lower(m[2])) + 1)}-${two(m[1])}`;
  return '';
}
const time24 = (v) => { const m = /(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)?/i.exec(text(v)); return m ? `${two(m[3] ? (Number(m[1]) % 12) + (/p/i.test(m[3]) ? 12 : 0) : m[1])}:${m[2]}` : ''; };
const time12 = (v) => { const t = time24(v); if (!t) return ''; const h = Number(t.slice(0, 2)); return `${two(h % 12 || 12)}:${t.slice(3)} ${h < 12 ? 'AM' : 'PM'}`; };
const followOf = (v) => { const d = dayOf(v), t = d && time24(text(v).replace(/^\S*?(?=T\d|,|\s)/, '')); return d ? d + (t ? `T${t}` : '') : ''; };
const longDate = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''); return m ? `${title(MONTHS[m[2] - 1])} ${Number(m[3])}, ${m[1]}` : v; };

// ---- People ----
// Records name a manager, mostly by name, sometimes by email or employee number.
async function names(L) {
  const by = new Map([[lower(L.session.email), L.session.name], [lower(L.session.employeeId), L.session.name], [lower(L.session.name), L.session.name]]);
  for (const m of await L.get('/auth/managers', HEAD)) for (const k of [m.name, m.email, m.employeeId]) if (text(k) && !by.has(lower(k))) by.set(lower(k), m.name);
  by.delete('');
  return (v) => (isUnassigned(v) ? '' : by.get(lower(v)) || text(v));
}

// ---- Files ----
// Attachments of a lead or order are links, in the originals too: theirs are at a file service,
// Master CRM's at an address that cannot be guessed, so both sides can open them.
const attachmentOf = (f, i) => (f && typeof f === 'object' ? { id: f.id || `link-${i}-${f.publicId || f.name}`, name: f.name || 'File', type: f.type || '', size: f.size || 0, ...(/^https:\/\//.test(f.url || '') || (f.id && f.url) ? { url: f.url } : {}) } : { id: `name-${i}`, name: String(f), size: 0 });
async function toAttachments(L, now, next) {
  const { added } = fileChanges((now || []).map(attachmentOf), next), fresh = new Set(added.map((f) => f.id));
  const kept = (now || []).filter((f, i) => next.some((n) => n.id === attachmentOf(f, i).id));
  const out = [];
  for (const f of next.filter((x) => fresh.has(x.id))) { const w = await waiting(L, f); out.push({ id: w.id, name: w.name, type: w.type, size: w.size, url: await shareFile(w.id, L.req), uploadedBy: L.session.name, uploadedAt: new Date().toISOString() }); }
  return [...kept, ...out];
}
// Pictures and PDFs are kept inside the record itself, as base64.
async function dataUrl(L, ref, { max, only, what }) {
  const f = await waiting(L, ref);
  if (only && !only.test(f.type)) throw new HttpError(415, `“${f.name}” is not ${what}.`);
  if (f.size > max * MB) throw new HttpError(413, `“${f.name}” is larger than ${max} MB, the most the Sales portals can keep here.`);
  return { data: `data:${f.type};base64,${await f.base64()}`, name: f.name, done: f.done };
}
function sendData(res, value, name) {
  const m = /^data:([^;,]*)[^,]*;base64,(.+)$/s.exec(value || '');
  if (!m) throw new HttpError(404, `The Sales portals hold only the name of this file, not the file itself.`);
  const bytes = Buffer.from(m[2], 'base64'), type = m[1] || 'application/octet-stream';
  fileHeaders(res, { name: name || `picture.${(type.split('/')[1] || 'jpg').replace('jpeg', 'jpg')}`, type, size: bytes.length });
  res.end(bytes);
}

// ---- Leads ----
// The history of a lead has no field for the person, so the line itself says who and where.
const BY = / \(by (.+), Master CRM\)$/;
const historyOf = (h) => { const m = BY.exec(h.message || h.event || ''); return { timestamp: h.timestamp || h.date || '', message: text(h.message || h.event).replace(BY, ''), remark: h.remark || h.meetingRemarks || '', by: m ? m[1] : h.user || '' }; };
const toHistory = (h) => ({ timestamp: h.timestamp, message: `${h.message}${h.by ? ` (by ${h.by}, Master CRM)` : ''}`, remark: h.remark || '' });
const isMoney = (v) => /^[₹\s]*(rs\.?\s*)?[\d,]+(\.\d+)?\s*(\/-)?$/i.test(text(v)), money = (v) => (isMoney(v) && num(v) ? String(num(v)) : '');
const leadOf = (who) => (l) => ({
  ...pick(l, ['priority', 'city', 'area', 'designReq', 'notes', 'notesAt', 'notesBy', 'designDetails', 'wizard', 'campaign', 'platform', 'adSet', 'adName', 'createdBy', 'createdAt', 'updatedAt']),
  _id: l._id, id: l.id, date: dayOf(l.date) || text(l.date), name: l.name || l.clientName || '', company: l.company || '', phone: l.phone || '', email: l.email || '',
  location: l.location || l.appointmentLocation || '', source: sourceOf(l.source), services: l.services || l.projectType || l.service || '', workType: l.workType || '', projectType: (l.wizard || {}).projectType || '',
  status: statusOf(l.status), manager: who(l.manager) || 'Unassigned', followUp: followOf(l.followUp), followUpDone: !!l.followUpDone, expectedStart: l.timeline || l.expectedTimeline || '',
  projectValue: money(l.projectValue) || money(l.budget), budget: isMoney(l.budget) ? (l.wizard || {}).budget || '' : l.budget || '',
  attachments: (l.attachments || []).map(attachmentOf), history: (l.history || []).map(historyOf),
});
async function toLead(L, b, l = {}) {
  const o = pick(b, ['name', 'company', 'phone', 'email', 'location', 'workType', 'followUp', 'followUpDone', 'priority', 'notes', 'notesAt', 'notesBy', 'city', 'area', 'designReq', 'designDetails', 'timeline', 'campaign', 'platform', 'adSet', 'adName', 'sourceLeadId', 'createdBy']);
  if ('date' in b) o.date = longDate(b.date);
  if ('source' in b) o.source = toSource(b.source);
  if ('services' in b) Object.assign(o, { services: b.services, projectType: b.services });
  if ('status' in b) o.status = STATUS[b.status] || b.status;
  if ('manager' in b) Object.assign(o, { manager: b.manager || 'Unassigned', ...(l.assignedTo ? { assignedTo: b.manager } : {}) });
  if ('expectedStart' in b) o.timeline = b.expectedStart;
  if ('followUpDone' in b) o.followUpCompletedAt = b.followUpDone ? new Date().toISOString() : '';
  if ('attachments' in b) o.attachments = await toAttachments(L, l.attachments, b.attachments || []);
  if ('wizard' in b) {
    o.wizard = { ...b.wizard, ...('budget' in b ? { budget: b.budget } : {}) };
    // The PDF chosen in the lead form is attached to the quotation later on.
    const f = o.wizard.quotationFile;
    if (f && f.id) await shareFile(f.id, L.req);
  }
  // The originals work out the opportunity from `budget`, so the value goes into both.
  if ('projectValue' in b) { o.projectValue = b.projectValue; if (b.projectValue || isMoney(l.budget)) o.budget = b.projectValue; }
  if (b.budget && !o.budget && !isMoney(l.budget)) o.budget = b.budget;
  return o;
}
const rawLead = (L, id) => L.get(`/leads/${enc(id)}`);

// ---- Appointments and visits ----
const apptOf = (who, leads) => (a) => {
  const [from, to] = text(a.time).split(' - '), lead = leads.get(a.leadId) || {}, type = a.type === 'Visits' || /visit/i.test(a.visitType || a.type || '') ? 'Site Visit' : 'Appointment', manager = who(a.manager);
  const status = a.status === 'Cancelled' || a.cancelledAt ? 'Cancelled' : a.progressStatus === 'completed' || a.status === 'Completed' ? 'Completed' : a.progressStatus === 'started' || a.status === 'Started' ? 'Started' : a.status === 'Waiting' && manager ? 'Assigned' : APPT_STATUS.includes(a.status) ? a.status : manager ? 'Assigned' : 'Waiting';
  const picture = (k, name) => (typeof a[k] === 'string' && a[k] ? { id: `${a._id}-${k}-${a[k].length}`, name, ...(/^https:/.test(a[k]) ? { url: a[k] } : { path: `${FILES}/appointments/${enc(a._id)}/${k}` }) } : null);
  return {
    ...pick(a, ['title', 'leadId', 'phone', 'location', 'startedAt', 'completedAt', 'cancelledAt', 'rescheduledAt', 'rescheduledBy', 'rescheduleStatus', 'createdBy', 'createdAt', 'updatedAt']),
    _id: String(a._id), leadId: a.leadId || '', customer: a.client || a.customer || a.customerName || lead.name || text(a.title).replace(/^.*? - /, ''), date: dayOf(a.date) || text(a.date), timeStart: time24(a.timeStart || from), timeEnd: time24(a.timeEnd || to), manager, type, status,
    startTime: time24(a.startTime), googleLocation: a.googleLocation || '', completedBy: who(a.completedBy), cancelledBy: a.cancelledBy || '', outcome: a.meetingRemarks || '', measurement: a.measurementNote || '', designRequest: a.designRequest || '',
    siteImage: picture('siteImage', 'Site image'), measurementImage: picture('measurementImage', 'Measurement image'), rescheduleHistory: a.rescheduleHistory || [],
  };
};
const PROGRESS = { Started: 'started', Completed: 'completed' };
async function toAppt(L, b, a = {}) {
  const o = pick(b, ['title', 'leadId', 'manager', 'phone', 'location', 'date', 'startedAt', 'googleLocation', 'completedAt', 'completedBy', 'cancelledAt', 'cancelledBy', 'rescheduledAt', 'rescheduledBy', 'rescheduleStatus', 'designRequest', 'createdBy']), files = [];
  if ('customer' in b) o.client = b.customer;
  if ('type' in b) Object.assign(o, b.type === 'Site Visit' ? { type: 'Visits', visitType: 'Site Visit' } : { type: 'Appointment', visitType: 'Meeting' });
  if ('timeStart' in b || 'timeEnd' in b) { const s = time12(b.timeStart ?? a.timeStart), e = time12(b.timeEnd ?? a.timeEnd); Object.assign(o, { timeStart: s, timeEnd: e, time: [s, e].filter(Boolean).join(' - ') }); }
  if ('startTime' in b) o.startTime = time12(b.startTime);
  if ('status' in b) Object.assign(o, { status: b.status, progressStatus: PROGRESS[b.status] || 'not_started', ...(b.status === 'Started' ? { startedBy: L.session.name } : {}) });
  if ('outcome' in b) o.meetingRemarks = b.outcome;
  if ('measurement' in b) o.measurementNote = b.measurement;
  if (b.rescheduleHistory) o.rescheduleHistory = b.rescheduleHistory.map((h, i) => ((a.rescheduleHistory || [])[i] ? h : { ...h, oldTime: h.oldTime.split(' - ').map(time12).join(' - '), newTime: h.newTime.split(' - ').map(time12).join(' - '), via: 'Master CRM' }));
  for (const k of ['siteImage', 'measurementImage']) if (b[k]) { const f = await dataUrl(L, b[k], { max: 8, only: /^image\//, what: 'a picture' }); o[k] = f.data; files.push(f); }
  return { o, files };
}
const done = (files) => Promise.all(files.map((f) => f.done()));

// ---- Quotations ----
const quoteOf = (who, leads) => (q) => {
  const lead = leads.get(q.leadId) || {}, approval = lower(q.approvalStatus);
  return {
    ...pick(q, ['quotationType', 'roofingType', 'description', 'gst', 'rejectionReason', 'reviewedAt', 'reviewedBy', 'createdBy', 'createdAt', 'updatedAt']),
    _id: q._id, id: q.id, leadId: q.leadId || '', client: q.client || lead.name || '', project: q.project || '', services: q.services || q.project || '', amount: String(num(q.amount) || ''), priority: /high/i.test(q.priority) ? 'High' : /low/i.test(q.priority) ? 'Low' : 'Medium',
    manager: who(q.manager || lead.manager), approvalStatus: ['approved', 'rejected', 'changes requested'].includes(approval) ? title(approval) : 'Pending', quotationStatus: q.quotationStatus || 'In Preparation', revision: q.revision || 'Rev 0',
    fileName: q.fileName || null, file: q.fileName ? { id: `${q.id}:${q.fileName}`, name: q.fileName, type: 'application/pdf', path: `${FILES}/quotations/${enc(q.id)}` } : null, attachments: (q.attachments || []).map(attachmentOf),
  };
};
const rupees = (v) => (text(v) && num(v) ? inr(num(v)) : text(v));
async function toQuote(L, b, q = {}) {
  const o = pick(b, ['leadId', 'client', 'description', 'quotationType', 'roofingType', 'priority', 'manager', 'approvalStatus', 'quotationStatus', 'rejectionReason', 'reviewedAt', 'reviewedBy', 'revision', 'createdBy']), files = [];
  if ('services' in b || 'project' in b) Object.assign(o, { project: b.services || b.project, services: b.services || b.project });
  if ('amount' in b) o.amount = rupees(b.amount);
  if ('gst' in b) o.gst = rupees(b.gst);
  if ('attachments' in b) o.attachments = await toAttachments(L, q.attachments, b.attachments || []);
  if (b.file) { const f = await dataUrl(L, b.file, { max: 17, only: /pdf/, what: 'a PDF file' }); Object.assign(o, { fileName: f.name, fileData: f.data }); files.push(f); } else if ('file' in b) Object.assign(o, { fileName: null, fileData: null });
  return { o, files };
}
const fullQuote = (L, id) => L.get(`/quotations/${enc(id)}`, HEAD);

// ---- Order confirmations: `projects` there ----
const ORDER = { client: ['client', 'clientName'], type: ['type', 'projectType', 'typeOfProject'], location: ['location', 'projectLocation'], salesperson: ['salesperson', 'salespersonName'], contact: ['contactDetails'], billingName: ['billingName'], mobile: ['mobileNumber'], altMobile: ['altMobile'], siteAddress: ['siteAddress'], billingAddress: ['billingAddress'], gst: ['gstNumber'], emailWhatsapp: ['emailWhatsapp'], dateOfOrder: ['dateOfOrder'], proposalRef: ['proposalRefNo'], size: ['projectSize'], mapLink: ['mapLink'], length: ['length'], width: ['width'], unit: ['unit'], priority: ['priority'], design3d: ['design3D'], design2d: ['design2D'], transportClientScope: ['transportationScope'], scaffoldingClientScope: ['scaffoldingScope'], startDate: ['tentativeStartDate'], completionDate: ['tentativeCompletionDate'], leadTime: ['leadTimePromised'], siteEngineerVisit: ['siteEngineerVisit'], declaration: ['salespersonDeclaration'], signature: ['signature'], leadId: ['leadId'], createdBy: ['createdBy'], manager: ['manager'] };
const orderOf = (who, leads, sent) => (p) => {
  const o = Object.fromEntries(Object.entries(ORDER).map(([k, from]) => [k, from.map((f) => p[f]).find((v) => v !== undefined && v !== null && v !== '') ?? (/^design\d|Visit$|^declaration$/.test(k) ? false : '')])), lead = leads.get(o.leadId) || {}, h = sent.find((x) => x._id === p.handoverId);
  return { ...o, _id: p._id, id: p.id, value: num(p.quotedPrice ?? '') || num(p.value) || num(p.quote), status: p.status || 'Order Confirmed', salesperson: who(o.salesperson), manager: who(o.manager || lead.manager), paymentTerms: (p.paymentTerms || []).map((t) => ({ ...t, percentage: num(t.percentage), value: num(t.value) })), attachments: (p.attachments || []).map(attachmentOf), handoverId: p.handoverId || '', handoverRef: (h && h.ref) || p.handoverRef || '', handoverStatus: h ? h.status : '', createdAt: p.createdAt, updatedAt: p.updatedAt };
};
async function toOrder(L, b, p = {}) {
  const o = {};
  for (const [k, to] of Object.entries(ORDER)) if (k in b) for (const f of to) o[f] = b[k];
  if ('value' in b) Object.assign(o, { value: num(b.value), quotedPrice: String(num(b.value)) });
  if ('paymentTerms' in b) o.paymentTerms = b.paymentTerms.map((t) => ({ ...t, percentage: String(t.percentage) }));
  if ('attachments' in b) o.attachments = await toAttachments(L, p.attachments, b.attachments || []);
  return { ...o, ...pick(b, ['handoverId', 'handoverRef']) };
}

// ---- Payments ----
const BILLING = ['clientName', 'projectLocation', 'contactDetails', 'billingName', 'mobileNumber', 'altMobile', 'gstNumber', 'email', 'salesperson', 'siteAddress', 'billingAddress'];
const PAID = ['orderValue', 'amountCollected', 'pendingPayments', 'upcomingDues', 'overduePayments', 'invoiceValue'];
const payOf = (who, leads) => (p) => {
  const lead = leads.get(p.leadId) || {}, billing = Object.fromEntries(BILLING.filter((k) => text(p[k])).map((k) => [k, p[k]]));
  return {
    ...pick(p, ['method', 'transactionId', 'cashPaidBy', 'notes', 'reminderSentAt', 'createdBy', 'createdAt', 'updatedAt']), ...Object.fromEntries(PAID.map((k) => [k, num(p[k])])),
    _id: p._id, id: p.id, leadId: p.leadId || '', customer: p.customer || lead.name || '', dueDate: dayOf(p.dueDate), paymentDate: dayOf(p.paymentDate), manager: who(p.manager || lead.manager), status: p.status || '', log: p.log || [], ...(Object.keys(billing).length ? { billing } : {}),
    notesLog: (p.notesLog || []).map((n) => ({ at: n.timestamp || n.at || '', by: n.by || '', text: n.text || '' })),
    invoiceFile: p.invoiceFileName ? { id: `${p.id}:${p.invoiceFileName}`, name: p.invoiceFileName, path: `${FILES}/payments/${enc(p.id)}/invoice` } : null,
  };
};
async function toPay(L, b, p = {}) {
  const o = pick(b, ['id', 'leadId', 'customer', 'manager', 'method', 'transactionId', 'cashPaidBy', 'notes', 'dueDate', 'paymentDate', 'status', 'log', 'reminderSentAt', 'createdBy', ...PAID]), files = [], lines = [];
  if (b.billing) Object.assign(o, pick(b.billing, BILLING));
  if (b.notesLog) o.notesLog = b.notesLog.map((n) => ({ text: n.text, timestamp: n.at, by: n.by }));
  if (b.invoiceFile) { const f = await dataUrl(L, b.invoiceFile, { max: 17 }); Object.assign(o, { invoiceFileName: f.name, invoiceFileData: f.data }); files.push(f); } else if ('invoiceFile' in b) Object.assign(o, { invoiceFileName: '', invoiceFileData: '' });
  // The timeline that the originals show with a payment.
  for (const x of (b.log || []).slice((p.log || []).length)) lines.push(`${inr(x.amount)} received by ${x.by}, Master CRM`);
  if (b.reminderSentAt) lines.push(`Payment Reminder Sent by ${L.session.name}, Master CRM`);
  if (lines.length) o.timeline = [...(p.timeline || []), ...lines.map((label) => ({ label, date: new Date().toISOString() }))];
  return { o, files };
}

// ---- Opportunities ----
// Every lead with a value is an opportunity in the originals, whether or not one was stored.
// One lead may have several stored rows from earlier versions; the originals show the best one.
const opId = (leadId) => `OP-${digits(leadId) || leadId}`;
function opportunities(rows, leads, who) {
  const all = leads.map(leadOf(who)), byId = new Map(all.map((l) => [l.id, l])), byNumber = new Map(all.map((l) => [Number(digits(l.id)), l])), byName = new Map(all.map((l) => [lower(l.name), l]));
  const best = new Map(), alone = [], score = (e) => (e.stage && e.stage !== 'New' ? 2 : 0) + (e.followUp ? 1 : 0);
  for (const r of rows) {
    const l = byId.get(r.leadId) || byNumber.get(Number(digits(r.leadId || r.id))) || byName.get(lower(r.customer));
    if (!l) alone.push(r); else if (!best.has(l.id) || score(r) > score(best.get(l.id))) best.set(l.id, r);
  }
  const view = (r, l) => {
    const manager = who(r.manager || (l && l.manager));
    return { _id: r._id ? String(r._id) : `lead-${l.id}`, id: r.id || opId(l.id), stored: !!r._id, leadId: l ? l.id : r.leadId || '', customer: r.customer || (l && l.name) || '', company: r.company || (l && l.company) || '', service: r.service || (l && l.services) || '', stage: STAGES.includes(r.stage) ? r.stage : l ? stageOf(l.status) : stageOf(r.stage), assignedTo: who(r.assignedTo) || manager, manager, value: num(l && l.projectValue) || num(r.value), expectedClose: dayOf(r.expectedClose) || (l ? dayOf(l.followUp) : ''), followUp: dayOf(r.followUp) || (l ? dayOf(l.followUp) : ''), lastActivity: r.lastActivity || '', createdBy: r.createdBy || (l && l.createdBy) || '', createdAt: r.createdAt || (l && l.createdAt), updatedAt: r.updatedAt || (l && l.updatedAt) };
  };
  return [...all.filter((l) => l.status !== 'JUNK' && (num(l.projectValue) > 0)).map((l) => view(best.get(l.id) || {}, l)), ...alone.map((r) => view(r))];
}
const PIPE = ['id', 'leadId', 'customer', 'company', 'service', 'stage', 'assignedTo', 'expectedClose', 'value', 'lastActivity', 'followUp', 'manager'];

// ---- The models of the module ----
const context = async (L) => { const [who, leads] = await Promise.all([names(L), L.get('/leads')]); return { who, leads: new Map(leads.map((l) => [l.id, l])), rows: leads }; };
const rawOne = async (L, kind, id) => (await list(L, kind)).find((r) => String(r._id) === String(id) || r.id === id) || {};
const after1 = async (L, kind, id, view) => { const r = (await list(L, kind)).find((x) => x.id === id || String(x._id) === String(id)); if (!r) throw new HttpError(404, 'Record not found.'); return view(r); };

const models = {
  SalesLead: remoteModel({
    async list(L) { const { who, rows } = await context(L); return rows.map(leadOf(who)); },
    async create(L, d) { const l = await save(L, 'POST', '/leads', { ...await toLead(L, d), history: (d.history || []).map(toHistory) }); return leadOf(await names(L))(l); },
    async update(L, l, set) {
      const path = `/leads/${enc(l.id)}`;
      L.fresh();
      const now = await rawLead(L, l.id), body = await toLead(L, set, now);
      // New lines go after whatever has been added meanwhile, so nobody's line is lost.
      if (set.history) body.history = [...(now.history || []), ...set.history.slice(l.history.length).map(toHistory)];
      return leadOf(await names(L))(await save(L, 'PUT', path, body));
    },
    remove: (L, l) => save(L, 'DELETE', `/leads/${enc(l.id)}`),
    nextId: async () => '', // the portal gives the number
  }),
  SalesAppointment: remoteModel({
    async list(L) { const [{ who, leads }, rows] = await Promise.all([context(L), list(L, 'appointments')]); return rows.map(apptOf(who, leads)); },
    async create(L, d) { const { o, files } = await toAppt(L, d), a = await save(L, 'POST', '/appointments', { progressStatus: 'not_started', uistatus: 'confirmed', ...o }), c = await context(L); await done(files); return apptOf(c.who, c.leads)(a); },
    async update(L, a, set) { const { o, files } = await toAppt(L, set, a), r = await save(L, 'PUT', `/appointments/${enc(a._id)}`, o), c = await context(L); await done(files); return apptOf(c.who, c.leads)(r); },
    remove: (L, a) => save(L, 'DELETE', `/appointments/${enc(a._id)}`),
  }),
  SalesQuotation: remoteModel({
    async list(L) { const [{ who, leads }, rows] = await Promise.all([context(L), list(L, 'quotations')]); return rows.map(quoteOf(who, leads)); },
    async create(L, d) { const { o, files } = await toQuote(L, d), q = await save(L, 'POST', '/quotations', { ...o, id: d.id }), c = await context(L); await done(files); return quoteOf(c.who, c.leads)(q); },
    async update(L, q, set) { const { o, files } = await toQuote(L, set, await rawOne(L, 'quotations', q.id)), r = await save(L, 'PUT', `/quotations/${enc(q.id)}`, o), c = await context(L); await done(files); return quoteOf(c.who, c.leads)(r); },
    remove: (L, q) => save(L, 'DELETE', `/quotations/${enc(q.id)}`),
    nextId: async (L) => { L.fresh(); return after([{ id: 'QT-5000' }, ...(await list(L, 'quotations')).filter((q) => /^QT-\d{1,7}$/.test(q.id))], 'id', 'QT', 4); },
  }),
  SalesOrder: remoteModel({
    async list(L) { const [{ who, leads }, rows, sent] = await Promise.all([context(L), list(L, 'projects'), handovers(L)]); return rows.map(orderOf(who, leads, sent)); },
    async create(L, d) { const p = await save(L, 'POST', '/projects', { ...await toOrder(L, d), id: d.id, status: 'Confirmed' }), c = await context(L); return orderOf(c.who, c.leads, [])(p); },
    async update(L, o, set) { const p = await save(L, 'PUT', `/projects/${enc(o.id)}`, await toOrder(L, set, await rawOne(L, 'projects', o.id))), c = await context(L); return orderOf(c.who, c.leads, await handovers(L))(p); },
    remove: (L, o) => save(L, 'DELETE', `/projects/${enc(o.id)}`),
    nextId: async (L) => { L.fresh(); return after([{ id: 'PF-1000' }, ...await list(L, 'projects')], 'id', 'PF', 4); },
  }),
  SalesPayment: remoteModel({
    async list(L) { const [{ who, leads }, rows] = await Promise.all([context(L), list(L, 'payments')]); return rows.map(payOf(who, leads)); },
    async create(L, d) { const { o, files } = await toPay(L, d), p = await save(L, 'POST', '/payments', o), c = await context(L); await done(files); return payOf(c.who, c.leads)(p); },
    async update(L, p, set) { const { o, files } = await toPay(L, set, await rawOne(L, 'payments', p.id)), r = await save(L, 'PUT', `/payments/${enc(p.id)}`, o), c = await context(L); await done(files); return payOf(c.who, c.leads)(r); },
    remove: (L, p) => save(L, 'DELETE', `/payments/${enc(p.id)}`),
    nextId: async (L) => { L.fresh(); return after([{ id: 'INV-1023' }, ...(await list(L, 'payments')).filter((p) => /^INV-\d{1,7}$/.test(p.id))], 'id', 'INV', 4); },
  }),
  SalesPipeline: remoteModel({
    async list(L) { const [{ who, rows: leads }, rows] = await Promise.all([context(L), list(L, 'pipeline')]); return opportunities(rows, leads, who); },
    async create(L, d) { await save(L, 'POST', '/pipeline', pick({ ...d, id: d.leadId ? opId(d.leadId) : d.id }, PIPE)); const { who, rows } = await context(L); return opportunities(await list(L, 'pipeline'), rows, who).find((p) => (d.leadId ? p.leadId === d.leadId : p.id === d.id)); },
    async update(L, p, set) {
      const body = pick(set, PIPE);
      if (p.stored) await save(L, 'PUT', `/pipeline/${enc(p.id)}`, body); else await save(L, 'POST', '/pipeline', { ...pick(p, PIPE), ...body });
      // The value of an opportunity is the value of its lead.
      if (set.value !== undefined && p.leadId) await save(L, 'PUT', `/leads/${enc(p.leadId)}`, { projectValue: String(num(set.value)), budget: String(num(set.value)) });
      return { ...p, ...body };
    },
    async remove(L, p) {
      if (!p.stored) throw new HttpError(400, `This opportunity comes from the value of lead ${p.leadId}. Move the lead to Junk or clear its project value to take it out of the pipeline.`);
      await save(L, 'DELETE', `/pipeline/${enc(p.id)}`);
    },
    nextId: async (L) => { L.fresh(); return after([{ id: 'OP-1000' }, ...await list(L, 'pipeline')], 'id', 'OP', 4); },
  }),
};

// ---- Handovers: the Sales Portal, with its own sign-in ----
const portal = { id: 'handover', name: 'Sales Portal' };
const handoverLink = async (L) => (linked('handover') && L.req ? linkFor(L.req, 'handover') : null);
async function handovers(L) {
  const H = await handoverLink(L).catch(() => null);
  if (!H) return [];
  const r = await H.get('/handovers').catch(() => ({ handovers: [] }));
  return r.handovers.map((h) => ({ _id: String(h.id || h._id), ref: h.ref || '', status: h.status }));
}
const bodyOf = (o) => ({
  details: { leadId: o.leadId, clientName: o.client, projectLocation: o.location, contactDetails: o.contact, billingName: o.billingName, mobileNumber: o.mobile, alternateMobile: o.altMobile, siteAddress: o.siteAddress, billingAddress: o.billingAddress, gstNumber: o.gst, emailWhatsapp: o.emailWhatsapp, salespersonName: o.salesperson, dateOfOrder: o.dateOfOrder, proposalRefNo: o.proposalRef, mapLink: o.mapLink },
  scope: { typeOfProject: o.type, projectSizeArea: o.size, length: num(o.length), width: num(o.width), unit: o.unit || 'ft', design3D: !!o.design3d, design2D: !!o.design2d, transportationClientScope: o.transportClientScope || 'No', scaffoldingClientScope: o.scaffoldingClientScope || 'No' },
  timeline: { tentativeStartDate: o.startDate, tentativeCompletionDate: o.completionDate, leadTimePromised: o.leadTime }, pricing: { quotedPrice: num(o.value), milestones: (o.paymentTerms || []).map((t) => ({ term: t.term, percentage: num(t.percentage), value: num(t.value) })) },
  siteVisitCompleted: !!o.siteEngineerVisit, declarationAccepted: !!o.declaration, priority: o.priority || 'Medium',
});
const alike = (a, b) => text(a).toLowerCase().replace(/\s+/g, ' ') === text(b).toLowerCase().replace(/\s+/g, ' ');
const OPEN = ['Draft', 'Changes Requested', 'Submitted', 'Under Review'];
// The files of the order that its handover does not have yet. Returns the names it did not take.
async function sendFiles(H, h, files, user, own) {
  const there = new Set((h.attachments || []).map((f) => `${f.filename}|${f.size}`)), left = [];
  for (const ref of files) {
    const f = await waiting({ user }, ref, true).catch(() => null);
    if (!f && !own) continue; // an older file that the Sales CRM keeps itself
    if (f && there.has(`${f.name}|${f.size}`)) continue;
    try {
      if (!f || f.size > 25 * MB) throw new HttpError(413, 'Too large');
      await sendForm(H, `/handovers/${enc(String(h.id || h._id))}/attachments`, 'files', [f]);
    } catch (e) { if (!e.status) throw e; left.push(`“${ref.name || 'a file'}”`); }
  }
  return left;
}
/**
 * Sends a confirmed order to Execution and Procurement through the Sales Portal, or brings its
 * handover up to date. A handover that someone already made there for the same lead is used, so
 * there are never two. Returns what the person has to know when it could not be sent.
 * `own` is given when Sales keeps its own records: { req, keep(handover, isNew) }. Its lead numbers
 * can repeat old ones of the Sales CRM, so the client and mobile number must be the same as well.
 */
async function sendOrder(o, own) {
  const L = link(), saved = `Order ${o.id} is saved, but it has not been sent to Execution and Procurement.`;
  try {
    const H = await (own ? linked('handover') && linkFor(own.req, 'handover') : handoverLink(L));
    if (!H) return `${saved} ${linked('handover') ? 'Handovers are made by the Sales Head in the Sales Portal: sign in to it here as well, or enter the handover there.' : 'Enter the handover in the Sales Portal, which is not connected to Master CRM yet.'}`;
    H.fresh();
    const { handovers: all } = await H.get('/handovers'), idOf = (h) => String(h.id || h._id);
    let h = all.find((x) => idOf(x) === o.handoverId) || all.find((x) => x.status !== 'Rejected' && (x.details || {}).leadId === o.leadId && o.leadId && (!own || (alike(x.clientName, o.client) && alike(x.details.mobileNumber, o.mobile))));
    if (h && h.status === 'Accepted') return h.procStatus === 'rejected' ? `Order ${o.id} is saved. Its handover ${h.ref} is already accepted by Execution, so the Sales Portal no longer changes it.` : null;
    if (H.session.role !== 'Sales Head') return h ? `Order ${o.id} is saved. Only the Sales Head can change its handover in the Sales Portal.` : `${saved} Only the Sales Head can create handovers in the Sales Portal.`;
    if (!h || h.status === 'Rejected') h = (await H.write('POST', '/handovers', bodyOf(o))).handover;
    else if (OPEN.includes(h.status)) h = (await H.write('PUT', `/handovers/${enc(idOf(h))}`, bodyOf(o))).handover;
    const left = await sendFiles(H, h, o.attachments || [], own ? own.req.user : L.user, !!own);
    if (['Draft', 'Changes Requested'].includes(h.status)) h = (await H.write('POST', `/handovers/${enc(idOf(h))}/submit`)).handover;
    if (own) await own.keep({ _id: idOf(h), ref: h.ref, status: h.status }, o.handoverId !== idOf(h));
    else if (o.handoverId !== idOf(h) || o.handoverRef !== h.ref) await save(L, 'PUT', `/projects/${enc(o.id)}`, { handoverId: idOf(h), handoverRef: h.ref });
    Object.assign(o, { handoverId: idOf(h), handoverRef: h.ref, handoverStatus: h.status });
    return left.length ? `Order ${o.id} is sent, but without ${left.join(', ')}. The Sales Portal accepts PDF, Excel, Word, PowerPoint and pictures up to 25 MB.` : null;
  } catch (e) {
    if (!e.status) throw e;
    return `${saved} ${e.message}`;
  }
}

// ---- Routes ----
const router = express.Router();
router.get('/original/quotations/:id', handle(async (req, res) => { const q = await mineOnly('SalesQuotation', { id: req.params.id }), full = await fullQuote(link(), q.id); sendData(res, full.fileData, full.fileName); }));
router.get('/original/payments/:id/invoice', handle(async (req, res) => {
  const p = await mineOnly('SalesPayment', { id: req.params.id }), L = link(), raw = await rawOne(L, 'payments', p.id);
  sendData(res, raw.invoiceFileData || (isManager(L) ? (await L.get(`/payments/${enc(p.id)}`)).invoiceFileData : ''), raw.invoiceFileName);
}));
router.get('/original/appointments/:id/:picture', handle(async (req, res) => {
  const k = ['siteImage', 'measurementImage'].find((x) => x === req.params.picture), a = await mineOnly('SalesAppointment', { _id: req.params.id });
  sendData(res, k && (await rawOne(link(), 'appointments', a._id))[k]);
}));
// A file is shown only with a record that this person may see.
async function mineOnly(model, filter) {
  const L = link(), d = await models[model].bound(L).findOne(isManager(L) ? { ...filter, manager: L.session.name } : filter);
  if (!d) throw new HttpError(404, 'Record not found.');
  return d;
}
router.get('/handovers', handle(async (req, res) => {
  const H = await handoverLink(link());
  res.json({ success: true, data: H ? (await H.get('/handovers')).handovers.map((h) => handoverOf(h, `${FILES}/handovers`)) : [], signedIn: !!H });
}));
router.get('/handovers/:id', handle(async (req, res) => {
  const H = await handoverLink(link());
  if (!H) throw new HttpError(403, 'Sign in to the Sales Portal to see handovers.');
  const { handover, activity } = await H.get(`/handovers/${enc(req.params.id)}`);
  res.json({ success: true, data: handoverOf({ ...handover, activity }, `${FILES}/handovers`) });
}));
router.post('/handovers/:id/comments', handle(async (req, res) => {
  const H = await handoverLink(link()), message = text((req.body || {}).text);
  if (!H) throw new HttpError(403, 'Sign in to the Sales Portal to write a comment.');
  if (!message) throw new HttpError(400, 'Write a comment first.');
  await H.write('POST', `/handovers/${enc(req.params.id)}/comments`, { message });
  const { handover, activity } = await H.get(`/handovers/${enc(req.params.id)}`);
  res.status(201).json({ success: true, data: handoverOf({ ...handover, activity }, `${FILES}/handovers`) });
}));
router.post('/handovers/:id/attachments', handle(async (req, res) => {
  const L = link(), H = await handoverLink(L);
  if (!H) throw new HttpError(403, 'Sign in to the Sales Portal to add files.');
  const f = await waiting(L, (req.body || {}).file);
  if (f.size > 25 * MB) throw new HttpError(413, `“${f.name}” is larger than 25 MB, the most the Sales Portal accepts.`);
  const r = await sendForm(H, `/handovers/${enc(req.params.id)}/attachments`, 'files', [f]);
  await f.done();
  res.status(201).json({ success: true, data: handoverOf(r.handover, `${FILES}/handovers`) });
}));
router.get('/original/handovers/:id/attachments/:file', handle(async (req, res) => {
  const H = await handoverLink(link());
  if (!H) throw new HttpError(403, 'Sign in to the Sales Portal to open this file.');
  await sendFile(res, `/handovers/${enc(req.params.id)}/attachments/${enc(req.params.file)}`, { L: H });
}));

// ---- Login accounts: the Sales Head manages them ----
const account = (u) => ({ _id: String(u.id), name: u.name, email: u.email, employeeId: u.employeeId || '', phone: '', designation: u.designation || '', isActive: u.isActive !== false, lastLoginAt: u.lastLoginAt || null, passwordSetAt: null, createdAt: null, role: u.role });
const team = {
  head: (L) => L.session.role === 'Sales Head',
  list: async (L) => (await L.get('/users', HEAD)).map(account),
  names: async (L) => { const m = (await L.get('/auth/managers', HEAD)).map((u) => ({ _id: `m-${u.email}`, name: u.name, role: 'Sales Manager', designation: u.designation, employeeId: u.employeeId, isActive: true })); return m.some((u) => u.name === L.session.name) || !isManager(L) ? m : [...m, { _id: L.session.id, name: L.session.name, role: L.session.role, isActive: true }]; },
  create: async (L, b) => account(await L.write('POST', '/users', { name: text(b.name), email: b.email, employeeId: b.employeeId, role: b.role, password: b.password, designation: text(b.designation) || 'Manager' })),
  async update(L, u, b) {
    if (b.role && b.role !== u.role) throw new HttpError(400, 'The Sales portals keep the role of an account. Create a new login for the other role.');
    return account(await L.write('PUT', `/users/${enc(u._id)}`, pick(b, ['name', 'email', 'employeeId', 'designation', 'isActive'])));
  },
  password: (L, u, newPassword) => L.write('PUT', `/users/${enc(u._id)}/password`, { newPassword }),
  remove: async () => { throw new HttpError(400, 'The Sales portals keep every account. Deactivate it instead.'); },
};

// ---- Notifications: the portals' own ----
const PLACE = { lead: 'lead-management', appointment: 'appointments', quotation: 'quotations', payment: 'payment-collection', project: 'order-confirmation', order: 'order-confirmation' };
const whose = (L) => (isManager(L) ? `?recipient=${enc(L.session.name)}` : '');
const notifications = {
  // Each server has the notifications of its own role, so an employee's come from theirs.
  list: async (L) => (await L.get(`/notifications${whose(L)}`, L.session.home).catch((e) => { throw e.status === 401 ? new HttpError(403, 'The Sales CRM shows these notifications only to the employee.') : e; })).notifications.map((n) => ({ _id: String(n._id), type: n.entityType || 'lead', title: n.title, message: n.message, link: `/sales/${PLACE[n.entityType] || 'notifications'}`, createdAt: n.eventAt || n.createdAt, isRead: !!n.isRead })),
  read: (L, id) => L.write('PATCH', `/notifications/${enc(id)}/read${whose(L)}`),
};

const api = portalApi({ name: 'Sales CRM', env: HEAD, code: 'SALES_LOGIN', records: 'the Sales CRM' });
const sales = {
  id: 'sales', name: 'Sales CRM', api, models, router, team, notifications, roles: Object.keys(SERVERS),
  configured: () => Object.values(SERVERS).every((s) => api.configured(s)),
  serverOf: (role) => SERVERS[role],
  // The token says which of the three servers it belongs to.
  parse(raw) { const [n, ...rest] = raw.split('|'), server = Object.values(SERVERS)[Number(n)]; if (!server || !rest.length) throw api.ended(); return { server, token: rest.join('|') }; },
  async login(b) {
    const server = SERVERS[b.role];
    if (!server) throw new HttpError(400, 'Choose your role: Sales Coordinator, Sales Manager or Sales Head.');
    const id = text(b.userId), r = await api.send('/auth/login', { method: 'POST', base: server, safe: true, body: { role: b.role, password: String(b.password), email: id, ...(b.role === 'Sales Manager' && text(b.designation) ? { designation: text(b.designation) } : {}) } }), token = (r.json || {}).token;
    return { token: token && `${Object.values(SERVERS).indexOf(server)}|${token}`, r };
  },
  who: ({ user }, session) => ({ id: String(user.id || user._id), name: user.name, email: user.email || '', employeeId: user.employeeId, role: SERVERS[user.role] === session.server ? user.role : null }),
};

const PORTAL_ROLES = { sales_head: 'Sales Head', sales_team: 'Sales Team' };
const handoverApi = portalApi({ name: 'Sales Portal', env: 'HANDOVER_API_URL', code: 'HANDOVER_LOGIN', records: 'the Sales Portal' });
const handover = {
  ...portal, api: handoverApi, roles: Object.values(PORTAL_ROLES), configured: () => handoverApi.configured(),
  async login(b) {
    const role = Object.keys(PORTAL_ROLES).find((k) => PORTAL_ROLES[k] === b.role);
    if (!role) throw new HttpError(400, 'Choose your role: Sales Head or Sales Team.');
    const r = await handoverApi.send('/auth/login', { method: 'POST', body: { username: text(b.userId), password: String(b.password), role }, safe: true });
    return { token: (r.json || {}).token, r };
  },
  // Only the comments: every decision is told by portals/ownSales.js, also to people without a login there.
  notifications: {
    async list(L) {
      const rows = ((await L.get('/notifications')).items || []).filter((n) => n.type === 'comment'), refOf = (n) => (/HO-[\w-]+/.exec(n.title) || [''])[0];
      const orders = rows.length ? await within(null, async () => require('../models/sales/Order').find({ handoverRef: { $in: rows.map(refOf) } })) : [];
      return rows.map((n) => { const o = orders.find((x) => x.handoverRef === refOf(n)); return { _id: String(n._id || n.id), type: 'project', title: n.title, message: n.message, link: `/sales/order-confirmation${o ? `?open=${enc(o.id)}` : ''}`, createdAt: n.createdAt, isRead: !!n.read }; });
    },
    read: (L, id) => L.write('POST', `/notifications/${enc(id)}/read`),
  },
  who: ({ user }) => ({ id: user.id || user._id, name: user.name, email: user.email || '', employeeId: user.employeeId, role: user.active === false ? null : PORTAL_ROLES[user.role] }),
};

// An enquiry that arrives by itself, without a person signed in.
const intake = (req) => asService('sales', { id: 'intake', name: 'Lead intake', role: 'Sales Coordinator', server: COORD }, req);

module.exports = { sales, handover, sendOrder, intake, dayOf, time24, time12, followOf, statusOf };
