const express = require('express');
const router = express.Router();
const { requireRole } = require('../../middleware/auth');
const Lead = require('../../models/sales/Lead');
const Appointment = require('../../models/sales/Appointment');
const Quotation = require('../../models/sales/Quotation');
const Order = require('../../models/sales/Order');
const Payment = require('../../models/sales/Payment');
const Pipeline = require('../../models/sales/Pipeline');
const { crud, handle, byId, HttpError } = require('../../lib/crud');
const { check, blank } = require('../../lib/validate');
const { only } = require('../../lib/access');
const Handover = require('../../models/execution/Handover');
const { sendHandover } = require('../../lib/execution');
const { sendOrder } = require('../../portals/sales');
const ownSales = require('../../portals/ownSales');
const salesDesign = require('../../portals/salesDesign');
const { handoverOf } = require('../../portals/handover');
const { waiting } = require('../../portals/files');
const { linked, linkFor, sendFile, fileHeaders } = require('../../portals/core');
const { pipeline } = require('stream/promises');
const ExecProject = require('../../models/execution/Project');
const DailyReport = require('../../models/execution/DailyReport');
const { notify } = require('../../lib/notify');
const { num, inr } = require('../../lib/money');
const { ymd, hm, stamp, daysBetween } = require('../../lib/dates');
const { LEAD_STATUS, STAGES, APPT_STATUS, stageOf, isUnassigned, movesOn } = require('../../lib/salesRules');

const DESIGN_REQ = ['2D Design', '3D Design', 'Both'];
const OFFICE = ['Sales Coordinator', 'Sales Head'];
const isManagerOnly = (user) => only(user, 'sales', 'Sales Manager', ...OFFICE);
// A Sales Manager works on their own records; Coordinator, Head and MD on everyone's.
const mine = (req) => (isManagerOnly(req.user) ? { manager: req.user.name } : {});
const mineOrders = (req) => (isManagerOnly(req.user) ? { $or: [{ salesperson: req.user.name }, { manager: req.user.name }] } : {});

router.get('/context', (req, res) =>
  res.json({ success: true, module: 'sales', roles: req.user.rolesIn('sales'), isSuperAdmin: req.user.isSuperAdmin }));
router.get('/health', (req, res) => res.json({ success: true, module: 'sales', status: 'ok' }));

// ---- shared steps ----
function tell(manager, type, title, message, link) {
  notify('sales', { type, title, message, link, roles: OFFICE, userName: isUnassigned(manager) ? '' : manager });
}

// Add a line to a lead's history, and optionally move the lead on to a later status.
async function onLead(leadId, req, message, status) {
  if (!leadId) return;
  const lead = await Lead.findOne({ id: leadId });
  if (!lead) return;
  const history = [...(lead.history || []), { timestamp: stamp(), message, by: req.user.name }];
  const set = { history };
  if (status && movesOn(lead.status, status)) {
    set.status = status;
    history.push({ timestamp: stamp(), message: `Status changed from ${lead.status} to ${status}`, by: req.user.name });
  }
  await Lead.findOneAndUpdate({ _id: lead._id }, set, { new: true });
  if (set.status) tell(lead.manager, 'lead', 'Lead Status Updated', `${lead.name} (${lead.id}) is now ${status}.`, '/sales/lead-management');
}

// The lead a record belongs to. A manager may only use their own leads.
async function leadFor(body, req, required) {
  if (blank(body.leadId)) {
    if (required) throw new HttpError(400, 'Lead ID is required.');
    return null;
  }
  const lead = await Lead.findOne({ $and: [{ id: body.leadId }, mine(req)] });
  if (!lead) throw new HttpError(400, `Lead ${body.leadId} was not found.`);
  return lead;
}

function ownIt(body, req) {
  if (!isManagerOnly(req.user)) return;
  if (!isUnassigned(body.manager) && body.manager !== req.user.name) throw new HttpError(403, 'You can only assign records to yourself.');
  body.manager = req.user.name;
}
function keepOwner(body, prev, req) {
  if (isManagerOnly(req.user) && 'manager' in body && body.manager !== prev.manager) throw new HttpError(403, 'Only the Sales Coordinator or Sales Head can reassign this record.');
}

// ---- Leads ----
// `old` is the lead before the change; a new lead has none.
async function syncPipeline(lead, statusChanged, old) {
  // A lead in Junk leaves the pipeline, as in the original portal.
  if (lead.status === 'JUNK') { await Pipeline.deleteOne({ leadId: lead.id }); return; }
  // A lead enters the pipeline with its first project value; what is there already follows every change.
  const value = num(lead.projectValue);
  if (value <= 0 && (!old || Order.remote)) return;
  const manager = isUnassigned(lead.manager) ? '' : lead.manager;
  const set = { customer: lead.name, company: lead.company, service: lead.services, ...(value > 0 || num(old.projectValue) > 0 ? { value } : {}), manager, assignedTo: manager, followUp: lead.followUp, lastActivity: stamp() };
  if (statusChanged) set.stage = stageOf(lead.status);
  if (await Pipeline.findOneAndUpdate({ leadId: lead.id }, set, { new: true }) || value <= 0) return;
  try { await Pipeline.create({ id: `OP-${lead.id.replace(/^\D+/, '')}`, leadId: lead.id, ...set, stage: stageOf(lead.status), createdBy: lead.createdBy }); } catch (e) { if (e.code !== 11000) throw e; }
}

function tidyLead(body) {
  if ('status' in body) { body.status = String(body.status || '').toUpperCase(); if (body.status === 'NEW' || !body.status) body.status = 'NEW LEAD'; }
  if ('manager' in body && isUnassigned(body.manager)) body.manager = 'Unassigned';
  if ('projectValue' in body && !blank(body.projectValue)) body.projectValue = String(num(body.projectValue));
}
// Leads nobody has taken yet. A manager sees them, but only the office can assign them.
const FREE = { manager: { $in: ['Unassigned', '', null] } };
router.get('/leads', (req, res, next) => (req.query.unassigned && isManagerOnly(req.user) ? handle(async () => {
  res.json({ success: true, data: await Lead.find({ $or: [mine(req), FREE] }).sort({ createdAt: -1 }).limit(5000) });
})(req, res) : next()));
crud(router, 'leads', Lead, {
  idPrefix: 'LD', idStart: 1700, scope: mine, locked: ['history', 'followUpDone', 'notesAt', 'notesBy'],
  labels: { name: 'Customer name', phone: 'Phone number', source: 'Lead source', services: 'Service' },
  rules: { name: ['required'], phone: ['required', 'phone'], email: ['email'], status: [LEAD_STATUS], projectValue: ['amount'], followUp: ['date'] },
  before: {
    create(body, req) {
      tidyLead(body);
      ownIt(body, req);
      if (!body.date) body.date = ymd();
      body.history = [{ timestamp: stamp(), message: `Lead created from ${body.source || 'manual entry'}`, by: req.user.name }];
    },
    update(body, prev, req) {
      tidyLead(body);
      keepOwner(body, prev, req);
      // Older records hold masked numbers or short dates; leave those alone unless they change.
      for (const k of ['phone', 'email', 'followUp']) if (body[k] === prev[k]) delete body[k];
      const add = (message, remark) => { body.history = [...(body.history || prev.history || []), { timestamp: stamp(), message, remark, by: req.user.name }]; };
      const remark = req.body.remark && String(req.body.remark).slice(0, 1000);
      if (body.status && body.status !== prev.status) add(`Status changed from ${prev.status} to ${body.status}`, remark);
      if (body.manager && body.manager !== prev.manager) add(`Assigned to ${body.manager}`);
      if (req.body.edited) add('Lead details updated via edit form');
      if ('notes' in body && (body.notes || '') !== (prev.notes || '')) { Object.assign(body, { notesAt: new Date().toISOString(), notesBy: req.user.name }); if (!req.body.edited) add('Remarks updated', body.notes); }
      if ('designReq' in body && (body.designReq || '') !== (prev.designReq || '')) add(`Design requirement set to ${body.designReq || 'none'}`);
      if (body.source && body.source !== prev.source && !req.body.edited) add(`Lead source changed to ${body.source}`);
      if (body.designDetails) add('Design requirement details saved');
      if ('followUp' in body && body.followUp) body.followUpDone = false;
    },
  },
  after: {
    async create(lead) {
      await syncPipeline(lead, true);
      tell(lead.manager, 'lead', isUnassigned(lead.manager) ? 'New Lead Received' : 'New Lead Assigned',
        `${lead.name} (${lead.id})${isUnassigned(lead.manager) ? ' is waiting for a manager' : ` is assigned to ${lead.manager}`}.`, '/sales/lead-management');
    },
    async update(lead, old) {
      await syncPipeline(lead, lead.status !== old.status, old);
      if (lead.manager !== old.manager && !isUnassigned(lead.manager)) {
        for (const M of [Appointment, Quotation, Payment, Order]) await M.updateMany({ leadId: lead.id }, { manager: lead.manager });
        tell(lead.manager, 'lead', 'Lead Assigned', `${lead.name} (${lead.id}) is assigned to ${lead.manager}.`, '/sales/lead-management');
      }
      if (lead.status !== old.status) tell(lead.manager, 'lead', 'Lead Status Updated', `${lead.name} (${lead.id}) is now ${lead.status}.`, '/sales/lead-management');
    },
    // A deleted lead leaves the pipeline too, so its value is no longer counted.
    remove: (lead) => (Order.remote ? null : Pipeline.findOneAndDelete({ leadId: lead.id })),
  },
});

// Log a follow-up: a remark, and either the next date and time or "no further follow-up".
router.post('/leads/:id/follow-up', handle(async (req, res) => {
  const lead = await Lead.findOne({ $and: [byId(req.params.id), mine(req)] });
  if (!lead) throw new HttpError(404, 'Record not found.');
  const { remark, next, none } = req.body || {};
  if (blank(remark)) throw new HttpError(400, 'Remark is required.');
  if (!none) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(next || '')) throw new HttpError(400, 'Choose the next follow-up date and time.');
    if (next.slice(0, 16) < `${ymd()}T${hm()}`) throw new HttpError(400, 'The next follow-up cannot be in the past.');
  }
  const message = none ? 'Follow-up done. No further follow-up needed.' : `Follow-up done. Next on ${next.slice(0, 10).split('-').reverse().join('-')} at ${next.slice(11, 16)}`;
  const doc = await Lead.findOneAndUpdate({ _id: lead._id }, {
    followUp: none ? lead.followUp || '' : next, followUpDone: !!none, history: [...(lead.history || []), { timestamp: stamp(), message, remark, by: req.user.name }],
  }, { new: true });
  await syncPipeline(doc, false, lead);
  res.json({ success: true, data: doc });
}));

// ---- Appointments and site visits ----
const dmy = (d) => String(d || '').split('-').reverse().join('-');
const when = (a) => `${dmy(a.date)}${a.timeStart ? `, ${a.timeStart}${a.timeEnd ? ` to ${a.timeEnd}` : ''}` : ''}`;
function checkTimes(a) {
  if (a.timeStart && a.timeEnd && a.timeEnd <= a.timeStart) throw new HttpError(400, 'End time must be after the start time.');
}
crud(router, 'appointments', Appointment, {
  idField: '_id', scope: mine,
  locked: ['startedAt', 'startTime', 'googleLocation', 'completedAt', 'completedBy', 'rescheduleStatus', 'cancelledAt', 'cancelledBy', 'rescheduledAt', 'rescheduledBy', 'rescheduleHistory'],
  rules: { customer: ['required'], date: ['required', 'date'], phone: ['required', 'phone'], location: ['required'], status: [APPT_STATUS], type: [['Appointment', 'Site Visit']] },
  before: {
    async create(body, req) {
      const lead = await leadFor(body, req);
      if (lead) {
        for (const [k, v] of Object.entries({ customer: lead.name, phone: lead.phone, location: lead.location })) if (blank(body[k])) body[k] = v;
        if (body.phone === lead.phone && /x/i.test(body.phone || '')) delete body.phone;
        if (isUnassigned(body.manager) && !isUnassigned(lead.manager)) body.manager = lead.manager;
      }
      ownIt(body, req);
      if (isUnassigned(body.manager)) body.manager = '';
      if (/visit/i.test(body.type || '')) body.type = 'Site Visit'; else body.type = 'Appointment';
      if (blank(body.title)) body.title = `${body.type} - ${body.customer || ''}`;
      body.status = body.manager ? 'Assigned' : 'Waiting';
      checkTimes(body);
    },
    update(body, prev, req) {
      keepOwner(body, prev, req);
      if ('status' in body && body.status !== prev.status) throw new HttpError(400, 'Use Start, Complete, Reschedule or Cancel to change the status.');
      if ('manager' in body && ['Waiting', 'Assigned', 'Upcoming'].includes(prev.status)) body.status = isUnassigned(body.manager) ? 'Waiting' : 'Assigned';
      if (body.phone === prev.phone) delete body.phone;
      checkTimes({ timeStart: body.timeStart ?? prev.timeStart, timeEnd: body.timeEnd ?? prev.timeEnd });
    },
  },
  after: {
    async create(a, req) {
      await onLead(a.leadId, req, `${a.type} scheduled for ${when(a)}${a.manager ? ` with ${a.manager}` : ''}`);
      tell(a.manager, 'appointment', `${a.type} Scheduled`, `${a.customer} on ${when(a)}${a.location ? ` at ${a.location}` : ''}.`, '/sales/appointments');
    },
    async update(a, old, req) {
      if (a.manager === old.manager || isUnassigned(a.manager)) return;
      await onLead(a.leadId, req, `${a.type} on ${when(a)} assigned to ${a.manager}`);
      tell(a.manager, 'appointment', `${a.type} Assigned`, `${a.customer || a.title} on ${when(a)}.`, '/sales/appointments');
    },
  },
});

const step = (path, fn) => router.post(`/appointments/:id/${path}`, handle(async (req, res) => {
  const a = await Appointment.findOne({ $and: [byId(req.params.id, '_id'), mine(req)] });
  if (!a) throw new HttpError(404, 'Record not found.');
  if (['Completed', 'Cancelled'].includes(a.status)) throw new HttpError(400, `This ${a.type.toLowerCase()} is already ${a.status.toLowerCase()}.`);
  const { set, message, title } = await fn(a, req.body || {}, req);
  const doc = await Appointment.findOneAndUpdate({ _id: a._id }, set, { new: true });
  await onLead(a.leadId, req, message);
  if (title) tell(a.manager, 'appointment', title, `${a.customer || a.title}: ${message}.`, '/sales/appointments');
  res.json({ success: true, data: doc });
}));
step('start', (a, b) => {
  if (a.status === 'Started') throw new HttpError(400, 'Already started.');
  if (!/^\d{2}:\d{2}$/.test(b.startTime || '')) throw new HttpError(400, 'Start time is required.');
  const place = String(b.googleLocation || a.location || '').slice(0, 1000);
  return { set: { status: 'Started', startedAt: new Date().toISOString(), startTime: b.startTime, googleLocation: place }, message: `${a.type} started at ${b.startTime}${place && place !== a.location ? `. Location: ${place}` : ''}` };
});
step('complete', (a, b, req) => {
  const set = { status: 'Completed', completedAt: new Date().toISOString(), completedBy: req.user.name, outcome: b.outcome || '', measurement: b.measurement || '', designRequest: b.designRequest || '' };
  const image = (f) => (f && f.id ? { id: String(f.id), name: String(f.name || '') } : undefined);
  if (image(b.siteImage)) set.siteImage = image(b.siteImage);
  if (image(b.measurementImage)) set.measurementImage = image(b.measurementImage);
  // A site visit cannot be ended without its measurement, remarks and site image.
  if (a.type === 'Site Visit') {
    if (blank(b.measurement)) throw new HttpError(400, 'Measurement note is required to end the visit.');
    if (!set.siteImage) throw new HttpError(400, 'Upload a site image to complete the visit.');
    if (blank(b.outcome)) throw new HttpError(400, 'Remarks are required to end the visit.');
  }
  const extra = [b.outcome, b.measurement && `Measurement: ${b.measurement} sq ft`, b.designRequest && b.designRequest !== 'None' && `Design request: ${b.designRequest}`].filter(Boolean).join('. ');
  return { set, message: `${a.type} completed${extra ? `. ${extra}` : ''}`, title: `${a.type} Completed` };
});
step('cancel', (a, b, req) => ({
  set: { status: 'Cancelled', cancelledAt: new Date().toISOString(), cancelledBy: req.user.name },
  message: `${a.type} on ${when(a)} cancelled${b.reason ? `: ${b.reason}` : ''}`, title: `${a.type} Cancelled`,
}));
step('reschedule', (a, b, req) => {
  const err = check(b, { date: ['required', 'date'], timeStart: ['required'], timeEnd: ['required'], reason: ['required'] }, { labels: { date: 'New date', timeStart: 'Start time', timeEnd: 'End time' } });
  if (err) throw new HttpError(400, err);
  if (b.date < ymd()) throw new HttpError(400, 'The new date cannot be in the past.');
  checkTimes(b);
  const at = new Date().toISOString();
  const entry = { oldDate: a.date, oldTime: [a.timeStart, a.timeEnd].filter(Boolean).join(' - '), newDate: b.date, newTime: `${b.timeStart} - ${b.timeEnd}`, reason: b.reason, by: req.user.name, at, ...(isManagerOnly(req.user) ? { asked: true } : {}) };
  return {
    set: { date: b.date, timeStart: b.timeStart, timeEnd: b.timeEnd, status: a.manager ? 'Assigned' : 'Waiting', rescheduledAt: at, rescheduleStatus: isManagerOnly(req.user) ? 'Pending' : '', rescheduledBy: req.user.name, rescheduleHistory: [...(a.rescheduleHistory || []), entry] },
    message: `${a.type} rescheduled from ${when(a)} to ${when(b)}. Reason: ${b.reason}`, title: `${a.type} Rescheduled`,
  };
});

// The answer is kept with every move the manager asked for since the last answer. Declined, the
// meeting goes back to where it was before the first of them, unless it has started or someone
// has set another date meanwhile.
function answered(a, status) {
  const moves = (a.rescheduleHistory || []).map((h) => ({ ...h })), last = moves.length - 1;
  if (last < 0) return {};
  let first = last;
  while (first > 0 && moves[first - 1].asked && !moves[first - 1].answer) first--;
  for (let i = first; i <= last; i++) moves[i].answer = status;
  const set = { rescheduleHistory: moves }, untouched = a.date === moves[last].newDate && `${a.timeStart} - ${a.timeEnd}` === moves[last].newTime;
  if (status === 'Declined' && untouched && ['Waiting', 'Assigned', 'Upcoming'].includes(a.status)) {
    const [timeStart = '', timeEnd = ''] = String(moves[first].oldTime || '').split(' - ');
    Object.assign(set, { date: moves[first].oldDate, timeStart, timeEnd });
  }
  return set;
}
// A manager's reschedule waits for the coordinator or head to accept or decline it.
router.post('/appointments/:id/reschedule-decision', requireRole('sales', ...OFFICE), handle(async (req, res) => {
  const a = await Appointment.findOne(byId(req.params.id, '_id'));
  if (!a) throw new HttpError(404, 'Record not found.');
  if (a.rescheduleStatus !== 'Pending') throw new HttpError(400, 'There is no reschedule request to answer.');
  const status = { accept: 'Accepted', decline: 'Declined' }[(req.body || {}).decision];
  if (!status) throw new HttpError(400, 'Choose accept or decline.');
  const set = { rescheduleStatus: status };
  if (!Order.remote) Object.assign(set, answered(a, status));
  const doc = await Appointment.findOneAndUpdate({ _id: a._id }, set, { new: true });
  const back = set.date ? `. It stays on ${when(doc)}` : '';
  await onLead(a.leadId, req, `Reschedule ${status.toLowerCase()} for "${a.title}" (${when(a)})${back}`);
  tell(a.manager, 'appointment', `Reschedule ${status}`, `${a.customer || a.title} on ${when(a)}: ${status.toLowerCase()} by ${req.user.name}${back}.`, '/sales/appointments');
  res.json({ success: true, data: doc });
}));

// ---- Quotations ----
const setFile = (body) => {
  if (!('file' in body)) return;
  if (body.file && !/\.pdf$/i.test(body.file.name || '')) throw new HttpError(400, 'The quotation must be a PDF file.');
  body.fileName = body.file ? body.file.name : null;
  body.quotationStatus = body.file ? 'Prepared' : 'In Preparation';
};
crud(router, 'quotations', Quotation, {
  idPrefix: 'QT', idStart: 5000, scope: mine,
  locked: ['approvalStatus', 'rejectionReason', 'reviewedAt', 'reviewedBy', 'fileName', 'fileData'],
  labels: { client: 'Client name', amount: 'Project value' },
  rules: { client: ['required'], amount: ['required', 'positive'], priority: [['Low', 'Medium', 'High']], quotationStatus: [['In Preparation', 'Prepared', 'Sent']] },
  before: {
    async create(body, req) {
      const lead = await leadFor(body, req, true);
      if (blank(body.client)) body.client = lead.name;
      if (blank(body.services)) body.services = lead.services;
      body.manager = isUnassigned(lead.manager) ? '' : lead.manager;
      if (blank(body.project)) body.project = body.services;
      if (blank(body.description)) body.description = [body.services, body.client].filter(Boolean).join(' - ');
      if (!blank(body.amount)) body.amount = String(num(body.amount));
      Object.assign(body, { quotationStatus: 'In Preparation', approvalStatus: 'Pending' });
      setFile(body);
    },
    update(body, prev) {
      if (prev.approvalStatus === 'Approved') throw new HttpError(400, 'This quotation is approved and locked.');
      if ('amount' in body && !blank(body.amount)) body.amount = String(num(body.amount));
      delete body.leadId; delete body.manager;
      if (['Prepared', 'Sent'].includes(body.quotationStatus) && !('file' in body ? body.file : prev.file || prev.fileName)) throw new HttpError(400, 'Upload the quotation PDF first.');
      setFile(body);
      // A new file after a review starts a new revision and goes back to the Sales Head.
      if (body.file && prev.approvalStatus !== 'Pending') {
        Object.assign(body, { approvalStatus: 'Pending', rejectionReason: '', reviewedAt: '', reviewedBy: '', revision: `Rev ${(Number(String(prev.revision).replace(/\D/g, '')) || 0) + 1}` });
      }
    },
    remove(doc, req) {
      if (doc.approvalStatus === 'Approved' && isManagerOnly(req.user)) throw new HttpError(403, 'An approved quotation can only be deleted by the Sales Coordinator or Sales Head.');
    },
  },
  after: {
    async create(q, req) {
      await onLead(q.leadId, req, `Quotation ${q.id} ${q.file ? 'uploaded' : 'requested'} for ${inr(q.amount)}`);
      tell(q.manager, 'quotation', q.file ? 'Quotation Uploaded' : 'Quotation Requested', `${q.client} (${q.id}), ${inr(q.amount)}.`, '/sales/quotations');
    },
    async update(q, old, req) {
      const sent = (req.body || {}).file;
      if (q.file && (Order.remote ? sent && sent.id !== (old.file || {}).id : !old.file || old.file.id !== q.file.id)) {
        await onLead(q.leadId, req, `Quotation ${q.id} uploaded (${q.file.name})`);
        tell(q.manager, 'quotation', 'Quotation Uploaded', `${q.client} (${q.id}) is ready for approval.`, '/sales/quotations');
      }
    },
  },
});

const headOnly = requireRole('sales', 'Sales Head');
router.get('/approvals', headOnly, handle(async (req, res) => {
  const items = await Quotation.find({ quotationStatus: { $in: ['Prepared', 'Sent'] } }).sort({ createdAt: -1 }).limit(5000);
  res.json({ success: true, data: items });
}));
router.post('/approvals/:id', headOnly, handle(async (req, res) => {
  const { decision, reason } = req.body || {};
  if (!['Approved', 'Rejected', 'Changes Requested'].includes(decision)) throw new HttpError(400, 'Choose Approved, Rejected or Changes Requested.');
  const q = await Quotation.findOne(byId(req.params.id));
  if (!q) throw new HttpError(404, 'Record not found.');
  if (q.approvalStatus !== 'Pending') throw new HttpError(400, `This quotation is already ${q.approvalStatus.toLowerCase()}.`);
  if (!['Prepared', 'Sent'].includes(q.quotationStatus)) throw new HttpError(400, 'The quotation file has not been uploaded yet.');
  if (decision !== 'Approved' && blank(reason)) throw new HttpError(400, 'A reason is required.');
  const set = { approvalStatus: decision, rejectionReason: decision === 'Approved' ? '' : reason, reviewedAt: new Date().toISOString(), reviewedBy: req.user.name };
  if (decision === 'Changes Requested') set.quotationStatus = 'In Preparation';
  const doc = await Quotation.findOneAndUpdate({ _id: q._id }, set, { new: true });
  const words = { Approved: 'approved', Rejected: 'rejected', 'Changes Requested': 'returned for changes' }[decision];
  await onLead(q.leadId, req, `Quotation ${q.id} ${words} by ${req.user.name}${set.rejectionReason ? `: ${reason}` : ''}`, decision === 'Approved' ? 'ORDER CONFIRMED' : undefined);
  tell(q.manager, 'quotation', `Quotation ${decision}`, `${q.client} (${q.id}) was ${words}${set.rejectionReason ? `: ${reason}` : ''}.`, '/sales/quotations');
  res.json({ success: true, data: doc });
}));

// ---- Order confirmation (handover form) ----
// Execution and Procurement get the order. While one of the three is connected this goes through
// the Sales Portal, and the order is kept even when that is not possible; the person is then told.
async function passOn(o, req, more) {
  if (Order.remote) {
    const had = o.handoverId, warning = [await sendOrder(o), await ownSales.inTurn(o.id, () => salesDesign.sendLinked(o, req, more ? more.design : !had && !!o.handoverId))].filter(Boolean).join(' ');
    return warning ? { warning } : null;
  }
  const said = [];
  // Whichever of the two is not connected has its handovers here.
  if (!ownSales.active() || !linked('execution') || !linked('procurement')) await sendHandover(o, req.user.name);
  if (ownSales.active()) said.push(await ownSales.send(o, req));
  // Without a Sales Portal sign-in nothing goes out at all, which is said once for all three.
  if (said[0] && salesDesign.wanted(o) && !o.designId && linked('design') && !(await portalOf(req))) said[0] = said[0].replace('Execution and Procurement', 'Execution, Procurement and Design');
  else said.push(await toDesign(o, req, more));
  const warning = said.filter(Boolean).join(' '), waits = [ownSales.active() && !o.handoverId && 'Send handover', salesDesign.wanted(o) && !o.designId && 'Send to Design'].filter(Boolean);
  if (warning && waits.length) notify('sales', { type: 'project', roles: ['Sales Head'], title: 'Handover waiting to be sent', message: `${o.id} · ${o.client}: open the order and choose ${waits[0]}.`, link: `/sales/order-confirmation?open=${encodeURIComponent(o.id)}` });
  return warning ? { warning } : null;
}
// The Design Head gets the order when 2D or 3D design is in its scope.
async function toDesign(o, req, more) {
  if (!salesDesign.wanted(o)) return null;
  const warning = await ownSales.inTurn(o._id, () => salesDesign.send(o._id, req, more)), doc = await Order.findById(o._id);
  Object.assign(o, doc.toObject ? doc.toObject() : doc);
  return warning;
}
// What Design works from. A change of these is worth telling the Design Head.
const DESIGN_FACTS = ['client', 'location', 'siteAddress', 'mapLink', 'type', 'size', 'length', 'width', 'unit', 'design2d', 'design3d', 'startDate', 'completionDate', 'designNote', 'attachments'];
const forDesign = (o, old) => ({ changed: DESIGN_FACTS.some((k) => JSON.stringify(k === 'attachments' ? (o[k] || []).map((f) => f.id) : o[k] || '') !== JSON.stringify(k === 'attachments' ? (old[k] || []).map((f) => f.id) : old[k] || '')) });
function settleOrder(o) {
  if (o.startDate && o.completionDate) {
    const days = daysBetween(o.startDate, o.completionDate);
    if (days < 0) throw new HttpError(400, 'Completion date cannot be before the start date.');
    o.leadTime = `${days} days`;
  }
  if (o.paymentTerms && o.paymentTerms.length) {
    if (o.paymentTerms.some((t) => blank(t.term) || !(num(t.percentage) > 0))) throw new HttpError(400, 'Every payment term needs a name and a percentage.');
    const total = o.paymentTerms.reduce((s, t) => s + num(t.percentage), 0);
    if (Math.abs(total - 100) > 0.01) throw new HttpError(400, `Payment terms must add up to 100%. They add up to ${Number(total.toFixed(2))}%.`);
    o.paymentTerms = o.paymentTerms.map((t) => ({ term: String(t.term), percentage: num(t.percentage), value: Math.round(num(o.value) * num(t.percentage)) / 100, ...(t.collected ? { collected: true } : {}) }));
  }
}
router.get('/orders', (req, res, next) => (Order.remote ? next() : Promise.all([ownSales.refresh(req), salesDesign.refresh(req)]).then(() => next(), next)));
const oneOrder = async (req) => {
  const o = await Order.findOne({ $and: [byId(req.params.id), mineOrders(req)] });
  if (!o) throw new HttpError(404, 'Record not found.');
  return o.toObject ? o.toObject() : o;
};
// Sends an order whose handover could not be sent when it was confirmed.
router.post('/orders/:id/handover', handle(async (req, res) => {
  const doc = await oneOrder(req), r = await passOn(doc, req);
  if (r && !doc.handoverId) throw new HttpError(409, r.warning);
  res.json({ success: true, data: doc, ...r });
}));
const ownOrder = async (req) => { if (Order.remote) throw new HttpError(400, 'Use the Sales Portal for this while Sales works with the Sales CRM.'); return oneOrder(req); };
// Sends an order to the Design Head, also one that had no design in its scope at first.
router.post('/orders/:id/design', handle(async (req, res) => {
  const o = await ownOrder(req), b = req.body || {}, d = String(b.design || ''), set = {};
  if (d && !DESIGN_REQ.includes(d)) throw new HttpError(400, 'Choose 2D Design, 3D Design or Both.');
  if (d) Object.assign(set, { design2d: d !== '3D Design', design3d: d !== '2D Design' });
  if ('note' in b) set.designNote = String(b.note || '').trim();
  if ('dueDate' in b) set.designDue = String(b.dueDate || '');
  const err = check({ designDue: set.designDue }, { designDue: ['date'] }, { labels: { designDue: 'Design needed by' } });
  if (err) throw new HttpError(400, err);
  if (o.designId) throw new HttpError(409, `The Design Head already has ${o.designId} for this order.`);
  if (!salesDesign.wanted({ ...o, ...set })) throw new HttpError(400, 'Choose which design is needed.');
  if (Object.keys(set).length) { await Order.updateOne({ _id: o._id }, set); Object.assign(o, set); }
  const warning = await toDesign(o, req);
  if (warning && !o.designId) throw new HttpError(409, warning);
  res.json({ success: true, data: o, ...(warning ? { warning } : {}) });
}));

// ---- Where an order stands in each department ----
const portalOf = (req) => (linked('handover') ? linkFor(req, 'handover').catch(() => null) : null);
const personOf = (v) => (v && typeof v === 'object' ? v.name || '' : v || '');
router.get('/orders/:id/departments', handle(async (req, res) => {
  const o = await ownOrder(req), through = { execution: linked('execution'), procurement: linked('procurement') }, H = await portalOf(req);
  const here = through.execution && through.procurement ? null : await Handover.findOne({ ref: o.id });
  // Tasks, daily updates and the history are read where they are; without a Sales Portal login only the stored state is known.
  const there = H && o.handoverId ? await H.get(`/handovers/${encodeURIComponent(o.handoverId)}`).catch(() => null) : null;
  const execution = through.execution
    ? { ref: o.handoverRef || '', status: o.handoverStatus || '', reason: o.handoverReason || '', by: there ? personOf(there.handover.reviewedBy) : '', at: there ? there.handover.reviewedAt || null : null }
    : { ref: here ? here.ref : '', status: here ? here.status : '', reason: (here && here.rejectReason) || '', by: (here && here.reviewedBy) || '', at: (here && here.reviewedAt) || null };
  const procurement = through.procurement
    ? { ref: o.handoverRef || '', status: o.handoverRef ? o.procStatus || 'pending' : '', reason: o.procReason || '', by: there ? personOf(there.handover.procReviewedBy) : '', at: there ? there.handover.procReviewedAt || null : null }
    : { ref: here ? here.ref : '', status: here ? here.procStatus || 'pending' : '', reason: (here && here.procRejectReason) || '', by: (here && here.procReviewedBy) || '', at: (here && here.procReviewedAt) || null };
  let site = o.siteProgress || null, tasks = [], updates = [], activity = [];
  if (through.execution && there) {
    tasks = (there.handover.executionTasks || []).map((t) => ({ title: t.title, who: t.assigneeName || '', due: t.dueDate || '', status: t.status || '' }));
    updates = (there.handover.executionUpdates || []).slice(0, 60).map((u) => ({ date: String(u.reportDate || '').slice(0, 10), by: u.engineerName || '', status: u.projectStatus || '', percent: u.progressPercent ?? null, text: u.todayProgress || u.workCompleted || '', next: u.tomorrowPlan || '' }));
    activity = (there.activity || []).map((a) => ({ by: personOf(a.by), from: a.by && a.by.portal === 'execution' ? 'Execution' : 'Sales', title: a.message || a.toStatus || '', at: a.createdAt }));
    site = handoverOf(there.handover, '').site || site;
  } else if (!through.execution && here) {
    const p = await ExecProject.findOne({ handoverRef: here.ref });
    if (p) {
      tasks = (p.dailyTasks || []).map((t) => ({ title: t.title, who: t.assignee || p.engineerName || '', due: t.dueDate || '', status: t.status || '' }));
      updates = (await DailyReport.find({ projectId: p.id }).sort({ date: -1 }).limit(60)).map((u) => ({ date: u.date || '', by: u.engineerName || '', status: u.status || '', percent: null, text: [u.workCompleted, ...(u.todaysWork || []), u.notes].filter(Boolean).join(', '), next: [...(u.tomorrowPlan || []), u.tomorrowNotes].filter(Boolean).join(', ') }));
      site = { status: p.status, percent: null, date: updates[0] ? updates[0].date : '', done: tasks.filter((t) => t.status === 'Done').length, total: tasks.length };
    }
    activity = (here.activity || []).map((a) => ({ by: a.by || '', from: a.from || '', title: [a.title, a.text].filter(Boolean).join(': '), at: a.at }));
  }
  const wanted = salesDesign.wanted(o);
  const design = { wanted, ref: o.designId || '', status: o.designStatus || '', reason: o.designReason || '', designer: o.designer || '', by: o.designBy || '', files: (o.designFiles || []).map((f) => ({ ...f, path: `/sales/orders/${encodeURIComponent(o.id)}/design-files/${encodeURIComponent(f.id)}` })) };
  const missing = [through.execution || through.procurement ? !o.handoverId : !here, wanted && !o.designId];
  res.json({ success: true, data: { execution, procurement, design, site, tasks, updates, activity, unsent: { handover: missing[0], design: missing[1] }, signIn: !H && linked('handover'), canComment: !!(through.execution ? there : here) } });
}));
// An approved design, for the people who may see the order.
router.get('/orders/:id/design-files/:file', handle(async (req, res) => {
  const o = await ownOrder(req), f = (o.designFiles || []).find((x) => x.id === req.params.file);
  if (!f) throw new HttpError(404, 'File not found.');
  const own = f.here || (!linked('design') && f.id);
  if (own) { const w = await waiting({ user: req.user }, { id: own, name: f.name }, true); fileHeaders(res, w); await pipeline(w.stream(), res); return; }
  const H = await portalOf(req);
  if (!H) throw new HttpError(403, 'Sign in to the Sales Portal to open approved designs.');
  // The Sales Portal opens only designs that are stored the older way. The rest arrive when the Design
  // module is next opened in Master CRM (see salesDesign.bring).
  const r = await H.raw(`/design-requests/files/${encodeURIComponent(f.id)}`);
  if (r.status === 404) throw new HttpError(404, 'The Sales Portal cannot open this design. It appears here as soon as the Design team opens its module in Master CRM, or ask them for the file.');
  await sendFile(res, '', { L: { portal: H.portal, raw: async () => r }, name: f.name });
}));
// A word to Execution about the handover, as in the Sales Portal.
router.post('/orders/:id/comments', handle(async (req, res) => {
  const o = await ownOrder(req), said = String((req.body || {}).text || '').trim();
  if (!said) throw new HttpError(400, 'Write a comment first.');
  if (linked('execution')) {
    const H = await portalOf(req);
    if (!H) throw new HttpError(403, 'Sign in to the Sales Portal to write to Execution.');
    if (!o.handoverId) throw new HttpError(409, 'This order has not been sent to Execution yet.');
    await H.write('POST', `/handovers/${encodeURIComponent(o.handoverId)}/comments`, { message: said });
  } else {
    const h = await Handover.findOne({ ref: o.id });
    if (!h) throw new HttpError(409, 'This order has not been sent to Execution yet.');
    await Handover.findOneAndUpdate({ ref: o.id }, { $push: { activity: { by: req.user.name, from: 'Sales', title: 'Comment from Sales', text: said, at: new Date() } } });
    notify('execution', { roles: ['Execution Head'], type: 'handover', title: `Comment on ${o.id}`, message: `${req.user.name}: ${said}`, link: `/execution/handovers?open=${o.id}` });
  }
  res.status(201).json({ success: true });
}));
crud(router, 'orders', Order, {
  // The Sales Portal numbers handovers HO-…, so an order that gets one there has a number of its own.
  idPrefix: () => `${ownSales.active() ? 'PF' : 'HO'}-${ymd().slice(0, 4)}`, pad: 3, taken: (ref) => Handover.findOne({ ref }), scope: mineOrders, locked: ['status', 'handoverId', 'handoverRef', 'handoverStatus', 'handoverReason', 'procStatus', 'procReason', 'siteProgress', 'designId', 'designStatus', 'designReason', 'designer', 'designBy', 'designFiles'],
  labels: { client: 'Client name', location: 'Project location', mobile: 'Mobile number', salesperson: 'Salesperson name', dateOfOrder: 'Date of order', proposalRef: 'Proposal ref no', type: 'Type of project', size: 'Project size/area', startDate: 'Start date', completionDate: 'Completion date', value: 'Quoted price', altMobile: 'Alternate mobile number', mapLink: 'Location map link', designDue: 'Design needed by' },
  rules: { client: ['required'], location: ['required'], mobile: ['required', 'mobile'], altMobile: ['mobile'], mapLink: ['link'], length: ['amount'], width: ['amount'], unit: [['ft', 'm']], priority: [['Low', 'Medium', 'High', 'Urgent']], designDue: ['date'], siteAddress: ['required'], salesperson: ['required'], dateOfOrder: ['required', 'date'], proposalRef: ['required'], type: ['required'], size: ['required'], startDate: ['required', 'date'], completionDate: ['required', 'date'], value: ['required', 'positive'] },
  before: {
    async create(body, req) {
      const lead = await leadFor(body, req, true);
      if (await Order.findOne({ leadId: lead.id })) throw new HttpError(409, `Lead ${lead.id} already has an order confirmation.`);
      body.manager = isUnassigned(lead.manager) ? '' : lead.manager;
      settleOrder(body);
    },
    update(body, prev) {
      delete body.leadId; delete body.manager;
      const next = { ...(prev.toObject ? prev.toObject() : prev), ...body };
      settleOrder(next);
      body.leadTime = next.leadTime; body.paymentTerms = next.paymentTerms;
    },
  },
  after: {
    async create(o, req) {
      await onLead(o.leadId, req, `Order ${o.id} confirmed for ${inr(o.value)}`, 'PAYMENT COLLECTION');
      tell(o.manager || o.salesperson, 'project', 'Order Confirmed', `${o.client} (${o.leadId}), ${inr(o.value)}.`, '/sales/order-confirmation');
      return passOn(o, req, { design: true });
    },
    // With the old Sales CRM: a design request when design is added, or when the order goes out only now.
    update: (o, old, req) => passOn(o, req, { ...forDesign(o, old), design: !salesDesign.wanted(old) || !old.handoverId }),
    remove: (o) => (Order.remote ? null : salesDesign.drop(o.designFiles)),
  },
});

// Tick a payment term as collected, or back to pending.
router.post('/orders/:id/milestones/:i', handle(async (req, res) => {
  const o = await Order.findOne({ $and: [byId(req.params.id), mineOrders(req)] });
  if (!o) throw new HttpError(404, 'Record not found.');
  const i = Number(req.params.i), collected = !!(req.body || {}).collected;
  if (!o.paymentTerms || !o.paymentTerms[i]) throw new HttpError(404, 'This payment term does not exist.');
  const terms = o.paymentTerms.map((t, j) => (j === i ? { ...t, collected } : t));
  const doc = await Order.findOneAndUpdate({ _id: o._id }, { paymentTerms: terms }, { new: true });
  await onLead(o.leadId, req, `Payment milestone "${terms[i].term}" marked as ${collected ? 'collected' : 'pending'}`);
  res.json({ success: true, data: doc });
}));

// ---- Payments ----
function paymentStatus(p) {
  const pending = num(p.pendingPayments);
  if (pending <= 0 && num(p.amountCollected) > 0) return 'Paid';
  if (p.dueDate && p.dueDate < ymd()) return 'Overdue';
  return num(p.amountCollected) > 0 ? 'Partial' : 'Pending';
}
const METHODS = ['Bank Transfer', 'UPI', 'Cheque', 'Cash', 'Card', 'Other'];
const AMOUNTS = ['orderValue', 'amountCollected', 'pendingPayments', 'upcomingDues', 'overduePayments', 'invoiceValue'];
function settlePayment(body, prev = {}) {
  for (const k of AMOUNTS) if (blank(body[k])) delete body[k];
  const p = { ...prev, ...body };
  if (num(p.amountCollected) > num(p.orderValue) && num(p.orderValue) > 0) throw new HttpError(400, 'Amount collected cannot be more than the order value.');
  if (!('pendingPayments' in body) && ('orderValue' in body || 'amountCollected' in body)) body.pendingPayments = Math.max(0, num(p.orderValue) - num(p.amountCollected));
  body.status = paymentStatus({ ...p, ...body });
}
router.get('/payments', handle(async (req, res) => {
  const rows = await Payment.find(mine(req)).sort({ createdAt: -1 }).limit(5000);
  // The status depends on today's date, so it is worked out when read.
  res.json({ success: true, data: rows.map((r) => { const p = r.toObject ? r.toObject() : { ...r }; p.status = paymentStatus(p); return p; }) });
}));
crud(router, 'payments', Payment, {
  idPrefix: 'INV', idStart: 1000, ownId: /^[A-Z0-9][A-Z0-9/-]{0,39}$/, scope: mine, locked: ['status', 'log', 'reminderSentAt', 'notesLog'],
  labels: { id: 'Invoice ID', orderValue: 'Order value' },
  rules: { customer: ['required'], orderValue: ['required', 'positive'], ...Object.fromEntries(AMOUNTS.slice(1).map((k) => [k, ['amount']])), method: [METHODS], dueDate: ['date'], paymentDate: ['date'] },
  before: {
    async create(body, req) {
      const lead = await leadFor(body, req);
      if (lead) {
        if (blank(body.customer)) body.customer = lead.name;
        if (isUnassigned(body.manager)) body.manager = isUnassigned(lead.manager) ? '' : lead.manager;
      }
      ownIt(body, req);
      settlePayment(body);
      if (num(body.amountCollected) > 0) {
        if (blank(body.paymentDate)) body.paymentDate = ymd();
        body.log = [{ at: body.paymentDate, by: req.user.name, amount: num(body.amountCollected), method: body.method || '', transactionId: body.transactionId || '', note: body.notes || '' }];
      }
    },
    update(body, prev, req) {
      keepOwner(body, prev, req);
      settlePayment(body, prev.toObject ? prev.toObject() : prev);
    },
  },
  after: {
    async create(p, req) {
      await onLead(p.leadId, req, `Payment record ${p.id} added: ${inr(p.amountCollected)} of ${inr(p.orderValue)} collected`, 'COMPLETED');
      tell(p.manager, 'payment', num(p.amountCollected) > 0 ? 'Payment Received' : 'Payment Added', `${p.customer} (${p.id}): ${inr(p.amountCollected)} collected, ${inr(p.pendingPayments)} pending.`, '/sales/payment-collection');
    },
  },
});
const onePayment = async (req) => {
  const p = await Payment.findOne({ $and: [byId(req.params.id), mine(req)] });
  if (!p) throw new HttpError(404, 'Record not found.');
  return p;
};
router.post('/payments/:id/log', handle(async (req, res) => {
  const p = await onePayment(req);
  const b = req.body || {};
  const err = check(b, { amount: ['required', 'positive'], method: ['required', METHODS], date: ['date'] }, { labels: { amount: 'Amount', method: 'Payment method' } });
  if (err) throw new HttpError(400, err);
  const amount = num(b.amount), pending = num(p.pendingPayments);
  if (amount > pending) throw new HttpError(400, `Only ${inr(pending)} is pending on this record.`);
  const date = b.date || ymd();
  const set = { amountCollected: num(p.amountCollected) + amount, pendingPayments: pending - amount, paymentDate: date, method: b.method };
  if (b.transactionId) set.transactionId = b.transactionId;
  if (b.cashPaidBy) set.cashPaidBy = b.cashPaidBy;
  // Money received settles what is overdue first, then what is coming up.
  const fromOverdue = Math.min(num(p.overduePayments), amount);
  set.overduePayments = num(p.overduePayments) - fromOverdue;
  set.upcomingDues = Math.max(0, num(p.upcomingDues) - (amount - fromOverdue));
  set.status = paymentStatus({ dueDate: p.dueDate, ...set });
  set.log = [...(p.log || []), { at: date, by: req.user.name, amount, method: b.method, transactionId: b.transactionId || '', note: b.note || '' }];
  const doc = await Payment.findOneAndUpdate({ _id: p._id }, set, { new: true });
  await onLead(p.leadId, req, `Payment of ${inr(amount)} received (${b.method})`);
  tell(p.manager, 'payment', 'Payment Received', `${inr(amount)} from ${p.customer} (${p.id}). ${inr(set.pendingPayments)} pending.`, '/sales/payment-collection');
  res.json({ success: true, data: doc });
}));
// Everything still pending has been received.
router.post('/payments/:id/collect', handle(async (req, res) => {
  const p = await onePayment(req), pending = num(p.pendingPayments);
  if (pending <= 0) throw new HttpError(400, 'Nothing is pending on this record.');
  const set = { amountCollected: num(p.amountCollected) + pending, pendingPayments: 0, upcomingDues: 0, overduePayments: 0, status: 'Paid', paymentDate: ymd() };
  set.log = [...(p.log || []), { at: ymd(), by: req.user.name, amount: pending, method: p.method || '', transactionId: '', note: 'Marked as fully collected' }];
  const doc = await Payment.findOneAndUpdate({ _id: p._id }, set, { new: true });
  await onLead(p.leadId, req, `${p.id} marked as fully collected (${inr(pending)})`);
  tell(p.manager, 'payment', 'Payment Received', `${inr(pending)} from ${p.customer} (${p.id}). Fully collected.`, '/sales/payment-collection');
  res.json({ success: true, data: doc });
}));
router.post('/payments/:id/note', handle(async (req, res) => {
  const p = await onePayment(req), text = String((req.body || {}).text || '').trim();
  if (!text) throw new HttpError(400, 'Write a note first.');
  const doc = await Payment.findOneAndUpdate({ _id: p._id }, { notesLog: [...(p.notesLog || []), { at: new Date().toISOString(), by: req.user.name, text: text.slice(0, 5000) }] }, { new: true });
  res.json({ success: true, data: doc });
}));
// Billing details: what was typed on the payment, then the order, then the lead.
router.get('/payments/:id/billing', handle(async (req, res) => {
  const p = await onePayment(req);
  const [o, l] = p.leadId ? await Promise.all([Order.findOne({ leadId: p.leadId }), Lead.findOne({ id: p.leadId })]) : [];
  const a = o || {}, b = l || {}, own = p.billing || {};
  const from = {
    clientName: a.client || p.customer, projectLocation: a.location || b.location, contactDetails: a.contact || [b.phone, b.email].filter(Boolean).join(' / '), billingName: a.billingName || p.customer,
    mobileNumber: a.mobile || b.phone, altMobile: a.altMobile, gstNumber: a.gst, email: b.email, salesperson: a.salesperson || p.manager, siteAddress: a.siteAddress || b.location, billingAddress: a.billingAddress,
  };
  res.json({ success: true, data: Object.fromEntries(Object.entries(from).map(([k, v]) => [k, k in own ? own[k] : v || ''])) });
}));
router.post('/payments/:id/reminder', handle(async (req, res) => {
  const p = await onePayment(req);
  if (num(p.pendingPayments) <= 0) throw new HttpError(400, 'Nothing is pending on this record.');
  const doc = await Payment.findOneAndUpdate({ _id: p._id }, { reminderSentAt: new Date().toISOString() }, { new: true });
  tell(p.manager, 'payment', 'Payment Reminder', `Collect ${inr(p.pendingPayments)} from ${p.customer} (${p.id})${p.dueDate ? `, due ${dmy(p.dueDate)}` : ''}.`, '/sales/payment-collection');
  res.json({ success: true, data: doc });
}));

// ---- Pipeline ----
crud(router, 'pipeline', Pipeline, {
  idPrefix: 'OP', idStart: 1000, scope: mine,
  rules: { customer: ['required'], stage: [STAGES], value: ['amount'] },
  before: {
    create(body, req) { ownIt(body, req); body.assignedTo = body.assignedTo || body.manager; },
    update(body, prev, req) { keepOwner(body, prev, req); body.lastActivity = stamp(); },
  },
});

// ---- Dashboard: ?from=&to=&manager=&coordinator= ----
const has = (s, kw) => String(s || '').toLowerCase().includes(kw);
const dayOf = (r, ...keys) => {
  for (const k of keys) if (/^\d{4}-\d{2}-\d{2}/.test(r[k] || '')) return r[k].slice(0, 10);
  return r.createdAt ? ymd(new Date(r.createdAt)) : '';
};
const sum = (arr, k) => arr.reduce((s, p) => s + num(p[k]), 0);
// As in the original portals: every open follow-up that has passed or was never scheduled.
const isOverdue = (l) => !l.followUpDone && l.status !== 'JUNK' && (!/^\d{4}-\d{2}-\d{2}/.test(l.followUp || '') || l.followUp.slice(0, 16) < `${ymd()}T${hm()}`);

// `awaiting` tells which quotations count as pending: the office counts those waiting for the
// Sales Head, a manager every one that is not approved yet.
function summary({ leads, appts, quotes, orders, payments, pipeline }, today, awaiting) {
  const st = (s) => leads.filter((l) => l.status === s).length;
  const visits = appts.filter((a) => has(a.type, 'visit')), meets = appts.filter((a) => !has(a.type, 'visit'));
  const done = (list) => list.filter((a) => a.status === 'Completed').length;
  return {
    leads: {
      total: leads.length, unassigned: leads.filter((l) => isUnassigned(l.manager)).length,
      newLeads: st('NEW LEAD'), hot: st('HOT'), warm: st('WARM'), cold: st('COLD'), junk: st('JUNK'), lost: st('LOST'),
      apptFixed: meets.length, quotationSend: quotes.length, orderConfirmed: orders.length,
      overdue: leads.filter((l) => isOverdue(l)).length,
    },
    appointments: {
      total: meets.length, completed: done(meets), visitsPlanned: visits.length, visitsCompleted: done(visits),
      completedToday: meets.filter((a) => a.status === 'Completed' && a.completedAt && ymd(new Date(a.completedAt)) === today).length,
      rescheduled: appts.filter((a) => (a.rescheduleHistory || []).length || a.rescheduledAt).length,
    },
    quotations: {
      requested: quotes.length, pending: quotes.filter(awaiting).length,
      approved: quotes.filter((q) => q.approvalStatus === 'Approved').length,
      completed: quotes.filter((q) => ['Prepared', 'Sent'].includes(q.quotationStatus)).length,
    },
    orders: { total: orders.length, value: sum(orders, 'value'), today: orders.filter((o) => dayOf(o) === today).length },
    pipeline: { count: pipeline.filter((p) => p.stage !== 'Lost').length, value: sum(pipeline.filter((p) => p.stage !== 'Lost'), 'value') },
    payments: { collected: sum(payments, 'amountCollected'), upcoming: sum(payments, 'upcomingDues'), pending: sum(payments, 'pendingPayments'), overdue: sum(payments, 'overduePayments') },
  };
}

router.get('/dashboard', handle(async (req, res) => {
  const { from, to, manager, coordinator } = req.query;
  const f = mine(req), today = ymd();
  const own = isManagerOnly(req.user), awaiting = (q) => (own ? q.approvalStatus !== 'Approved' : q.approvalStatus === 'Pending');
  const [free, leads, appts, quotes, orders, payments, pipeline] = await Promise.all([
    own ? Lead.find(FREE) : [], Lead.find(f), Appointment.find(f), Quotation.find(f), Order.find(mineOrders(req)), Payment.find(f), Pipeline.find(f),
  ]);
  const inRange = (d) => (!from || d >= from) && (!to || d <= to);
  const by = (r) => !coordinator || r.createdBy === coordinator;
  const all = {
    leads: leads.filter((l) => inRange(dayOf(l, 'date')) && by(l)),
    appts: appts.filter((a) => a.status !== 'Cancelled' && inRange(dayOf(a, 'date')) && by(a)),
    quotes: quotes.filter((q) => inRange(dayOf(q)) && by(q)),
    orders: orders.filter((o) => inRange(dayOf(o, 'dateOfOrder')) && by(o)),
    payments: payments.filter((p) => inRange(dayOf(p, 'paymentDate')) && by(p)),
    pipeline: pipeline.filter((p) => inRange(dayOf(p)) && by(p)),
  };
  const only1 = (name) => Object.fromEntries(Object.entries(all).map(([k, rows]) => [k, rows.filter((r) => r.manager === name || (k === 'orders' && r.salesperson === name))]));
  const names = [...new Set(leads.map((l) => l.manager).filter((m) => !isUnassigned(m)))].sort();
  const figures = summary(manager ? only1(manager) : all, today, awaiting);
  if (own) figures.leads.unassigned = free.filter((l) => inRange(dayOf(l, 'date'))).length;
  res.json({
    success: true, ...figures,
    managers: own ? [] : names.map((name) => ({ name, ...summary(only1(name), today, awaiting) })),
  });
}));

module.exports = router;
