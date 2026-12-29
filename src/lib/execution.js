// Rules shared by the Execution routes and the modules that hand work to Execution.
const Project = require('../models/execution/Project');
const Handover = require('../models/execution/Handover');
const { freeId } = require('./crud');
const { notify } = require('./notify');
const { ymd } = require('./dates');
const { num, inr } = require('./money');

const STATUS = ['Not Started', 'Work In Progress', 'On Hold', 'Material Pending', 'Completed', 'Delayed'];
const PRIORITY = ['Low', 'Medium', 'High', 'Urgent'];
const TASK_STATUS = ['To Do', 'In Progress', 'Done'];
const ACTIVITIES = ['Site Surveying', 'Site Marking', 'Soil Excavation', 'Foundation Work', 'Flooring Work', 'Fabrication Work', 'Painting', 'Erection Work', 'Sheet Measurement', 'Sheet Installation'];
const MATERIAL_STATUS = ['Required', 'Ordered', 'Delivered'];

const nobody = (n) => !n || n === 'Unassigned';
const isDelayed = (p, today = ymd()) => p.status === 'Delayed' || (p.status !== 'Completed' && /^\d{4}-/.test(p.dueDate || '') && p.dueDate < today);
const heads = (n) => notify('execution', { roles: ['Execution Head'], ...n });
// Team members open a site from My Sites; the Projects page belongs to the Head.
const member = (name, n) => (nobody(name) ? null : notify('execution', { userName: name, ...n, link: (n.link || '').replace('/projects?', '/my-sites?') }));
const siteLink = (id) => `/execution/projects?open=${id}`;

// Send a confirmed sales order to Execution, or bring a handover up to date after Sales
// edited the order. Accepted handovers are left alone: the project has its own record.
async function sendHandover(order, by) {
  const o = order.toObject ? order.toObject() : order;
  const { _id, __v, attachments = [], siteProgress, designId, designStatus, designReason, designer, designBy, designFiles, ...details } = o;
  const old = await Handover.findOne({ ref: o.id });
  const returned = !!old && old.procStatus === 'rejected'; // Procurement sent it back to Sales
  const accepted = !!old && old.status === 'Accepted';
  if (accepted && !returned) return;
  const set = {
    projectName: [o.type, o.size].filter(Boolean).join(' · ') || o.client, clientName: o.client, value: num(o.value), salespersonName: o.salesperson, salesManager: o.manager,
    location: o.location, leadId: o.leadId, details, attachments, ...(accepted ? {} : { status: 'Submitted', rejectReason: '' }), ...(returned ? { procStatus: 'pending', procRejectReason: '' } : {}),
  };
  const entry = { by, title: old ? 'Handover updated' : 'Handover submitted', text: '', at: new Date() };
  if (old) await Handover.findOneAndUpdate({ ref: o.id }, { ...set, activity: [...(old.activity || []), entry] }, { new: true });
  else await Handover.create({ ...set, ref: o.id, received: ymd(), activity: [entry] });
  const news = { type: 'handover', title: old ? `Handover ${o.id} updated` : 'New handover from Sales', message: `${o.id} · ${o.client}${o.location ? `, ${o.location}` : ''} · ${inr(o.value)}` };
  if (!accepted) heads({ ...news, link: `/execution/handovers?open=${o.id}` });
  if (!old || old.procStatus !== 'accepted') notify('procurement', { roles: ['Purchase Manager', 'Accounts Manager'], ...news, link: `/procurement/sales-handovers?open=${o.id}` });
}

// The project an accepted handover becomes. One handover never makes two projects.
async function projectFor(h, by) {
  const there = await Project.findOne({ handoverRef: h.ref });
  if (there) return there;
  const d = h.details || {};
  const design = [d.design3d && '3D', d.design2d && '2D'].filter(Boolean).join(' + ');
  return Project.create({
    id: await freeId(Project, 'exec_projects', { idPrefix: 'PRJ', idStart: 1000 }),
    projectName: h.projectName || h.clientName || h.ref, clientName: h.clientName, location: h.location,
    scope: [d.type, d.size, design && `Design: ${design}`].filter(Boolean).join(' · '),
    instructions: [`From Sales handover ${h.ref}`, h.salespersonName && `Salesperson: ${h.salespersonName}`, (d.contact || d.mobile) && `Contact: ${d.contact || d.mobile}`, d.leadTime && `Lead time promised: ${d.leadTime}`].filter(Boolean).join('\n'),
    startDate: d.startDate || '', dueDate: d.completionDate || '', size: d.size, projectValue: num(h.value),
    priority: PRIORITY.includes(d.priority) ? d.priority : 'Medium', status: 'Not Started', handoverRef: h.ref, leadId: h.leadId, handoverAttachments: h.attachments || [], createdBy: by,
  });
}

module.exports = { STATUS, PRIORITY, TASK_STATUS, ACTIVITIES, MATERIAL_STATUS, nobody, isDelayed, heads, member, siteLink, sendHandover, projectFor };
