const express = require('express');
const router = express.Router();
const DesignRequest = require('../../models/design/DesignRequest');
const Designer = require('../../models/design/Designer');
const Document = require('../../models/design/Document');
const Submittal = require('../../models/design/Submittal');
const User = require('../../models/User');
const { crud, handle, pickFields, freeId, HttpError } = require('../../lib/crud');
const { check } = require('../../lib/validate');
const { holds, only } = require('../../lib/access');
const { ymd, stamp } = require('../../lib/dates');
const { RULES, LABELS, PRIORITY, entry, label, raise, tellHead, tellDesigner, tellSource } = require('../../lib/designRequests');

const isHead = (req) => holds(req.user, 'design', 'Design Head');
// Design Team members see only the requests assigned to them; the Head and MDs see all.
const mine = (req) => (only(req.user, 'design', 'Design Team', 'Design Head') ? { assignedDesigner: req.user.name } : {});
const headOnly = (req) => { if (!isHead(req)) throw new HttpError(403, 'Only the Design Head can do this.'); };

router.get('/context', (req, res) => res.json({ success: true, module: 'design', roles: req.user.rolesIn('design'), isSuperAdmin: req.user.isSuperAdmin }));
router.get('/health', (req, res) => res.json({ success: true, module: 'design', status: 'ok' }));

// ---- Requests ----
// Status, assignment and approval change only through the actions below.
const SERVER = ['source', 'sourceUser', 'status', 'assignedDesigner', 'assignedDate', 'estHours', 'approvedFiles', 'approvedBy', 'approvedDate', 'submittedBy', 'submittedAt', 'submissionCount', 'feedback', 'comments', 'history', 'revisions'];
const NAMES = { clientName: 'customer name', projectName: 'project name', projectType: 'project type', designType: 'design type', dueDate: 'due date', leadId: 'lead ID', requestFrom: 'request from', requestedBy: 'requested by', service: 'service / scope' };

router.post('/requests', handle(async (req, res) => {
  headOnly(req);
  res.status(201).json({ success: true, data: await raise(pickFields(DesignRequest, req.body, SERVER), req.user, 'design') });
}));

crud(router, 'requests', DesignRequest, {
  scope: mine, locked: SERVER, rules: RULES, labels: LABELS,
  can: { update: isHead, remove: isHead },
  before: {
    update(body, prev, req) {
      const changed = Object.keys(body).filter((k) => k !== 'attachments' && String(body[k] ?? '') !== String(prev[k] ?? '')).map((k) => NAMES[k] || k);
      const ids = (list) => (list || []).map((f) => f.id).join();
      if ('attachments' in body && ids(body.attachments) !== ids(prev.attachments)) changed.push('attachments');
      body.history = [...(prev.history || []), entry(req.user.name, 'Request edited', changed.length ? `Updated ${changed.join(', ')}` : 'No changes')];
    },
  },
  after: {
    update: (r) => tellDesigner(r, 'Request updated', `${r.id} · ${label(r)} was updated by the Design Head.`),
    async remove(r) { await Submittal.deleteMany({ requestId: r.id }); if (r.source === 'sales') await require('../../portals/salesDesign').gone(r.id); },
  },
});

const load = async (req) => {
  const r = await DesignRequest.findOne({ $and: [{ id: req.params.id }, mine(req)] });
  if (!r) throw new HttpError(404, 'Request not found.');
  return r;
};
const change = async (r, set, ...log) => DesignRequest.findOneAndUpdate({ id: r.id }, { ...set, history: [...(r.history || []), ...log] }, { new: true });
const text = (v) => String(v || '').trim();

router.post('/requests/:id/assign', handle(async (req, res) => {
  headOnly(req);
  const r = await load(req);
  const b = req.body || {}, to = text(b.designer);
  const reviewing = r.status === 'Waiting Review'; // the designer may change, the submission stays
  if (['Approved', 'Completed'].includes(r.status) || (reviewing && (!to || to === 'Unassigned'))) throw new HttpError(400, `This request is ${r.status.toLowerCase()} and cannot be ${reviewing ? 'taken back' : 'reassigned'} now.`);
  const err = check(b, { dueDate: ['date'], priority: [PRIORITY] }, { labels: { dueDate: 'Due date' } });
  if (err) throw new HttpError(400, err);
  if (!to || to === 'Unassigned') {
    const doc = await change(r, { assignedDesigner: 'Unassigned', assignedDate: '', status: 'New' }, entry(req.user.name, 'Designer unassigned'));
    if (r.assignedDesigner !== 'Unassigned') tellDesigner(r, 'Task taken back', `${r.id} · ${label(r)} is no longer assigned to you.`, 'alert');
    return res.json({ success: true, data: doc });
  }
  const account = await User.findOne({ name: to, isActive: true, access: { $elemMatch: { module: 'design', role: 'Design Team' } } });
  if (!account && !(await Designer.findOne({ name: to, status: 'Active' }))) throw new HttpError(400, 'Choose a member of the design team.');
  const doc = await change(r, {
    assignedDesigner: to, assignedDate: ymd(), status: reviewing ? r.status : 'Assigned',
    ...(b.dueDate ? { dueDate: b.dueDate } : {}), ...(b.priority ? { priority: b.priority } : {}), ...(text(b.estHours) ? { estHours: text(b.estHours) } : {}),
  }, entry(req.user.name, `Assigned to ${to}`, [b.dueDate && `due ${b.dueDate}`, text(b.notes)].filter(Boolean).join(' · ')));
  if (r.assignedDesigner !== to) {
    if (b.notify !== false) tellDesigner(doc, 'New task assigned', `${doc.id} · ${label(doc)} assigned to you${doc.dueDate ? ` · due ${doc.dueDate}` : ''}${text(b.notes) ? ` · ${text(b.notes)}` : ''}`);
    tellDesigner(r, 'Task taken back', `${r.id} · ${label(r)} is now with ${to}.`, 'alert');
  }
  res.json({ success: true, data: doc });
}));

router.post('/requests/:id/start', handle(async (req, res) => {
  const r = await load(req);
  if (r.status !== 'Assigned') throw new HttpError(400, 'Only an assigned task can be started.');
  res.json({ success: true, data: await change(r, { status: 'In Progress' }, entry(req.user.name, 'Work started')) });
}));

// Hand in the finished file. The Head then approves it or sends it back.
router.post('/requests/:id/submit', handle(async (req, res) => {
  const r = await load(req);
  if (!['Assigned', 'In Progress', 'Revision', 'Rejected'].includes(r.status)) throw new HttpError(400, r.status === 'Waiting Review' ? 'This design is already waiting for the Design Head.' : `This request is ${r.status.toLowerCase()}, so nothing can be submitted.`);
  const b = req.body || {};
  const files = (Array.isArray(b.files) && b.files.length ? b.files : [b.file]).filter((f) => f && f.id);
  if (!files.length) throw new HttpError(400, 'Choose the design file.');
  if (!text(b.category)) throw new HttpError(400, 'Choose the deliverable category.');
  const again = (r.submissionCount || 0) > 0;
  const version = text(b.version) || `v${(r.submissionCount || 0) + 1}.0`;
  for (const file of files) {
    const id = await freeId(Submittal, 'design_submittals', { idPrefix: 'SUB', pad: 3 });
    await Submittal.create({ ...pickFields(Submittal, b, ['id', 'status', 'submittedBy', 'file']), id, file, requestId: r.id, projectName: label(r), version, submittedBy: req.user.name, status: 'Pending Head Review' });
  }
  const doc = await change(r, {
    status: 'Waiting Review', submittedBy: req.user.name, submittedAt: new Date(), submissionCount: (r.submissionCount || 0) + 1,
    revisions: (r.revisions || []).map((v) => (v.status === 'Pending' ? { ...(v.toObject ? v.toObject() : v), status: 'Submitted', newVersion: version } : v)),
    ...(text(b.remarks) ? { feedback: [...(r.feedback || []), { by: req.user.name, role: 'Design Team', action: 'Submitted', text: text(b.remarks), at: new Date() }] } : {}),
  }, entry(req.user.name, again ? 'Resubmitted for approval' : 'Submitted for approval', `${files.map((f) => f.name).join(', ')} · ${version}`));
  tellHead(doc, again ? 'Design resubmitted for approval' : 'Design submitted for approval', `${doc.id} · ${label(doc)} by ${req.user.name}`);
  res.status(201).json({ success: true, data: doc });
}));

// Every change the Head asks for is numbered, with two days to do it.
const revisionOf = (r, last, comments, by) => ({ rev: `Rev ${(r.revisions || []).length + 1}`, status: 'Pending', comments, by, designer: r.assignedDesigner, oldVersion: last ? `${(last.file || {}).name || ''} (${last.version})` : '', newVersion: '', date: ymd(), dueDate: ymd(new Date(Date.now() + 2 * 864e5)) });

// The Head's decision. Sending a design back needs a reason.
const OUTCOME = {
  Approved: { title: 'Design approved', sub: 'Approved by Head', type: 'approval' },
  Revision: { title: 'Changes requested', sub: 'Revision Requested', type: 'alert' },
  Rejected: { title: 'Design rejected', sub: 'Rejected', type: 'alert' },
};
router.post('/requests/:id/review', handle(async (req, res) => {
  headOnly(req);
  const { decision } = req.body || {}, remarks = text((req.body || {}).remarks), o = OUTCOME[decision];
  if (!o) throw new HttpError(400, 'Choose Approved, Revision or Rejected.');
  const r = await load(req);
  if (r.status !== 'Waiting Review') throw new HttpError(400, 'This design is not waiting for review.');
  if (decision !== 'Approved' && !remarks) throw new HttpError(400, 'Write what has to change.');
  const by = req.user.name;
  const subs = await Submittal.find({ requestId: r.id, status: 'Pending Head Review' });
  await Submittal.updateMany({ requestId: r.id, status: 'Pending Head Review' }, { status: o.sub });
  const last = subs[subs.length - 1], all = decision === 'Approved' ? await Submittal.find({ requestId: r.id }).sort({ createdAt: -1 }) : []; // the newest first
  const doc = await change(r, {
    ...(decision === 'Revision' ? { revisions: [...(r.revisions || []), revisionOf(r, last, remarks, by)] } : {}),
    status: decision, feedback: [...(r.feedback || []), { by, role: 'Design Head', action: o.title, text: remarks, at: new Date() }],
    ...(decision === 'Approved' ? { approvedBy: by, approvedDate: ymd(), approvedFiles: all.map((s) => s.file).filter(Boolean) } : {}),
  }, entry(by, o.title, remarks));
  const said = `${doc.id} · ${label(doc)}${remarks ? `: ${remarks}` : ''}`;
  tellDesigner(doc, o.title, said, o.type);
  await tellSource(doc, o.title, decision === 'Approved' ? `${said}. The files are ready to download.` : said);
  res.json({ success: true, data: doc });
}));

// The Head asks for a further revision at any stage. It is numbered, and the task goes back to work.
router.post('/requests/:id/revision', handle(async (req, res) => {
  headOnly(req);
  const r = await load(req), comments = text((req.body || {}).comments);
  if (!comments) throw new HttpError(400, 'Write what has to change.');
  if (!r.assignedDesigner || r.assignedDesigner === 'Unassigned') throw new HttpError(400, 'Assign a designer first.');
  const last = await Submittal.findOne({ requestId: r.id }).sort({ createdAt: -1 });
  const by = req.user.name, next = revisionOf(r, last, comments, by), { rev } = next;
  await Submittal.updateMany({ requestId: r.id, status: 'Pending Head Review' }, { status: OUTCOME.Revision.sub });
  const doc = await change(r, {
    status: 'In Progress',
    revisions: [...(r.revisions || []), next],
    feedback: [...(r.feedback || []), { by, role: 'Design Head', action: `Revision Requested (${rev})`, text: comments, at: new Date() }],
  }, entry(by, `Revision Requested (${rev})`, comments));
  tellDesigner(doc, `Revision requested (${rev})`, `${doc.id} · ${label(doc)}: ${comments}`, 'alert');
  res.status(201).json({ success: true, data: doc });
}));

router.post('/requests/:id/comments', handle(async (req, res) => {
  const r = await load(req), said = text((req.body || {}).text);
  if (!said) throw new HttpError(400, 'Write a comment first.');
  const doc = await DesignRequest.findOneAndUpdate({ id: r.id }, { comments: [...(r.comments || []), { by: req.user.name, role: isHead(req) ? 'Design Head' : 'Design Team', text: said, at: new Date() }] }, { new: true });
  const message = `${r.id} · ${label(r)}: ${said}`;
  if (isHead(req)) tellDesigner(r, `Comment from ${req.user.name}`, message); else tellHead(r, `Comment from ${req.user.name}`, message);
  res.status(201).json({ success: true, data: doc });
}));

// Every file handed in, limited to the requests this user may see.
router.get('/submittals', handle(async (req, res) => {
  const scope = mine(req);
  const q = scope.assignedDesigner ? { requestId: { $in: (await DesignRequest.find(scope)).map((r) => r.id) } } : {};
  res.json({ success: true, data: await Submittal.find(q).sort({ createdAt: -1 }).limit(2000) });
}));

// ---- Team roster and documents ----
crud(router, 'designers', Designer, {
  idField: 'name', rules: { name: ['required'], phone: ['phone'], email: ['email'] }, labels: { name: 'Full Name' },
  can: { create: isHead, update: isHead, remove: isHead },
  before: { async create(body) { if (await Designer.findOne({ name: body.name })) throw new HttpError(409, 'A designer with this name already exists.'); } },
});
crud(router, 'documents', Document, {
  idField: '_id', rules: { name: ['required'] }, labels: { name: 'File' },
  can: { update: (req, d) => isHead(req) || d.uploadedBy === req.user.name, remove: (req, d) => isHead(req) || d.uploadedBy === req.user.name },
  before: { create(body, req) { body.uploadedBy = req.user.name; body.uploadDate = ymd(); if (!body.version) body.version = 'V1'; } },
});

// ---- Dashboard figures ----
router.get('/dashboard', handle(async (req, res) => {
  const reqs = await DesignRequest.find(mine(req)), today = ymd();
  const n = (...s) => reqs.filter((r) => s.includes(r.status)).length;
  const weekAgo = ymd(new Date(Date.now() - 7 * 864e5));
  res.json({
    success: true, at: stamp(),
    requests: {
      total: reqs.length, newRequests: n('New'), assigned: n('Assigned'), inProgress: n('In Progress'), active: n('Assigned', 'In Progress'), waitingReview: n('Waiting Review'),
      revision: n('Revision', 'Rejected'), completed: n('Approved', 'Completed'),
      pendingAssign: reqs.filter((r) => !r.assignedDesigner || r.assignedDesigner === 'Unassigned').length,
      overdue: reqs.filter((r) => r.dueDate && r.dueDate < today && !['Approved', 'Completed'].includes(r.status)).length,
      completedThisWeek: reqs.filter((r) => ['Approved', 'Completed'].includes(r.status) && (r.approvedDate || '') >= weekAgo).length,
      urgent: reqs.filter((r) => r.priority === 'Urgent' && !['Approved', 'Completed'].includes(r.status)).length,
    },
  });
}));

module.exports = router;
