const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const Project = require('../../models/execution/Project');
const Handover = require('../../models/execution/Handover');
const Material = require('../../models/execution/MaterialRequest');
const DailyReport = require('../../models/execution/DailyReport');
const WorkSchedule = require('../../models/execution/WorkSchedule');
const DesignRequest = require('../../models/design/DesignRequest');
const Submittal = require('../../models/design/Submittal');
const User = require('../../models/User');
const Notification = require('../../models/master/Notification');
const { crud, handle, byId, freeId, pickFields, settle, HttpError } = require('../../lib/crud');
const { check } = require('../../lib/validate');
const { holds, only } = require('../../lib/access');
const { notify } = require('../../lib/notify');
const { raise } = require('../../lib/designRequests');
const { ymd } = require('../../lib/dates');
const { num } = require('../../lib/money');
const X = require('../../lib/execution');

const isHead = (req) => holds(req.user, 'execution', 'Execution Head');
const teamOnly = (req) => only(req.user, 'execution', 'Execution Team', 'Execution Head');
const headOnly = (req, what = 'do this') => { if (!isHead(req)) throw new HttpError(403, `Only the Execution Head can ${what}.`); };
// Team members see the sites they run, or have a task on.
const mySites = (req) => (teamOnly(req) ? { $or: [{ engineerName: req.user.name }, { 'dailyTasks.assignee': req.user.name }] } : {});
const text = (v) => String(v ?? '').trim();
const need = async (Model, req, idField = 'id', scope = {}, what = 'Record') => {
  const doc = await Model.findOne({ $and: [byId(req.params.id, idField), scope] });
  if (!doc) throw new HttpError(404, `${what} not found.`);
  return doc;
};
const site = (req) => need(Project, req, 'id', mySites(req), 'Project');
const save = (Model, doc, set) => Model.findOneAndUpdate({ _id: doc._id }, set, { new: true, runValidators: true });
const send = (res, data, code = 200) => res.status(code).json({ success: true, data });
const plain = (d) => (d.toObject ? d.toObject() : { ...d });

async function assertMember(name) {
  if (Project.remote) return void (await Project.assertMember(name));
  if (!(await User.findOne({ name, isActive: true, access: { $elemMatch: { module: 'execution', role: 'Execution Team' } } }))) throw new HttpError(400, 'Choose an active Execution Team member.');
}

router.get('/context', (req, res) => res.json({ success: true, module: 'execution', roles: req.user.rolesIn('execution'), isSuperAdmin: req.user.isSuperAdmin }));
router.get('/health', (req, res) => res.json({ success: true, module: 'execution', status: 'ok' }));

// ---- Projects & sites ----
const RULES = { projectName: ['required'], priority: [X.PRIORITY], status: [X.STATUS], startDate: ['date'], dueDate: ['date'], projectValue: ['amount'] };
async function withActivity(projects) {
  const today = ymd();
  // The original portal counts the updates of every site itself.
  if (Project.remote) return projects.map((p) => ({ ...p, overdue: X.isDelayed(p, today) && p.status !== 'Delayed' }));
  const reports = await DailyReport.find({});
  return projects.map((p) => {
    const mine = reports.filter((r) => r.projectId === p.id), days = mine.map((r) => r.date || '').sort();
    return { ...plain(p), updateCount: mine.length, lastUpdate: days[days.length - 1] || '', updatedToday: days.includes(today), overdue: X.isDelayed(p, today) && p.status !== 'Delayed' };
  });
}
router.get('/projects', handle(async (req, res) => {
  send(res, await withActivity(await Project.find(mySites(req)).sort({ createdAt: -1 }).limit(2000)));
}));
router.get('/projects/:id', handle(async (req, res) => {
  const p = await site(req);
  const [[project], reports, handover] = await Promise.all([
    withActivity([p]), Project.remote ? p.reports : DailyReport.find({ projectId: p.id }).sort({ createdAt: -1 }), p.handoverRef ? Handover.findOne({ ref: p.handoverRef }) : null,
  ]);
  if (teamOnly(req)) project.assignmentHistory = [];
  send(res, { project, reports, handover });
}));
router.post('/projects', handle(async (req, res) => {
  headOnly(req, 'add a project');
  const body = pickFields(Project, req.body, ['id', 'comments', 'dailyTasks', 'assignmentHistory', 'assignedAt', 'workSchedule', 'handoverRef', 'handoverAttachments']);
  const err = check(body, RULES, { labels: { projectName: 'Project name', dueDate: 'Expected completion' } });
  if (err) throw new HttpError(400, err);
  if (X.nobody(body.engineerName)) body.engineerName = 'Unassigned'; else await assertMember(body.engineerName);
  if (!X.nobody(body.engineerName)) Object.assign(body, { assignedAt: new Date(), assignmentHistory: [{ name: body.engineerName, by: req.user.name, at: new Date() }] });
  const p = await Project.create({ ...body, id: await freeId(Project, 'exec_projects', { idPrefix: 'PRJ', idStart: 1000 }), createdBy: req.user.name });
  X.member(p.engineerName, { type: 'assigned', title: 'New project assigned', message: `${p.projectName} has been assigned to you.`, link: X.siteLink(p.id) });
  send(res, p, 201);
}));

// Edit / reassign. The member hears about a new site, new instructions and changed details.
const EDITABLE = ['projectName', 'clientName', 'location', 'engineerName', 'startDate', 'dueDate', 'scope', 'priority', 'instructions', 'status'];
const WORDS = { projectName: 'name', clientName: 'client', location: 'location', scope: 'scope of work', instructions: 'work instructions', startDate: 'start date', dueDate: 'expected completion date', priority: 'priority' };
router.patch('/projects/:id', handle(async (req, res) => {
  headOnly(req, 'edit a project');
  const p = await site(req);
  let b = {};
  for (const k of EDITABLE) if (req.body && req.body[k] !== undefined) b[k] = text(req.body[k]);
  b = settle(b, req.body && req.body._was, p, { projectName: 'Project name', dueDate: 'Expected completion', engineerName: 'Team member' });
  const err = check(b, RULES, { partial: true, labels: { projectName: 'Project name', dueDate: 'Expected completion' } });
  if (err) throw new HttpError(400, err);
  const start = b.startDate ?? p.startDate, due = b.dueDate ?? p.dueDate;
  if (start && due && due < start) throw new HttpError(400, 'Expected completion cannot be before the start date.');
  if ('engineerName' in b && X.nobody(b.engineerName)) b.engineerName = 'Unassigned';
  const moved = 'engineerName' in b && b.engineerName !== p.engineerName;
  if (moved) {
    if (!X.nobody(b.engineerName)) { await assertMember(b.engineerName); b.assignedAt = new Date(); }
    b.assignmentHistory = [...(p.assignmentHistory || []), { name: b.engineerName, by: req.user.name, at: new Date() }];
  }
  const doc = await save(Project, p, b);
  const link = X.siteLink(doc.id), n = doc.projectName;
  if (moved) {
    X.member(doc.engineerName, { type: 'assigned', title: `Project assigned to you (${n})`, message: `${n} has been assigned to you.`, link });
    X.member(p.engineerName, { type: 'reassigned', title: 'Project reassigned', message: `${n} has been moved to another team member.` });
    if (doc.handoverRef && !X.nobody(doc.engineerName)) await tellSales(doc.handoverRef, req, 'Project assigned', `${n} assigned to ${doc.engineerName}`);
  } else {
    const changed = Object.keys(WORDS).filter((k) => k in b && (p[k] || '') !== (doc[k] || ''));
    if (changed.includes('instructions')) X.member(doc.engineerName, { type: 'instructions', title: `New work instructions – ${n}`, message: (doc.instructions || '').slice(0, 140), link });
    else if (changed.length) X.member(doc.engineerName, { type: 'update', title: `Project updated – ${n}`, message: `Updated: ${changed.map((k) => WORDS[k]).join(', ')}`, link });
    if (b.status && b.status !== p.status) X.member(doc.engineerName, { type: 'status', title: 'Project status changed', message: `${n}: ${p.status} → ${doc.status}`, link });
  }
  send(res, doc);
}));

router.patch('/projects/:id/status', handle(async (req, res) => {
  const p = await site(req), status = req.body && req.body.status;
  if (!X.STATUS.includes(status)) throw new HttpError(400, `Status must be one of: ${X.STATUS.join(', ')}.`);
  const doc = await save(Project, p, { status });
  if (status !== p.status) {
    const n = { type: 'status', title: 'Project status changed', link: X.siteLink(p.id) }, move = `${p.projectName}: ${p.status} → ${status}`;
    if (isHead(req)) X.member(p.engineerName, { ...n, message: move }); else X.heads({ ...n, message: `${req.user.name} changed ${move}` });
  }
  send(res, doc);
}));

router.post('/projects/:id/comments', handle(async (req, res) => {
  const p = await site(req), said = text(req.body && req.body.text);
  if (!said) throw new HttpError(400, 'Write a message first.');
  if (said.length > 2000) throw new HttpError(400, 'The message is too long.');
  const doc = await save(Project, p, { comments: [...(p.comments || []), { by: req.user.name, role: isHead(req) ? 'Head' : 'Team', text: said, reportId: text(req.body.reportId), at: new Date() }] });
  const n = { type: 'comment', message: `${p.projectName}: ${said.slice(0, 120)}`, link: X.siteLink(p.id) };
  if (isHead(req)) X.member(p.engineerName, { ...n, title: `New instruction from ${req.user.name}` }); else X.heads({ ...n, title: `Reply from ${req.user.name}` });
  send(res, doc, 201);
}));

// ---- Work schedule of a project (Head) ----
const DATE = /^\d{4}-\d{2}-\d{2}$/;
router.put('/projects/:id/work-schedule', handle(async (req, res) => {
  headOnly(req, 'save a work schedule');
  const p = await site(req), b = req.body || {}, day = (v) => (DATE.test(v || '') ? v : '');
  const activities = (Array.isArray(b.activities) ? b.activities : []).slice(0, 200).map((a) => ({ activity: text(a.activity), description: text(a.description), start: day(a.start), end: day(a.end), remarks: text(a.remarks) })).filter((a) => a.activity || a.start || a.description);
  if (!activities.length) throw new HttpError(400, 'Add at least one activity.');
  const bad = activities.find((a) => !a.activity || (a.start && a.end && a.end < a.start));
  if (bad) throw new HttpError(400, bad.activity ? `${bad.activity}: the end date is before the start date.` : 'Every activity needs a name.');
  const workSchedule = { ...Object.fromEntries(['subtitle', 'totalArea', 'scopeOfWork', 'scheduleRef', 'revision'].map((k) => [k, text(b[k])])), dateOfIssue: day(b.dateOfIssue), startDate: day(b.startDate), completion: day(b.completion), activities, notes: (Array.isArray(b.notes) ? b.notes : []).map(text).filter(Boolean).slice(0, 50), savedBy: req.user.name, savedAt: new Date() };
  send(res, await save(Project, p, { workSchedule }));
}));

// ---- Daily tasks ----
const taskOf = (p, req) => { const t = (p.dailyTasks || []).find((x) => x.id === req.params.task); if (!t) throw new HttpError(404, 'Task not found.'); return t; };
const setTask = (p, t, patch) => save(Project, p, { dailyTasks: p.dailyTasks.map((x) => (x.id === t.id ? { ...x, ...patch } : x)) });
router.post('/projects/:id/tasks', handle(async (req, res) => {
  headOnly(req, 'assign tasks');
  const p = await site(req), b = req.body || {}, title = text(b.title);
  if (!title) throw new HttpError(400, 'Enter a task title.');
  const err = check(b, { assignee: ['required'], dueDate: ['date'] }, { labels: { assignee: 'Team member' } });
  if (err) throw new HttpError(400, err);
  await assertMember(b.assignee);
  const t = { id: crypto.randomUUID(), title, details: text(b.details), dueDate: text(b.dueDate), status: 'To Do', assignee: b.assignee, createdBy: req.user.name, createdAt: new Date(), history: [] };
  const doc = await save(Project, p, { dailyTasks: [...(p.dailyTasks || []), t] });
  X.member(t.assignee, { type: 'task', title: 'New task assigned', message: `${title} — ${p.projectName}`, link: X.siteLink(p.id) });
  send(res, doc, 201);
}));
router.patch('/projects/:id/tasks/:task', handle(async (req, res) => {
  const p = await site(req), t = taskOf(p, req), b = req.body || {}, link = X.siteLink(p.id);
  if (!isHead(req) && (t.assignee !== req.user.name || Object.keys(b).some((k) => k !== 'status'))) throw new HttpError(403, 'You can only update the status of your own tasks.');
  const patch = {};
  if (b.title !== undefined) { if (!text(b.title)) throw new HttpError(400, 'Enter a task title.'); patch.title = text(b.title); }
  if (b.details !== undefined) patch.details = text(b.details);
  if (b.dueDate !== undefined) { const err = check(b, { dueDate: ['date'] }); if (err) throw new HttpError(400, err); patch.dueDate = text(b.dueDate); }
  if (b.status !== undefined) {
    if (!X.TASK_STATUS.includes(b.status)) throw new HttpError(400, `Status must be one of: ${X.TASK_STATUS.join(', ')}.`);
    patch.status = b.status; patch.completedAt = b.status === 'Done' ? new Date() : null;
    if (b.status !== t.status && !isHead(req)) X.heads({ type: 'task', title: 'Task updated', message: `${req.user.name}: "${t.title}" → ${b.status} (${p.projectName})`, link });
  }
  if (b.assignee !== undefined && b.assignee !== t.assignee) {
    await assertMember(b.assignee);
    patch.assignee = b.assignee; patch.history = [...(t.history || []), { from: t.assignee, to: b.assignee, by: req.user.name, at: new Date() }];
    X.member(b.assignee, { type: 'task', title: 'Task assigned to you', message: `${t.title} — ${p.projectName}`, link });
    X.member(t.assignee, { type: 'task', title: 'Task reassigned', message: `"${t.title}" has been moved to another team member.` });
  }
  send(res, await setTask(p, t, patch));
}));
router.delete('/projects/:id/tasks/:task', handle(async (req, res) => {
  headOnly(req, 'delete tasks');
  const p = await site(req), t = taskOf(p, req);
  send(res, await save(Project, p, { dailyTasks: p.dailyTasks.filter((x) => x.id !== t.id) }));
}));

// ---- Handovers from Sales ----
const myHandovers = async (req) => (teamOnly(req) ? { ref: { $in: (await Project.find({ engineerName: req.user.name })).map((p) => p.handoverRef).filter(Boolean) } } : {});
// Record a step on the handover, and mostly tell the salesperson too.
async function logHandover(ref, req, title, message, set = {}) {
  if (Handover.remote) return null; // the original portal records these steps itself
  const h = await Handover.findOne({ ref });
  return h && save(Handover, h, { ...set, activity: [...(h.activity || []), { by: req.user.name, title, text: message, at: new Date() }] });
}
async function tellSales(ref, req, title, message, set = {}) {
  const h = await logHandover(ref, req, title, message, set);
  if (!h) return null;
  notify('sales', { userName: h.salesManager || h.salespersonName, roles: ['Sales Head'], type: 'project', title: `${title} — ${ref}`, message, link: `/sales/order-confirmation?open=${ref}` });
  return h;
}
router.get('/handovers', handle(async (req, res) => send(res, await Handover.find(await myHandovers(req)).sort({ createdAt: -1 }).limit(2000))));
router.get('/handovers/:id', handle(async (req, res) => send(res, await need(Handover, req, 'ref', await myHandovers(req), 'Handover'))));
router.post('/handovers/:id/review', handle(async (req, res) => {
  headOnly(req, 'accept or reject handovers');
  const h = await need(Handover, req, 'ref', {}, 'Handover'), { decision } = req.body || {}, reason = text(req.body && req.body.reason);
  if (!['Accepted', 'Rejected'].includes(decision)) throw new HttpError(400, 'Choose Accepted or Rejected.');
  if (h.status !== 'Submitted') throw new HttpError(400, `This handover is already ${h.status.toLowerCase()}.`);
  if (decision === 'Rejected' && !reason) throw new HttpError(400, 'Give a reason for rejecting.');
  const project = decision === 'Accepted' ? await X.projectFor(h, req.user.name) : null;
  const doc = await tellSales(h.ref, req, `Handover ${decision.toLowerCase()}`, `${h.clientName || h.projectName}${reason ? `: ${reason}` : ` · by ${req.user.name}`}`, { status: decision, reviewedBy: req.user.name, reviewedAt: new Date(), rejectReason: decision === 'Rejected' ? reason : '', projectId: project ? project.id : undefined });
  res.json({ success: true, data: doc, projectId: project ? project.id : null });
}));
router.post('/handovers/:id/comments', handle(async (req, res) => {
  const h = await need(Handover, req, 'ref', await myHandovers(req), 'Handover'), said = text(req.body && req.body.text);
  if (!said) throw new HttpError(400, 'Write a comment first.');
  send(res, await tellSales(h.ref, req, 'Comment from Execution', `${req.user.name}: ${said}`), 201);
}));

// ---- Material requests: team member → Execution Head → Procurement ----
const MATERIAL = { material: ['required'], category: [['Sheet Material', 'Steel Material', 'Civil Material']], qty: ['amount'], neededBy: ['date'] };
const MATERIAL_LABELS = { material: 'Material / item', qty: 'Quantity', neededBy: 'Needed by' };
const MATERIAL_FIELDS = ['category', 'material', 'spec', 'qty', 'unit', 'neededBy', 'notes', 'boq'];
const myMaterials = async (req) => (teamOnly(req) ? { $or: [{ requestedBy: req.user.name }, { projectId: { $in: (await Project.find(mySites(req))).map((p) => p.id) } }] } : {});
const logged = (m, to, req, note) => [...(m.statusLog || []), { to, by: req.user.name, portal: 'execution', note, at: new Date() }];
const toProcurement = (m) => notify('procurement', { roles: ['Purchase Manager', 'Accounts Manager'], type: 'material', title: 'New material request', message: `${m.ref} · ${m.material}${m.qty ? ` · ${m.qty} ${m.unit || ''}` : ''} (${m.projectName})`, link: `/procurement/material-requests?open=${m.ref}` });
const materialInput = (b, partial) => {
  const body = Object.fromEntries(MATERIAL_FIELDS.filter((k) => b && b[k] !== undefined).map((k) => [k, k === 'boq' ? b.boq : k === 'qty' ? (text(b.qty) === '' ? 0 : b.qty) : text(b[k])]));
  if ('boq' in body && (!Array.isArray(body.boq) || body.boq.some((f) => !f || !f.id))) throw new HttpError(400, 'Attach the BOQ again.');
  const err = check(body, MATERIAL, { partial, labels: MATERIAL_LABELS });
  if (err) throw new HttpError(400, err);
  if ('qty' in body) body.qty = num(body.qty);
  return body;
};
const waiting = (m) => { if (m.status !== 'Pending Head Approval') throw new HttpError(400, `This request is already "${m.status}".`); };

router.get('/materials', handle(async (req, res) => {
  const q = req.query.projectId ? { projectId: String(req.query.projectId) } : {};
  send(res, await Material.find({ $and: [q, await myMaterials(req)] }).sort({ createdAt: -1 }).limit(2000));
}));
router.get('/materials/:id', handle(async (req, res) => send(res, await need(Material, req, 'ref', await myMaterials(req), 'Request'))));
router.post('/materials', handle(async (req, res) => {
  const b = req.body || {}, p = await Project.findOne({ $and: [{ id: String(b.projectId || '') }, mySites(req)] });
  if (!p) throw new HttpError(400, 'Choose a project.');
  if (!isHead(req) && p.engineerName !== req.user.name) throw new HttpError(403, 'Only the Execution Head or the assigned team member can request materials for this project.');
  const body = materialInput(b), head = isHead(req), status = head ? 'Pending Approval' : 'Pending Head Approval';
  const m = await Material.create({
    ...body, ref: await freeId(Material, 'exec_materials', { idPrefix: () => `MR-${ymd().slice(0, 4)}`, pad: 3, idField: 'ref' }),
    projectId: p.id, projectName: p.projectName, handoverRef: p.handoverRef, engineerName: p.engineerName, requestedBy: req.user.name, requestedDate: ymd(), status, forwarded: head,
    statusLog: logged({}, status, req, head ? 'Raised by the Execution Head and sent to Procurement' : 'Request raised, waiting for the Execution Head'),
  });
  if (head) toProcurement(m); else X.heads({ type: 'material', title: 'Material request — approval needed', message: `${req.user.name}: ${m.material}${m.qty ? ` · ${m.qty} ${m.unit || ''}` : ''} (${p.projectName})`, link: `/execution/material-requests?open=${m.ref}` });
  send(res, m, 201);
}));
router.patch('/materials/:id', handle(async (req, res) => {
  const m = await need(Material, req, 'ref', await myMaterials(req), 'Request');
  const keys = Object.keys(req.body || {}).filter((k) => k !== '_was');
  // The BOQ can be added later by anyone working on that site; the rest is for the Head to edit.
  if (keys.length === 1 && keys[0] === 'boq') {
    return send(res, await save(Material, m, materialInput(req.body, true)));
  }
  headOnly(req, 'edit a request'); waiting(m);
  return send(res, await save(Material, m, { ...settle(materialInput(req.body, true), req.body._was, m, MATERIAL_LABELS), statusLog: logged(m, m.status, req, 'Edited by the Execution Head') }));
}));
router.post('/materials/:id/decision', handle(async (req, res) => {
  headOnly(req, 'approve or reject material requests');
  const m = await need(Material, req, 'ref', {}, 'Request'), b = req.body || {}, reason = text(b.reason);
  if (!['Approved', 'Rejected'].includes(b.decision)) throw new HttpError(400, 'Choose Approved or Rejected.');
  waiting(m);
  if (b.decision === 'Rejected' && !reason) throw new HttpError(400, 'Give a reason for rejecting.');
  const yes = b.decision === 'Approved', edits = yes ? settle(materialInput(b, true), b._was, m, MATERIAL_LABELS) : {}, status = yes ? 'Pending Approval' : 'Rejected';
  const doc = await save(Material, m, { ...edits, status, forwarded: yes, rejectReason: yes ? '' : reason, statusLog: logged(m, status, req, yes ? 'Approved by the Execution Head and sent to Procurement' : `Rejected by the Execution Head: ${reason}`) });
  if (yes) toProcurement(doc);
  if (doc.requestedBy !== req.user.name) X.member(doc.requestedBy, { type: 'material', title: `Material request ${yes ? 'approved' : 'rejected'}`, message: yes ? `${doc.material}: approved and sent to Procurement.` : `${doc.material}: ${reason}`, link: X.siteLink(doc.projectId) });
  send(res, doc);
}));
router.delete('/materials/:id', handle(async (req, res) => {
  const m = await need(Material, req, 'ref', await myMaterials(req), 'Request');
  if (!isHead(req) && m.requestedBy !== req.user.name) throw new HttpError(403, 'Only the requester can withdraw this request.');
  if (!['Pending Head Approval', 'Pending Approval'].includes(m.status)) throw new HttpError(400, `A request that is "${m.status}" can no longer be withdrawn.`);
  await Material.findOneAndDelete({ _id: m._id });
  res.json({ success: true });
}));

// ---- Daily site updates ----
const myReports = (req) => (teamOnly(req) ? { engineerName: req.user.name } : {});
router.post('/daily-reports', handle(async (req, res) => {
  const b = req.body || {}, p = await Project.findOne({ $and: [{ id: String(b.projectId || '') }, mySites(req)] });
  if (!p) throw new HttpError(400, 'Select a site / project.');
  if (!isHead(req) && p.engineerName !== req.user.name) throw new HttpError(403, 'This site is not assigned to you.');
  if (p.status === 'Completed') throw new HttpError(400, 'This project is completed.');
  const acts = (v) => (Array.isArray(v) ? v.filter((x) => X.ACTIVITIES.includes(x)) : []);
  const words = Object.fromEntries(['notes', 'workCompleted', 'tomorrowNotes', 'materialRequired', 'issues', 'remarks'].map((k) => [k, text(b[k]).slice(0, 4000)]));
  const todaysWork = acts(b.todaysWork);
  if (!todaysWork.length && !words.notes && !words.workCompleted) throw new HttpError(400, "Select today's work or write what was done.");
  const err = check(b, { status: [X.STATUS], materialStatus: [X.MATERIAL_STATUS] }, { labels: { status: 'Project status' } });
  if (err) throw new HttpError(400, err);
  const photos = (Array.isArray(b.photos) ? b.photos : []).filter((f) => f && f.id).slice(0, 20), status = b.status || p.status;
  const r = await DailyReport.create({
    id: await freeId(DailyReport, 'exec_daily_reports', { idPrefix: 'DR', idStart: 1000 }), engineerName: req.user.name, projectId: p.id, projectName: p.projectName, siteName: p.projectName, clientName: p.clientName, location: p.location,
    date: ymd(), todaysWork, tomorrowPlan: acts(b.tomorrowPlan), ...words, materialStatus: words.materialRequired ? b.materialStatus || 'Required' : '', status, photos,
  });
  if (status !== p.status) await save(Project, p, { status });
  if (p.handoverRef) await logHandover(p.handoverRef, req, 'Daily update', `${r.date} — ${status}`);
  await Notification.deleteMany({ onceKey: `site-update:${p.id}:${r.date}` }); // the reminder is answered
  if (!isHead(req)) {
    const link = `/execution/daily-reports?open=${r.id}`;
    X.heads({ type: 'report', title: `Daily update: ${p.projectName}`, message: `${req.user.name} submitted today's update${photos.length ? ` with ${photos.length} photo(s)` : ''}.`, link });
    if (r.materialStatus === 'Required') X.heads({ type: 'material', title: `Material requested – ${p.projectName}`, message: `${req.user.name}: ${r.materialRequired}`, link });
    if (status !== p.status) X.heads({ type: 'status', title: 'Project status changed', message: `${p.projectName}: ${p.status} → ${status}`, link: X.siteLink(p.id) });
  }
  send(res, r, 201);
}));
router.post('/daily-reports/:id/material', handle(async (req, res) => {
  headOnly(req, 'change the material status');
  const r = await need(DailyReport, req), to = req.body && req.body.status;
  if (!X.MATERIAL_STATUS.includes(to)) throw new HttpError(400, `Status must be one of: ${X.MATERIAL_STATUS.join(', ')}.`);
  if (!r.materialRequired) throw new HttpError(400, 'No material was requested in this update.');
  const doc = await save(DailyReport, r, { materialStatus: to, materialHistory: [...(r.materialHistory || []), { from: r.materialStatus, to, by: req.user.name, at: new Date() }] });
  X.member(r.engineerName, { type: 'material', title: `Material ${to.toLowerCase()}`, message: `${r.projectName}: ${r.materialRequired}`, link: `/execution/my-updates?open=${r.id}` });
  send(res, doc);
}));
crud(router, 'daily-reports', DailyReport, { scope: myReports, can: { update: () => false, remove: isHead } });

// ---- Work schedules shared with a team member ----
crud(router, 'work-schedules', WorkSchedule, {
  idPrefix: 'WS', pad: 3, scope: (req) => (teamOnly(req) ? { assignee: req.user.name } : {}),
  can: { create: isHead, update: isHead, remove: isHead },
  labels: { projectId: 'Project', assignee: 'Team member' }, rules: { projectId: ['required'], assignee: ['required'], workDetails: ['required'], startDate: ['date'], completionDate: ['date'] },
  before: {
    async create(body) {
      if (body.projectId) { const p = await Project.findOne({ id: body.projectId }); if (!p) throw new HttpError(400, 'Choose a project.'); body.projectName = p.projectName; }
      if (body.assignee) await assertMember(body.assignee);
      if (body.startDate && body.completionDate && body.completionDate < body.startDate) throw new HttpError(400, 'Expected completion cannot be before the start date.');
    },
  },
  after: { create(s, req) { X.member(s.assignee, { type: 'schedule', title: `New work schedule — ${s.projectName}`, message: `${req.user.name} shared a work schedule${s.startDate ? ` starting ${s.startDate}` : ''}${s.completionDate ? `, due ${s.completionDate}` : ''}.`, link: '/execution/my-sites' }); } },
});

// ---- Design requests raised by Execution ----
// Everyone in Execution follows all of them, whoever raised the request.
const myDesigns = () => ({ source: 'execution' });
router.get('/design-requests', handle(async (req, res) => send(res, await DesignRequest.find(myDesigns(req)).sort({ createdAt: -1 }).limit(2000))));
router.get('/design-requests/:id/files', handle(async (req, res) => {
  const r = await need(DesignRequest, req, 'id', myDesigns(req), 'Request');
  send(res, await Submittal.find({ requestId: r.id }).sort({ createdAt: -1 }));
}));
router.post('/design-requests', handle(async (req, res) => {
  const body = pickFields(DesignRequest, req.body, ['id', 'status', 'assignedDesigner', 'history', 'feedback', 'approvedFiles', 'comments', 'source', 'sourceUser']);
  if (!text(body.designType)) throw new HttpError(400, 'Design Requirement is required.');
  send(res, await raise({ ...body, requestFrom: 'Project Team' }, req.user, 'execution'), 201);
}));

// ---- Dashboard ----
router.get('/dashboard', handle(async (req, res) => {
  const today = ymd();
  const [found, handovers, reports] = await Promise.all([Project.find(mySites(req)), Handover.find(await myHandovers(req)).sort({ createdAt: -1 }), DailyReport.find(myReports(req)).sort({ createdAt: -1 })]);
  const projects = await withActivity(found), todays = reports.filter((r) => r.date === today);
  const open = (h) => ['Submitted', 'Under Review'].includes(h.status);
  const latest = [...new Map([...reports].reverse().map((r) => [r.projectId, r])).values()];
  res.json({
    success: true, today,
    projects: { total: projects.length, completed: projects.filter((p) => p.status === 'Completed').length, inProgress: projects.filter((p) => p.status === 'Work In Progress').length, delayed: projects.filter((p) => X.isDelayed(p, today)).length },
    handoversPending: handovers.filter(open).length, handovers: handovers.filter(open),
    updatesToday: todays.length, todays,
    pending: projects.filter((p) => p.status !== 'Completed' && !X.nobody(p.engineerName) && !p.updatedToday).map((p) => ({ id: p.id, projectName: p.projectName, engineerName: p.engineerName })),
    sites: projects.map((p) => ({ id: p.id, projectName: p.projectName, location: p.location, engineerName: p.engineerName, status: p.status, overdue: p.overdue, updatedToday: p.updatedToday, lastUpdate: p.lastUpdate, dueDate: p.dueDate })),
    openMaterial: latest.filter((r) => r.materialRequired && r.materialStatus !== 'Delivered'),
  });
}));

module.exports = router;
