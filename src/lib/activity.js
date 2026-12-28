// What one employee has done, taken from the names and times that the records themselves carry:
// histories, comments, logs and submissions. Nothing is written for it and nothing is guessed, so
// an action whose record does not say who did it is not in the list.
const { ymd, hm } = require('./dates');
const { dayOf, time24 } = require('../portals/sales');
const { link } = require('../portals/core');
const M = (m, n) => require(`../models/${m}/${n}`);

const text = (v) => (Array.isArray(v) ? v.join(', ') : String(v ?? '')).trim();
// "2026-12-28T14:05" in local time, from a date, an ISO time or the text dates of the Sales records.
function when(v) {
  if (!v) return '';
  const iso = v instanceof Date || /^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(v) ? new Date(v) : null;
  if (iso) return Number.isNaN(+iso) ? '' : `${ymd(iso)}T${hm(iso)}`;
  const day = dayOf(v), time = day && time24(text(v).replace(/^\S*?(?=T\d|,|\s)/, ''));
  return day ? day + (time ? `T${time}` : '') : '';
}

// A source: { Model, kind, id, name, link, find, lists: { field: (entry) → [what, note] or null }, marks: [[by, at, what]] }.
// `lists` are histories inside a record. `marks` are single stamps of a record, such as who created
// it; one that repeats a line of the history (same record, same minute) is left out.
const h = (what, note) => (e) => [text(typeof what === 'function' ? what(e) : e[what]), text(note && e[note])];
const comment = (e) => ['Comment', text(e.text)];
const made = (what) => ['createdBy', 'createdAt', what];
const S = (n) => M('sales', n), D = (n) => M('design', n), X = (n) => M('execution', n), P = (n) => M('procurement', n);
const SOURCES = {
  sales: () => [
    { Model: S('Lead'), kind: 'Lead', name: 'name', to: 'lead-management', lists: { history: h('message', 'remark') }, marks: [made('Lead created'), ['notesBy', 'notesAt', 'Remarks updated']] },
    { Model: S('Appointment'), kind: 'Appointment', id: 'leadId', name: 'title', to: 'appointments', open: false, lists: { rescheduleHistory: (e) => ['Rescheduled', [`${text(e.oldDate)} to ${text(e.newDate)}`, text(e.reason)].filter(Boolean).join(': ')] }, marks: [made('Appointment created'), ['completedBy', 'completedAt', 'Completed'], ['cancelledBy', 'cancelledAt', 'Cancelled']] },
    { Model: S('Quotation'), kind: 'Quotation', name: 'client', to: 'quotations', marks: [made('Quotation created')] },
    { Model: S('Order'), kind: 'Order', name: 'client', to: 'order-confirmation', marks: [made('Order confirmed')] },
    { Model: S('Payment'), kind: 'Payment', name: 'customer', to: 'payment-collection', lists: { log: h(() => 'Payment recorded', 'note'), notesLog: h(() => 'Note added', 'text') }, marks: [made('Payment created')] },
  ],
  design: () => [
    { Model: D('DesignRequest'), kind: 'Design request', name: 'projectName', to: 'assigned-tasks', lists: { history: h('title', 'desc'), comments: comment, feedback: (e) => (e.action === 'Submitted' ? null : [text(e.action), text(e.text)]) }, marks: [['submittedBy', 'submittedAt', 'Submitted for approval']] },
    { Model: D('Submittal'), kind: 'Design request', id: 'requestId', name: 'projectName', to: 'assigned-tasks', marks: [['submittedBy', 'createdAt', (r) => `Submitted ${text(r.file && r.file.name) || 'a file'} ${text(r.version)}`]] },
    { Model: D('Document'), kind: 'Document', id: 'name', name: 'projectName', marks: [['uploadedBy', 'createdAt', 'Document uploaded']] },
  ],
  execution: (name) => [
    { Model: X('Project'), kind: 'Site', name: 'projectName', to: 'my-sites', lists: { comments: comment, dailyTasks: (t) => (t.completedAt && t.assignee === name ? ['Task completed', text(t.title), t.completedAt] : null) }, deep: true, all: { $or: [{ engineerName: name }, { 'dailyTasks.assignee': name }] } },
    { Model: X('DailyReport'), kind: 'Site update', name: 'projectName', to: 'my-updates', lists: { materialHistory: (e) => [`Material: ${text(e.from) || 'none'} to ${text(e.to)}`, ''] }, marks: [['engineerName', 'createdAt', 'Daily update submitted', (r) => [...(r.todaysWork || []), r.notes].map(text).filter(Boolean).join(', ')]] },
    { Model: X('MaterialRequest'), kind: 'Material request', id: 'ref', name: 'material', lists: { statusLog: h((e) => `Status: ${text(e.to)}`, 'note') }, marks: [['requestedBy', 'createdAt', 'Material requested']] },
    { Model: M('design', 'DesignRequest'), kind: 'Design request', name: 'projectName', to: 'design-requests', marks: [['sourceUser', 'createdAt', 'Design requested']] },
  ],
  procurement: () => [
    { Model: P('PurchaseOrder'), kind: 'Purchase order', id: 'po', name: 'vendorName', to: 'purchase-orders', marks: [made('Purchase order created')] },
    { Model: P('Project'), kind: 'Project', name: 'name', to: 'projects', deep: true, lists: { history: (e) => [`Project ${text(e.action)}`, (e.changes || []).map((c) => text(c.field)).filter(Boolean).join(', ')] } },
    { Model: M('execution', 'MaterialRequest'), kind: 'Material request', id: 'ref', name: 'material', to: 'material-requests', lists: { statusLog: h((e) => `Status: ${text(e.to)}`, 'note') } },
    { Model: M('execution', 'Handover'), kind: 'Sales handover', id: 'ref', name: 'projectName', to: 'sales-handovers', lists: { procHistory: h((e) => `Handover ${text(e.status)}`, 'note') } },
    { Model: P('DeliveryChallan'), kind: 'Delivery challan', name: 'project', to: 'delivery-challan', marks: [made('Challan created')] },
    { Model: P('ProjectForm'), kind: 'Project form', name: 'title', marks: [made('Form saved')] },
  ],
};

const plain = (d) => (d.toObject ? d.toObject() : d);
async function activityOf(module, name, limit = 500) {
  const found = await Promise.all(SOURCES[module](name).map(async (s) => {
    let rows = (await s.Model.find(s.all || {}).sort({ createdAt: -1 }).limit(5000)).map(plain);
    // The portals give the comments of a site and the history of a project only one at a time.
    if (link() && s.deep) rows = await Promise.all(rows.slice(0, 60).map((r) => s.Model.findById(r._id).then((d) => d || r)));
    const seen = new Set(), out = [];
    for (const r of rows) {
      const id = text(r[s.id || 'id']);
      let told = false; // the history already says that they created it
      const add = (at, what, note) => { if (at && what) out.push({ at, kind: s.kind, id, name: text(r[s.name]), what, note: note || '', link: s.to ? `/${module}/${s.to}${s.open === false ? '' : `?open=${encodeURIComponent(id)}`}` : '' }); };
      for (const [field, read] of Object.entries(s.lists || {})) for (const e of [...(r[field] || [])].reverse()) {
        const own = field === 'dailyTasks' || text(e.by) === name, line = own && read(e);
        if (line) { const at = when(line[2] || e.at || e.timestamp); seen.add(id + at); told = told || /\bcreated\b/i.test(line[0]); add(at, line[0], line[1]); }
      }
      for (const [by, at, what, note] of s.marks || []) {
        const t = when(r[at]);
        if (text(r[by]) === name && !seen.has(id + t) && !(told && by === 'createdBy')) { seen.add(id + t); add(t, typeof what === 'function' ? what(r) : what, note && note(r)); }
      }
    }
    return out;
  }));
  return found.flat().sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

module.exports = { activityOf, when };
