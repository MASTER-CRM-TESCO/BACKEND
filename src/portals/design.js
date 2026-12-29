// The Design module on the records of the original Design CRM.
const express = require('express');
const portalApi = require('../lib/portalApi');
const { handle, HttpError } = require('../lib/crud');
const { check } = require('../lib/validate');
const { ymd } = require('../lib/dates');
const { link, sendFile } = require('./core');
const { remoteModel } = require('./remoteModel');
const { waiting, fileChanges, bytes, inMb } = require('./files');
const { RULES, LABELS, PRIORITY } = require('../lib/designRequests');

const text = (v) => String(v ?? '').trim();
const enc = encodeURIComponent;
const ROLES = { design_head: 'Design Head', design_team: 'Design Team' };
// Loaded when needed: it uses this file as well.
const salesDesign = () => require('./salesDesign');
const isHead = (L) => L.session.role === 'Design Head';

// ---- The Design CRM's fields in Master CRM's words ----
const STATUS = {
  'Pending Review': 'Waiting Review', 'Submitted for Approval': 'Waiting Review', Resubmitted: 'Waiting Review', 'Under Review': 'Waiting Review',
  'Changes Requested': 'Revision', 'Revision Requested': 'Revision', 'Rework Required': 'Revision', Revision: 'Revision',
};
// "2026-01-05 07:10" is the portal server's UTC time.
const when = (t) => { const s = text(t), d = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s) ? new Date(`${s.replace(' ', 'T')}Z`) : s ? new Date(s) : null; return d && !Number.isNaN(+d) ? d.toISOString() : null; };
const fileOf = (f, path = '/design/original/files') => ({ id: f.fileId || '', name: f.name || f.fileName || 'File', size: bytes(f.size || f.fileSize), type: f.type || f.fileType || '', ...(f.fileId ? { path: `${path}/${enc(f.fileId)}` } : {}) });

function requestOf(r, revisions = [], filePath) {
  const mine = revisions.filter((v) => (v.requestId ? v.requestId === r.id : v.project && v.project === r.projectName));
  return {
    _id: String(r._id), id: r.id, projectName: r.projectName || '', clientName: r.customerName || '', leadId: r.leadId || '', projectType: r.projectType || '', designType: r.requirement || '', service: r.service || '',
    requestedBy: r.requestedBy || '', location: r.location || '', budget: r.budget || '', timeline: r.timeline || '', description: r.description || '', instructions: r.instructions || '', notes: '',
    requestFrom: r.requestFrom || (r.source === 'sales' ? 'Sales Team' : ['procurement', 'execution'].includes(r.source) ? 'Project Team' : ''),
    source: ['procurement', 'execution', 'sales'].includes(r.source) ? r.source : 'design', sourceUser: r.requestedByUser || '', projectId: r.procurementProjectId || r.execProjectId || r.projectId || '', projectCode: r.procurementProjectCode || '', handoverRef: r.handoverRef || '',
    assignedDesigner: r.assignedDesigner || 'Unassigned', assignedUserId: r.assignedUserId || '', assignedDate: r.assignedDate || '', dueDate: r.dueDate || '', estHours: r.estHours || '', priority: r.priority || 'Medium',
    status: STATUS[r.status] || r.status || 'New', portalStatus: r.status || 'New', attachments: (r.attachments || []).map((f) => fileOf(f, filePath)), approvedFiles: (r.approvedFiles || []).map((f) => fileOf(f, filePath)),
    approvedBy: r.approvedBy || '', approvedDate: r.approvedDate || '', submittedBy: r.submittedBy || '', submittedAt: when(r.submittedAt), submissionCount: r.submissionCount || 0,
    feedback: (r.feedback || []).map((f) => ({ by: f.by || '', role: f.role || '', action: f.action || '', text: f.text || '', at: when(f.time) })),
    comments: (r.comments || []).map((c) => ({ by: c.sender || '', role: c.role || '', text: c.text || '', at: when(c.time) })),
    history: (r.history || []).map((h) => ({ title: h.title || '', desc: h.desc || '', by: '', at: when(h.time) })),
    revisions: mine.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))).map((v) => ({ rev: v.revNumber || v.id, status: v.status || '', comments: v.comments || '', by: v.requestedBy || '', designer: v.designer || '', oldVersion: v.oldVersion || '', newVersion: v.newVersion || '', date: v.date || '', dueDate: v.dueDate || '' })),
    createdAt: r.createdAt, updatedAt: r.updatedAt,
  };
}
// Form fields the Design Head may change, and their names in the portal.
const EDIT = { requestFrom: 'requestFrom', clientName: 'customerName', projectName: 'projectName', projectType: 'projectType', designType: 'requirement', service: 'service', priority: 'priority', requestedBy: 'requestedBy', leadId: 'leadId', dueDate: 'dueDate', location: 'location', budget: 'budget', timeline: 'timeline', description: 'description', instructions: 'instructions' };
const toPortal = (b) => Object.fromEntries(Object.entries(EDIT).filter(([k]) => b[k] !== undefined).map(([k, p]) => [p, b[k]]));

// A name can change in Team Accounts while the account stays the same, so the portal's own link
// to the account decides whose task it is.
const seenBy = (L, r) => (r.assignedUserId && r.assignedUserId === L.session.id ? { ...r, assignedDesigner: L.session.name } : r);

async function upload(L, ref, entity, entityId) {
  const f = await waiting(L, ref);
  const q = new URLSearchParams({ entity, entityId, uploadedBy: L.session.name, name: f.name, type: f.type });
  const r = await L.raw(`/files/stream?${q}`, { method: 'POST', body: f.stream(), headers: { 'Content-Type': 'application/octet-stream' } });
  const json = await r.json().catch(() => ({}));
  if (r.status === 401) throw L.portal.api.ended();
  if (!r.ok || !json.fileId) throw new HttpError(r.status >= 400 && r.status < 500 ? r.status : 502, json.message || `The Design CRM did not accept “${f.name}”.`);
  return { ...f, fileId: json.fileId, link: { name: f.name, size: inMb(f.size), type: f.type, fileId: json.fileId } };
}
const uploadAll = async (L, refs, entity, id) => { const out = []; for (const x of refs) out.push(await upload(L, x, entity, id)); return out; };

async function editRequest(L, prev, set) {
  const { added, removed } = 'attachments' in set ? fileChanges(prev.attachments, set.attachments) : { added: [], removed: [] };
  const files = await uploadAll(L, added, 'request', prev.id);
  const doc = await L.write('PUT', `/requests/${enc(prev.id)}/edit`, { ...toPortal(set), addAttachments: files.map((f) => f.link), removeFileIds: removed.map((f) => f.id) });
  await Promise.all(files.map((f) => f.done()));
  return requestOf(doc, await L.get('/revisions'));
}

const KIND = { pdf: 'PDF', dwg: 'AutoCAD', dxf: 'AutoCAD', skp: '3D Model', fbx: '3D Model', std: 'STAAD', zip: 'ZIP Archive', rar: 'ZIP Archive', jpg: 'Image', jpeg: 'Image', png: 'Image', gif: 'Image', bmp: 'Image', webp: 'Image' };
const kind = (name) => KIND[String(name).split('.').pop().toLowerCase()] || 'File';

const models = {
  DesignRequest: remoteModel({
    async list(L) { const [rows, revs] = await Promise.all([L.get('/requests'), L.get('/revisions')]); const all = rows.map((r) => requestOf(r, revs)); await salesDesign().noted(all); return all.map((r) => seenBy(L, r)); },
    update: editRequest,
    async remove(L, r) { await L.write('DELETE', `/requests/${enc(r.id)}`); if (r.source === 'sales') await salesDesign().gone(r.id); },
  }),
  DesignSubmittal: remoteModel({
    remove: async () => {}, // the portal keeps what was handed in, also after its request is deleted
    list: async (L) => (await L.get('/submittals')).map((s) => ({
      _id: String(s._id), id: s.id, requestId: s.reqId || '', projectName: s.projectName || '', category: s.deliverable || '', deliverable: s.deliverable || '', version: s.version || '', remarks: s.notes || '',
      file: { ...fileOf(s), type: s.fileType || '' }, submittedBy: s.submittedBy || '', status: s.status || '', createdAt: s.createdAt || when(s.submittedDate), updatedAt: s.updatedAt,
    })),
  }),
  Designer: remoteModel({
    list: async (L) => (await L.get('/designers')).map((d) => ({ _id: String(d._id), id: d.id, name: d.name, role: d.role || '', exp: d.experience || '', availability: d.availability || 'Full-time', phone: d.phone || '', email: d.email || '', employeeId: d.employeeId || '', status: d.active === false ? 'Inactive' : 'Active', createdAt: d.createdAt, updatedAt: d.updatedAt })),
    create: async (L, d) => { const r = await L.write('POST', '/designers', { name: d.name, role: d.role || '', experience: d.exp || '', availability: d.availability || 'Full-time', status: 'Available', workload: 0, currentTasks: 0, availableCapacity: '40 hrs' }); return { ...d, _id: String(r._id), id: r.id, createdAt: r.createdAt }; },
    async update(L, d, set) {
      const { exp, status, ...rest } = set;
      await L.write('PUT', `/designers/${enc(d.id)}`, { ...rest, ...(exp !== undefined ? { experience: exp } : {}), ...(status ? { active: status !== 'Inactive' } : {}) });
      return set;
    },
    remove: (L, d) => L.write('DELETE', `/designers/${enc(d.id)}`),
  }),
  DesignDocument: remoteModel({
    // Older drawings are kept in a list of their own there; here they stand among the documents.
    async list(L) {
      const [docs, drawings] = await Promise.all([L.get('/documents'), L.get('/drawings')]);
      const of = (from, d, more) => ({ _id: String(d._id), id: d.id, from, name: d.name || d.id, projectName: d.project || '', version: d.version || '', uploadDate: d.date || '', file: fileOf({ ...d, name: d.name }), createdAt: d.createdAt, updatedAt: d.updatedAt, ...more });
      return [...docs.map((d) => of('documents', d, { category: d.category || '', uploadedBy: d.uploadedBy || '' })), ...drawings.map((d) => of('drawings', d, { category: d.folder || '2D Drawings', uploadedBy: d.designer || '' }))];
    },
    async create(L, d) {
      const f = await upload(L, d.file, 'document', '');
      const r = await L.write('POST', '/documents', { name: d.name || f.name, category: d.category, project: d.projectName || '', uploadedBy: L.session.name, version: d.version, date: d.uploadDate, fileId: f.fileId });
      await f.done();
      return { ...d, _id: String(r._id), id: r.id, file: fileOf({ ...f.link, fileId: f.fileId }), createdAt: r.createdAt };
    },
    async update(L, d, set) { const { projectName, uploadDate, file, ...rest } = set; await L.write('PUT', `/${d.from}/${enc(d.id)}`, { ...rest, ...(projectName !== undefined ? { project: projectName } : {}) }); return set; },
    remove: (L, d) => L.write('DELETE', `/${d.from}/${enc(d.id)}`),
  }),
};

// ---- What people do with a request ----
const router = express.Router();
const send = (res, data, status = 200) => res.status(status).json({ success: true, data });
const headOnly = (L) => { if (!isHead(L)) throw new HttpError(403, 'Only the Design Head can do this.'); };
// The request as it is in the portal at this moment, for people who may see it.
async function load(L, id) {
  L.fresh();
  const r = await models.DesignRequest.bound(L).findOne({ id });
  if (!r || (!isHead(L) && r.assignedDesigner !== L.session.name)) throw new HttpError(404, 'Request not found.');
  return r;
}
const act = (fn, status) => handle(async (req, res) => {
  const L = link(), r = await load(L, req.params.id);
  const doc = requestOf(await fn(L, r, req.body || {}), await L.get('/revisions'));
  await salesDesign().noted([doc]);
  send(res, seenBy(L, doc), status);
});
const path = (r, x) => `/requests/${enc(r.id)}/${x}`;

router.get('/original/files/:id', handle((req, res) => sendFile(res, `/files/${enc(req.params.id)}`)));

router.post('/requests', handle(async (req, res) => {
  const L = link(), b = req.body || {};
  headOnly(L);
  const err = check(b, RULES, { labels: LABELS });
  if (err) throw new HttpError(400, err);
  const refs = (b.attachments || []).filter((f) => f && f.id);
  // Checked before anything is saved.
  for (const f of refs) await waiting(L, f);
  const r = await L.write('POST', '/requests', {
    requestFrom: '', ...toPortal(b), requestedBy: text(b.requestedBy) || L.session.name, assignedDesigner: 'Unassigned', status: 'New', deliverables: [],
    history: [{ title: 'Request created', time: new Date().toISOString().slice(0, 16).replace('T', ' '), desc: `Created in Master CRM by ${L.session.name}` }],
  });
  const missed = [];
  let doc = r;
  for (const x of refs) {
    try { const f = await upload(L, x, 'request', r.id); doc = await L.write('POST', path(r, 'attachments'), f.link); await f.done(); } catch (e) { missed.push(`${x.name}: ${e.message}`); }
  }
  res.status(201).json({ success: true, data: requestOf(doc), ...(missed.length ? { warning: `${r.id} was created, but a file could not be attached. ${missed.join(' ')}` } : {}) });
}));

router.post('/requests/:id/assign', act(async (L, r, b) => {
  headOnly(L);
  const to = text(b.designer), reviewing = r.status === 'Waiting Review', off = !to || to === 'Unassigned';
  if (['Approved', 'Completed'].includes(r.status) || (reviewing && off)) throw new HttpError(400, `This request is ${r.status.toLowerCase()} and cannot be ${reviewing ? 'taken back' : 'reassigned'} now.`);
  const err = check(b, { dueDate: ['date'], priority: [PRIORITY] }, { labels: { dueDate: 'Due date' } });
  if (err) throw new HttpError(400, err);
  if (off) return L.write('PUT', path(r, 'designer'), { designerName: 'Unassigned' });
  const { users } = await L.get('/auth/users'), user = users.find((u) => u.name === to && u.role === 'design_team' && u.isActive !== false);
  if (!user && !(await L.get('/designers')).some((d) => d.name === to)) throw new HttpError(400, 'Choose a member of the design team.');
  // While a submission is being reviewed only the person changes; the submission stays.
  if (reviewing) return L.write('PUT', path(r, 'designer'), user ? { assigneeUserId: user._id } : { designerName: to });
  return L.write('POST', path(r, 'assign'), { ...(user ? { assigneeUserId: user._id } : {}), assigneeName: to, dueDate: b.dueDate || '', priority: b.priority || '', ...(text(b.estHours) ? { estHours: text(b.estHours) } : {}), notes: text(b.notes), notify: b.notify !== false });
}));

router.post('/requests/:id/start', act((L, r) => {
  if (r.status !== 'Assigned') throw new HttpError(400, 'Only an assigned task can be started.');
  return L.write('PUT', path(r, 'status'), { status: 'In Progress', note: `${L.session.name} commenced drafting work.` });
}));

router.post('/requests/:id/submit', act(async (L, r, b) => {
  if (!['Assigned', 'In Progress', 'Revision', 'Rejected'].includes(r.status)) throw new HttpError(400, r.status === 'Waiting Review' ? 'This design is already waiting for the Design Head.' : `This request is ${r.status.toLowerCase()}, so nothing can be submitted.`);
  const files = (Array.isArray(b.files) && b.files.length ? b.files : [b.file]).filter((f) => f && f.id);
  if (!files.length) throw new HttpError(400, 'Choose the design file.');
  if (!text(b.category)) throw new HttpError(400, 'Choose the deliverable category.');
  const by = L.session.name, remarks = text(b.remarks), done = await uploadAll(L, files, 'submittal', r.id);
  for (const f of done) await L.write('POST', '/submittals', { reqId: r.id, projectName: r.projectName, fileName: f.name, fileType: kind(f.name), fileSize: inMb(f.size, 2), deliverable: text(b.category), version: text(b.version) || `v${r.submissionCount + 1}.0`, submittedBy: by, notes: remarks, fileId: f.fileId, silent: true });
  const doc = await L.write('POST', path(r, 'submit'), { remarks, submittedBy: by });
  await Promise.all(done.map((f) => f.done()));
  return doc;
}, 201));

router.post('/requests/:id/review', act((L, r, b) => {
  headOnly(L);
  const remarks = text(b.remarks), step = { Approved: ['approve', { feedback: remarks }], Revision: ['request-changes', { remarks }], Rejected: ['reject', { reason: remarks }] }[b.decision];
  if (!step) throw new HttpError(400, 'Choose Approved, Revision or Rejected.');
  // The portal itself would take a second decision, so the state is checked here first.
  if (r.status !== 'Waiting Review') throw new HttpError(409, 'This design is not waiting for review any more. Refresh to see its current status.');
  if (b.decision !== 'Approved' && !remarks) throw new HttpError(400, 'Write what has to change.');
  return L.write('POST', path(r, step[0]), step[1]);
}));

router.post('/requests/:id/revision', act(async (L, r, b) => {
  headOnly(L);
  const comments = text(b.comments);
  if (!comments) throw new HttpError(400, 'Write what has to change.');
  if (r.assignedDesigner === 'Unassigned') throw new HttpError(400, 'Assign a designer first.');
  const all = await L.get('/revisions'), rev = `Rev ${all.filter((v) => v.project === r.projectName).length + 1}`;
  const last = (await L.get('/submittals')).filter((s) => s.reqId === r.id).sort((a, c) => String(c.createdAt).localeCompare(String(a.createdAt)))[0];
  await L.write('POST', '/revisions', { project: r.projectName, requestId: r.id, revNumber: rev, designer: r.assignedDesigner, requestedBy: L.session.name, dueDate: ymd(new Date(Date.now() + 2 * 864e5)), status: 'Pending', comments, oldVersion: last ? `${last.fileName} (${last.version})` : '', newVersion: 'Awaiting Submittal', date: ymd() });
  return L.write('PUT', path(r, 'status'), { status: 'In Progress', note: `Revision Requested (${rev}): ${comments}` });
}, 201));

router.post('/requests/:id/comments', act((L, r, b) => {
  if (!text(b.text)) throw new HttpError(400, 'Write a comment first.');
  return L.write('POST', path(r, 'comments'), { sender: L.session.name, role: L.session.role, text: text(b.text) });
}, 201));

// ---- Login accounts ----
const account = (u) => ({ _id: String(u._id), name: u.name, email: u.email || u.username, employeeId: u.employeeId || '', phone: '', designation: u.designation || '', isActive: u.isActive !== false, lastLoginAt: null, passwordSetAt: null, createdAt: u.createdAt, role: ROLES[u.role] });
const roleKey = (role) => Object.keys(ROLES).find((k) => ROLES[k] === role);
const team = {
  head: isHead,
  list: async (L) => (await L.get('/auth/users')).users.map(account),
  create: async (L, b) => account((await L.write('POST', '/auth/users', { name: text(b.name), email: b.email, password: b.password, role: roleKey(b.role), employeeId: text(b.employeeId), designation: text(b.designation), isActive: b.isActive !== false })).user),
  async update(L, u, b) {
    const set = Object.fromEntries(['name', 'email', 'employeeId', 'designation', 'isActive'].filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
    return account((await L.write('PUT', `/auth/users/${u._id}`, { ...set, ...(b.role ? { role: roleKey(b.role) } : {}) })).user);
  },
  password: (L, u, newPassword) => L.write('PUT', `/auth/users/${u._id}/password`, { newPassword }),
  remove: (L, u) => L.write('DELETE', `/auth/users/${u._id}`),
};

// ---- Notifications: the Design CRM's own ----
const notifications = {
  async list(L) {
    const head = isHead(L), rows = await L.get(`/notifications?audience=${head ? 'head' : 'team'}`);
    return rows.filter((n) => head || !n.designerName || n.designerName === L.session.name).map((n) => ({
      _id: String(n._id), type: { approval: 'approval', revision: 'alert' }[n.type] || 'task', title: n.title, message: n.message || n.desc, createdAt: n.createdAt, isRead: !!n.read,
      link: `/design/${head ? 'design-requests' : 'assigned-tasks'}${n.requestId ? `?open=${n.requestId}` : ''}`,
    }));
  },
  read: (L, id) => L.write('PUT', `/notifications/${enc(id)}/read`, { read: true }),
};

const api = portalApi({ name: 'Design CRM', env: 'DESIGN_API_URL', code: 'DESIGN_LOGIN', records: 'the Design CRM' });
module.exports = {
  id: 'design', name: 'Design CRM', api, models, router, team, notifications, requestOf, configured: () => api.configured(),
  async login(b) {
    const r = await api.send('/auth/login', { method: 'POST', body: { email: text(b.userId), password: String(b.password) }, safe: true });
    return { token: (r.json || {}).token, r };
  },
  who: ({ user }) => ({ id: String(user._id), name: user.name, email: user.email, employeeId: user.employeeId, role: user.isActive === false ? null : ROLES[user.role] }),
};
