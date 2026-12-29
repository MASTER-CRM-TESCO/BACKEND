// The Execution module on the records of the original Execution Portal.
const express = require('express');
const portalApi = require('../lib/portalApi');
const { handle, HttpError } = require('../lib/crud');
const { num } = require('../lib/money');
const { ymd } = require('../lib/dates');
const { link, sendFile, viaDesign } = require('./core');
const { remoteModel, equal } = require('./remoteModel');
const { waiting, fileChanges, sendForm } = require('./files');
const { handoverOf, materialOf } = require('./handover');
const { requestOf } = require('./design');

const enc = encodeURIComponent, text = (v) => String(v ?? '').trim(), nobody = (n) => !n || n === 'Unassigned';
const ROLES = { head: 'Execution Head', engineer: 'Execution Team' };
const isHead = (L) => L.session.role === 'Execution Head';
const FILES = '/execution/original';

// ---- People: the portal links records to accounts, Master CRM shows names ----
// Two people with the same name are told apart by their login name. Only the Head may read the
// list; a team member knows themselves, and the names that the portal writes into a record.
async function people(L) {
  if (!isHead(L) && !L.session.viewedBy) return [{ id: L.session.id, label: L.session.name, role: 'engineer', active: true }];
  const users = await L.get('/users'), count = new Map();
  users.forEach((u) => count.set(u.name, (count.get(u.name) || 0) + 1));
  return users.map((u) => ({ ...u, label: count.get(u.name) > 1 ? `${u.name} (${u.username})` : u.name }));
}
const labels = async (L) => { const by = new Map((await people(L)).map((u) => [u.id, u.label])); return (id, name) => (id === L.session.id ? L.session.name : by.get(id) || name || (id ? 'Another team member' : 'Unassigned')); };
async function memberId(L, label) {
  if (nobody(label)) return null;
  const u = (await people(L)).find((x) => x.label === label && x.role === 'engineer' && x.active !== false);
  if (!u) throw new HttpError(400, 'Choose an active Execution Team member.');
  return u.id;
}

// ---- Projects ----
const taskOf = (t, who) => ({ id: t.id || String(t._id), title: t.title, details: t.details || '', dueDate: t.dueDate || '', status: t.status, assignee: who(t.assigneeId, t.assigneeName), createdAt: t.createdAt, completedAt: t.completedAt || null, history: (t.reassignHistory || []).map((h) => ({ from: who(h.fromId, h.fromName), to: who(h.toId, h.toName), by: h.byName || who(h.by), at: h.at })) });
const projectOf = (p, who) => ({
  _id: p.id, id: p.id, projectName: p.name, clientName: p.client || '', location: p.location || '', engineerId: p.engineerId || '', engineerName: p.engineerId ? who(p.engineerId, p.engineerName) : 'Unassigned', priority: p.priority || 'Medium', status: p.status || 'Not Started',
  scope: p.scope || '', instructions: p.instructions || '', startDate: p.startDate || '', dueDate: p.expectedDate || '', assignedAt: p.assignedAt || null, projectValue: num(p.projectValue), size: p.length || p.width ? `${p.length || 0} × ${p.width || 0} ${p.unit || 'ft'}` : '',
  handoverId: p.handoverId || '', handoverRef: p.handoverRef || '', handoverAttachments: (p.handoverAttachments || []).map((f) => ({ id: f.fileId, name: f.filename || 'File', type: f.mime || '', size: f.size || 0, path: `${FILES}/projects/${enc(p.id)}/attachments/${enc(f.fileId)}` })),
  dailyTasks: (p.dailyTasks || []).map((t) => taskOf(t, who)), workSchedule: p.workSchedule || null, comments: [], assignmentHistory: [], progressPercent: p.progressPercent || 0,
  updateCount: p.reportCount || 0, lastUpdate: p.lastReportDate || '', updatedToday: p.updatedToday ?? p.lastReportDate === ymd(), createdAt: p.createdAt, updatedAt: p.updatedAt,
});
async function details(L, id) {
  const [d, who] = await Promise.all([L.get(`/projects/${enc(id)}`), labels(L)]);
  return {
    ...projectOf(d.project, who), reports: d.reports.map((r) => reportOf(r, who)),
    comments: d.comments.map((c) => ({ by: who(c.authorId, c.authorName), role: c.authorRole === 'head' ? 'Head' : 'Team', text: c.text, reportId: c.reportId || '', at: c.createdAt })),
    // The portal shows this to the Head only.
    assignmentHistory: L.session.viewedBy ? [] : d.assignmentHistory.map((h) => ({ name: who(h.engineerId, h.engineerName), by: h.byName || '', at: h.at })),
  };
}
const FIELDS = { projectName: 'name', clientName: 'client', location: 'location', scope: 'scope', instructions: 'instructions', startDate: 'startDate', dueDate: 'expectedDate', priority: 'priority', status: 'status' };
const toPortal = async (L, b) => ({ ...Object.fromEntries(Object.entries(FIELDS).filter(([k]) => k in b).map(([k, p]) => [p, b[k]])), ...('engineerName' in b ? { engineerId: await memberId(L, b.engineerName) } : {}) });
const days = (a) => (a.start && a.end ? Math.round((new Date(a.end) - new Date(a.start)) / 864e5) + 1 : '');

// Our routes save a project with its comments and tasks inside; the portal has a call for each.
async function updateProject(L, p, set) {
  const at = `/projects/${enc(p.id)}`, { comments, dailyTasks, workSchedule, ...rest } = set;
  if (comments) for (const c of comments.slice(p.comments.length)) await L.write('POST', `${at}/comments`, { text: c.text, reportId: c.reportId || null });
  if (workSchedule) await L.write('PUT', `${at}/work-schedule`, { workSchedule: { ...workSchedule, activities: workSchedule.activities.map((a) => ({ ...a, days: days(a) })) } });
  if (dailyTasks) {
    const old = new Map(p.dailyTasks.map((t) => [t.id, t]));
    for (const t of dailyTasks) {
      const was = old.get(t.id), url = `${at}/tasks/${enc(t.id)}`;
      old.delete(t.id);
      if (!was) { await L.write('POST', `${at}/tasks`, { title: t.title, details: t.details, dueDate: t.dueDate, assigneeId: await memberId(L, t.assignee) }); continue; }
      if (['title', 'details', 'dueDate'].some((k) => !equal(t[k], was[k]))) await L.write('PUT', url, { title: t.title, details: t.details, dueDate: t.dueDate });
      if (t.assignee !== was.assignee) await L.write('POST', `${url}/reassign`, { assigneeId: await memberId(L, t.assignee) });
      if (t.status !== was.status) await L.write('PATCH', `${url}/status`, { status: t.status });
    }
    for (const id of old.keys()) await L.write('DELETE', `${at}/tasks/${enc(id)}`);
  }
  const b = await toPortal(L, rest), keys = Object.keys(b);
  if (keys.length === 1 && keys[0] === 'status') await L.write('PATCH', `${at}/status`, b);
  else if (keys.length) await L.write('PUT', at, b);
  return details(L, p.id);
}

// ---- Daily updates ----
const reportOf = (r, who) => ({
  _id: r.id, id: r.id, engineerName: who(r.engineerId, r.engineerName), projectId: r.projectId, projectName: r.projectName || '', siteName: r.projectName || '', clientName: r.client || '', location: r.siteLocation || '', date: r.reportDate,
  todaysWork: r.todayActivities || [], notes: r.todayProgress || '', workCompleted: r.workCompleted || '', tomorrowPlan: r.tomorrowActivities || [], tomorrowNotes: r.tomorrowPlan || '', progressPercent: r.progressPercent ?? null,
  materialRequired: r.materialRequired || '', materialStatus: r.materialStatus || '', materialHistory: r.materialHistory || [], issues: r.issues || '', remarks: r.remarks || '', status: r.projectStatus || '',
  photos: (r.photos || []).map((f) => ({ id: f.id, name: f.originalName || 'Photo', type: f.contentType || 'image/jpeg', size: f.size || 0, path: `${FILES}/reports/${enc(r.id)}/photos/${enc(f.id)}` })), createdAt: r.createdAt, updatedAt: r.updatedAt,
});
// The portal answers 5,000 at most, newest first, so a longer history is read further back.
async function reports(L) {
  const all = new Map(), who = await labels(L);
  for (let to = ''; ;) {
    const rows = await L.get(`/reports${to ? `?to=${to}` : ''}`), before = all.size;
    rows.forEach((r) => all.set(r.id, r));
    const last = rows.length && rows[rows.length - 1].reportDate;
    if (rows.length < 5000 || all.size === before || !last || last === to) break;
    to = last;
  }
  return [...all.values()].map((r) => reportOf(r, who));
}
const PHOTO = /^image\/(jpeg|png|webp|heic|heif|gif)$/, MB = 1048576;
async function createReport(L, d) {
  const photos = [];
  for (const x of d.photos || []) {
    const f = await waiting(L, x);
    if (!PHOTO.test(f.type)) throw new HttpError(415, `“${f.name}” is not a photo. Use JPG, PNG, WEBP, HEIC or GIF.`);
    if (f.size > 15 * MB) throw new HttpError(413, `“${f.name}” is larger than 15 MB.`);
    photos.push(f);
  }
  const lists = { todayActivities: JSON.stringify(d.todaysWork || []), tomorrowActivities: JSON.stringify(d.tomorrowPlan || []) };
  const body = { projectId: d.projectId, todayProgress: d.notes || '', workCompleted: d.workCompleted || '', tomorrowPlan: d.tomorrowNotes || '', materialRequired: d.materialRequired || '', materialStatus: d.materialStatus || '', issues: d.issues || '', remarks: d.remarks || '', projectStatus: d.status, ...lists };
  // Together when they fit in memory, otherwise the photos follow one by one.
  const together = photos.reduce((s, f) => s + f.size, 0) <= 40 * MB;
  let r = await sendForm(L, '/reports', 'photos', together ? photos : [], body);
  if (!together) for (const f of photos) r = (await sendForm(L, `/reports/${enc(r.id)}/photos`, 'photos', [f])).report;
  await Promise.all(photos.map((f) => f.done()));
  return reportOf(r, await labels(L));
}

// ---- Material requests ----
const material = async (L, m) => { const who = await labels(L), o = materialOf(m, `${FILES}/materials`); return { ...o, forwarded: !!m.forwardedToProcurement, requestedBy: who(o.requesterId, o.requestedBy), engineerName: m.assigneeId ? who(m.assigneeId) : '' }; };
async function materials(L) {
  const all = new Map(), add = (r) => { r.requests.forEach((m) => all.set(m.id, m)); return r.requests.length; };
  // 500 at most per answer; with more, each project is read on its own.
  if (add(await L.get('/materials')) >= 500) for (const p of await L.get('/projects')) add(await L.get(`/materials?projectId=${enc(p.id)}`));
  return Promise.all([...all.values()].map((m) => material(L, m)));
}
async function boqFiles(L, refs) {
  if (refs.length > 10) throw new HttpError(400, 'Attach at most 10 BOQ files at a time.');
  const out = [];
  for (const x of refs) {
    const f = await waiting(L, x);
    if (!/\.(xlsx?|pdf)$/i.test(f.name)) throw new HttpError(415, `“${f.name}” is not an Excel or PDF file.`);
    if (f.size > 15 * MB) throw new HttpError(413, `“${f.name}” is larger than 15 MB.`);
    out.push(f);
  }
  return out;
}
async function sendBoq(L, id, files) {
  let m;
  for (const f of files) { m = (await sendForm(L, `/materials/${enc(id)}/boq`, 'files', [f])).request; await f.done(); }
  return m;
}
const EDITS = ['category', 'material', 'spec', 'qty', 'unit', 'neededBy', 'notes'];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

const schedule = (s, who) => ({ _id: s.id, id: s.id, projectId: s.projectId, projectName: s.projectName || '', assignee: who(s.assigneeId, s.assigneeName), workDetails: s.workDetails || '', startDate: s.startDate || '', completionDate: s.expectedCompletionDate || '', instructions: s.instructions || '', createdBy: (s.createdBy || {}).name || '', createdAt: s.createdAt, updatedAt: s.updatedAt });
const DESIGN_STATUS = ['New', 'Assigned', 'In Progress', 'Submitted for Approval', 'Pending Review', 'Under Review', 'Resubmitted', 'Changes Requested', 'Revision Requested', 'Rework Required', 'Revision', 'Rejected', 'Approved', 'Completed'];
const design = (r) => ({ ...requestOf(r, [], `${FILES}/design-files`), projectId: r.execProjectId || '' });
const handover = (h, projects) => { const o = handoverOf(h, `${FILES}/handovers`); return { ...o, projectId: (projects.find((p) => p.handoverId === o._id) || {}).id || '' }; };

// Loaded when used: it needs the Sales models, which need the portals.
const ownSales = () => require('./ownSales');
const models = {
  ExecProject: remoteModel({
    extras: { assertMember: (L, name) => memberId(L, name) },
    list: async (L) => { const [rows, who] = await Promise.all([L.get('/projects'), labels(L)]); return rows.map((p) => projectOf(p, who)); },
    hydrate: async (L, rows) => (rows.length === 1 ? [{ ...await details(L, rows[0].id), updatedToday: rows[0].updatedToday }] : rows),
    create: async (L, d) => details(L, (await L.write('POST', '/projects', await toPortal(L, d))).id),
    update: updateProject, nextId: async () => '',
  }),
  ExecHandover: remoteModel({
    async list(L) { const [r, projects] = await Promise.all([L.get('/handovers'), L.get('/projects')]), rows = r.handovers.map((h) => handover(h, projects)); await ownSales().noted(rows, async (h) => ownSales().reasonIn((await L.get(`/handovers/${enc(h._id)}`)).activity)); return rows; },
    async hydrate(L, rows) {
      if (rows.length !== 1) return rows;
      const { handover: h, activity } = await L.get(`/handovers/${enc(rows[0]._id)}`), no = [...activity].reverse().find((a) => a.toStatus === 'Rejected');
      return [{ ...handover({ ...h, activity, rejectReason: h.status === 'Rejected' && no ? no.message : '' }, []), projectId: rows[0].projectId }];
    },
  }),
  ExecMaterialRequest: remoteModel({
    list: materials,
    async create(L, d) {
      const files = await boqFiles(L, d.boq || []), m = (await L.write('POST', '/materials', { projectId: d.projectId, ...pick(d, EDITS) })).request;
      return material(L, (await sendBoq(L, m.id, files)) || m);
    },
    async update(L, m, set) {
      const { added, removed } = 'boq' in set ? fileChanges(m.boq, set.boq) : { added: [], removed: [] }, url = `/materials/${enc(m._id)}`, edits = pick(set, EDITS);
      if (removed.length) throw new HttpError(400, 'The Execution Portal keeps every BOQ file that was attached. You can add files, not remove them.');
      const files = await boqFiles(L, added);
      let r;
      if (set.status === 'Pending Approval') r = await L.write('PATCH', `${url}/approve`, edits);
      else if (set.status === 'Rejected') r = await L.write('PATCH', `${url}/reject`, { reason: set.rejectReason });
      else if (Object.keys(edits).length) r = await L.write('PATCH', url, edits);
      return material(L, (await sendBoq(L, m._id, files)) || (r ? r.request : (await L.get('/materials')).requests.find((x) => x.id === m._id)));
    },
    remove: (L, m) => L.write('DELETE', `/materials/${enc(m._id)}`),
    nextId: async () => 'MR', // the portal gives the number
  }),
  ExecDailyReport: remoteModel({
    list: reports, create: createReport, nextId: async () => '',
    update: async (L, r, set) => reportOf(await L.write('PATCH', `/reports/${enc(r.id)}/material`, { materialStatus: set.materialStatus }), await labels(L)),
    remove: async () => { throw new HttpError(400, 'The Execution Portal keeps every daily update, so it cannot be deleted.'); },
  }),
  ExecWorkSchedule: remoteModel({
    async list(L) {
      const all = new Map(), add = (r) => { r.schedules.forEach((s) => all.set(s.id, s)); return r.schedules.length; }, who = await labels(L);
      if (add(await L.get('/work-schedules')) >= 1000 && (isHead(L) || L.session.viewedBy)) for (const p of await L.get('/projects')) add(await L.get(`/work-schedules?projectId=${enc(p.id)}`));
      return [...all.values()].map((s) => schedule(s, who));
    },
    create: async (L, d) => schedule((await L.write('POST', '/work-schedules', { projectId: d.projectId, assigneeId: await memberId(L, d.assignee), workDetails: d.workDetails, startDate: d.startDate, expectedCompletionDate: d.completionDate, instructions: d.instructions })).schedule, await labels(L)),
    update: async () => { throw new HttpError(400, 'A shared schedule is kept as it was sent. Share a new one instead.'); },
    remove: (L, s) => L.write('DELETE', `/work-schedules/${enc(s.id)}`), nextId: async () => '',
  }),
  DesignRequest: remoteModel({
    async list(L) {
      const all = new Map(), add = (r) => { r.requests.forEach((x) => all.set(x.id, x)); return r.requests.length; };
      if (add(await L.get('/design-requests')) >= 500) for (const s of DESIGN_STATUS) add(await L.get(`/design-requests?status=${enc(s)}`));
      return [...all.values()].map(design);
    },
    async create(L, d) {
      const files = [];
      for (const x of d.attachments || []) {
        const f = await waiting(L, x);
        // Its server takes requests of 1 MB, and a file grows by a third on the way.
        if (f.size > 700 * 1024) throw new HttpError(413, `“${f.name}” is larger than 700 KB, the most the Execution Portal accepts with a design request. Choose a smaller file, or add it in the Design module.`);
        files.push(f);
      }
      const p = d.handoverRef && (await L.get('/projects')).find((x) => x.handoverRef === d.handoverRef || x.id === d.handoverRef);
      let r = (await L.write('POST', '/design-requests', { projectName: d.projectName, customerName: d.clientName, projectType: d.projectType, service: d.service, requirement: d.designType, description: d.description, priority: d.priority, dueDate: d.dueDate, location: d.location || (p ? p.location : ''), execProjectId: p ? p.id : '', handoverRef: p ? p.handoverRef || '' : d.handoverRef })).request;
      for (const f of files) { r = (await L.write('POST', `/design-requests/${enc(r.id)}/attachments`, { name: f.name, type: f.type, size: f.size, dataBase64: await f.base64() })).request; await f.done(); }
      return design(r);
    },
    nextId: async () => 'REQ',
  }),
  DesignSubmittal: remoteModel({ list: async () => [] }), // the portal shows the approved files only
};

// ---- Routes that differ from Master CRM's own ----
const router = express.Router();
router.get('/original/projects/:id/attachments/:file', handle((req, res) => sendFile(res, `/projects/${enc(req.params.id)}/attachments/${enc(req.params.file)}`)));
router.get('/original/handovers/:id/attachments/:file', handle((req, res) => sendFile(res, `/handovers/${enc(req.params.id)}/attachments/${enc(req.params.file)}`)));
router.get('/original/materials/:id/boq/:file', handle((req, res) => sendFile(res, `/materials/${enc(req.params.id)}/boq/${enc(req.params.file)}`)));
router.get('/original/reports/:id/photos/:file', handle((req, res) => sendFile(res, `/reports/${enc(req.params.id)}/photos/${enc(req.params.file)}`)));
router.get('/original/design-files/:id', handle((req, res) => sendFile(res, `/design-requests/files/${enc(req.params.id)}`, { or: () => viaDesign(req, req.params.id) })));

const one = async (L, ref) => {
  L.fresh();
  const h = await models.ExecHandover.bound(L).findOne({ ref });
  if (!h) throw new HttpError(404, 'Handover not found.');
  return h;
};
router.post('/handovers/:ref/review', handle(async (req, res) => {
  const L = link(), { decision } = req.body || {}, reason = text((req.body || {}).reason);
  if (!isHead(L)) throw new HttpError(403, 'Only the Execution Head can accept or reject handovers.');
  if (!['Accepted', 'Rejected'].includes(decision)) throw new HttpError(400, 'Choose Accepted or Rejected.');
  if (decision === 'Rejected' && !reason) throw new HttpError(400, 'Give a reason for rejecting.');
  const h = await one(L, req.params.ref);
  if (!['Submitted', 'Under Review'].includes(h.status)) throw new HttpError(409, `This handover is already ${h.status.toLowerCase()}.`);
  const r = await L.write('POST', `/handovers/${enc(h._id)}/review`, { action: decision === 'Accepted' ? 'accept' : 'reject', message: reason });
  res.json({ success: true, data: await one(L, h.ref), projectId: r.projectId });
}));
router.post('/handovers/:ref/comments', handle(async (req, res) => {
  const L = link(), h = await one(L, req.params.ref), said = text((req.body || {}).text);
  if (!said) throw new HttpError(400, 'Write a comment first.');
  await L.write('POST', `/handovers/${enc(h._id)}/comments`, { message: said });
  res.status(201).json({ success: true, data: await one(L, h.ref) });
}));

// ---- Login accounts ----
const account = (u) => ({ _id: u.id, name: u.label || u.name, email: u.email || u.username, username: u.username, employeeId: u.employeeId || '', phone: u.phone || '', designation: u.designation || '', isActive: u.active !== false, lastLoginAt: null, passwordSetAt: u.passwordSetAt || null, createdAt: u.createdAt, role: ROLES[u.role] });
const roleKey = (role) => (role === 'Execution Head' ? 'head' : 'engineer');
const team = {
  head: isHead,
  list: async (L) => (await people(L)).map(account),
  create: async (L, b) => account((await L.write('POST', '/users', { name: text(b.name), username: b.email, email: b.email, phone: b.phone, employeeId: b.employeeId, designation: b.designation, role: roleKey(b.role), password: b.password })).user),
  update: async (L, u, b) => account(await L.write('PUT', `/users/${enc(u._id)}`, { ...pick(b, ['email', 'phone', 'employeeId', 'designation']), ...(b.name !== undefined && b.name !== u.name ? { name: b.name } : {}), ...(b.role ? { role: roleKey(b.role) } : {}), ...(b.isActive !== undefined ? { active: b.isActive } : {}) })),
  password: (L, u, password) => L.write('POST', `/users/${enc(u._id)}/reset-password`, { password }),
  remove: (L, u) => L.write('DELETE', `/users/${enc(u._id)}`),
};

// ---- Notifications: the portal's own ----
const place = (L, to) => {
  const [, kind, id] = /^\/(projects|reports)\/(.+)$/.exec(to || '') || [], head = isHead(L);
  if (kind) return `/execution/${kind === 'projects' ? (head ? 'projects' : 'my-sites') : head ? 'daily-reports' : 'my-updates'}?open=${enc(id)}`;
  return { '/handovers': '/execution/handovers', '/submit': '/execution/submit-update' }[to] || (head ? '/execution' : '/execution/my-sites');
};
const notifications = {
  async list(L) {
    // The portal gives these to their owner only, also when a Head asks.
    if (L.session.viewedBy) throw new HttpError(403, `The Execution Portal shows the alerts of ${L.session.name} only to ${L.session.name}. Sites, updates and tasks are all here.`);
    const [own, designs] = await Promise.all([L.get('/notifications'), L.get('/design-requests/notifications')]);
    return [
      ...own.items.map((n) => ({ _id: String(n.id), type: n.type, title: n.title, message: n.message, link: place(L, n.link), createdAt: n.createdAt, isRead: !!n.read })),
      ...designs.items.map((n) => ({ _id: `design-${n.id}`, type: 'design', title: n.title, message: n.message, link: `/execution/design-requests${n.requestId ? `?open=${enc(n.requestId)}` : ''}`, createdAt: n.createdAt, isRead: n.read })),
    ];
  },
  // Messages of the Design CRM are shared by the whole department there, so one person's reading
  // is remembered in Master CRM instead (false: not marked in the portal).
  read: (L, id) => (id.startsWith('design-') ? false : L.write('POST', `/notifications/${enc(id)}/read`)),
};

const api = portalApi({ name: 'Execution Portal', env: 'EXECUTION_API_URL', code: 'EXECUTION_LOGIN', records: 'the Execution Portal' });
module.exports = {
  id: 'execution', name: 'Execution Portal', api, models, router, team, notifications, roles: Object.values(ROLES), configured: () => api.configured(),
  async login(b) {
    if (!Object.values(ROLES).includes(b.role)) throw new HttpError(400, 'Choose your role: Execution Head or Execution Team.');
    const r = await api.send('/auth/login', { method: 'POST', body: { username: text(b.userId), password: String(b.password), role: roleKey(b.role) }, safe: true });
    return { token: (r.json || {}).token, r };
  },
  who: ({ user }) => ({ id: user.id, name: user.name, email: user.email || '', employeeId: user.employeeId, role: user.active === false ? null : ROLES[user.role] }),
};
