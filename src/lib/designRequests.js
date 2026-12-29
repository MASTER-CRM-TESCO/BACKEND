// Design requests: raised in the Design, Execution or Procurement module or by a Sales order, worked on by the
// design team, and decided by the Design Head. The module that raised one hears the outcome.
const DesignRequest = require('../models/design/DesignRequest');
const { freeId, HttpError } = require('./crud');
const { check } = require('./validate');
const ExecProject = require('../models/execution/Project');
const { notify } = require('./notify');
const { ymd } = require('./dates');

const STATUS = ['New', 'Assigned', 'In Progress', 'Waiting Review', 'Revision', 'Rejected', 'Approved', 'Completed'];
const PRIORITY = ['Urgent', 'High', 'Medium', 'Normal', 'Low'];
const RULES = { projectName: ['required'], clientName: [], priority: [PRIORITY], dueDate: ['date'] };
const LABELS = { clientName: 'Customer Name' };
const FROM = { design: 'the Design team', execution: 'Execution', procurement: 'Procurement', sales: 'Sales' };

const entry = (by, title, desc = '') => ({ title, desc, by, at: new Date() });
const label = (r) => r.projectName || r.id;
const link = (r, page = 'design-requests') => `/design/${page}?open=${r.id}`;

const tellHead = (r, title, message) => notify('design', { roles: ['Design Head'], type: 'task', title, message, link: link(r) });
const tellDesigner = (r, title, message, type = 'task') => (r.assignedDesigner && r.assignedDesigner !== 'Unassigned'
  ? notify('design', { userName: r.assignedDesigner, type, title, message, link: link(r, 'assigned-tasks') }) : null);
const PAGES = { execution: '/execution/design-requests', procurement: '/procurement/projects' };
// Whoever raised the request hears the outcome. In Execution so do the Head and the site's member.
async function tellSource(r, title, message) {
  if (r.source === 'sales') return require('../portals/salesDesign').noted([r]);
  if (!PAGES[r.source]) return;
  const site = r.source === 'execution', n = { type: 'design', title, message, link: `${PAGES[r.source]}?open=${site ? r.id : r.projectId || ''}` };
  await notify(r.source, { userName: r.sourceUser, ...(site ? { roles: ['Execution Head'] } : {}), ...n });
  const p = site && r.projectId ? await ExecProject.findOne({ id: r.projectId }) : null;
  if (p && p.engineerName && ![r.sourceUser, 'Unassigned'].includes(p.engineerName)) await notify('execution', { userName: p.engineerName, ...n });
}

async function raise(body, user, source) {
  const err = check(body, RULES, { labels: LABELS });
  if (err) throw new HttpError(400, err);
  const doc = {
    ...body, source, sourceUser: user.name, createdBy: user.name, requestedBy: body.requestedBy || user.name,
    status: 'New', assignedDesigner: 'Unassigned', history: [entry(user.name, 'Request created', body.requestFrom ? `From ${body.requestFrom}` : '')],
  };
  let r;
  for (let i = 0; !r; i++) {
    doc.id = await freeId(DesignRequest, 'design_requests', { idPrefix: () => `REQ-${ymd().slice(0, 4)}`, pad: 3 });
    try { r = await DesignRequest.create(doc); } catch (e) { if (e.code !== 11000 || i > 4) throw e; }
  }
  tellHead(r, `New design request from ${body.requestFrom || FROM[source]}`, `${r.id} · ${label(r)}${r.priority ? ` · ${r.priority}` : ''}${r.dueDate ? ` · due ${r.dueDate}` : ''}`);
  return r;
}

module.exports = { STATUS, PRIORITY, RULES, LABELS, entry, label, raise, tellHead, tellDesigner, tellSource };
