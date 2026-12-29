// Sales keeps its own records in Master CRM while Execution or Procurement works on its original
// portal. Those two read the handover that the Sales Portal makes, so a confirmed order is sent
// there, and what Execution and Procurement decide is written back on the order.
const { linked, linkFor, within } = require('./core');
const { sendOrder } = require('./sales');
const Order = require('../models/sales/Order');
const { notify } = require('../lib/notify');

const active = () => !linked('sales') && (linked('execution') || linked('procurement'));

// One at a time for each order, so that two clicks never make two handovers.
const busy = new Map();
function inTurn(id, fn) {
  const k = String(id), run = (busy.get(k) || Promise.resolve()).then(fn), mark = run.catch(() => {});
  busy.set(k, mark);
  mark.then(() => busy.get(k) === mark && busy.delete(k));
  return run;
}
const send = (o, req) => inTurn(o._id, () => sendNow(o, req));
// Returns what the person has to know when the order could not be sent.
async function sendNow(o, req) {
  const doc = await Order.findById(o._id).lean();
  const warning = await sendOrder(doc, {
    req,
    // A new handover starts without the answers that an earlier one got.
    keep: (h, isNew) => Order.updateOne({ _id: doc._id }, { handoverId: h._id, handoverRef: h.ref, handoverStatus: h.status, ...(isNew ? { handoverReason: '', procStatus: 'pending', procReason: '', siteProgress: null } : {}) }),
  });
  Object.assign(o, await Order.findById(doc._id).lean());
  return warning;
}

const TITLE = { Accepted: 'Handover accepted by Execution', Rejected: 'Handover rejected by Execution', 'Changes Requested': 'Execution asked for changes', 'Under Review': 'Handover under review by Execution' };
const PROC = { accepted: 'Handover accepted by Procurement', rejected: 'Handover rejected by Procurement' };
/**
 * Called with the handovers whenever somebody reads them in Sales, Execution or Procurement, so a
 * decision made in an original portal reaches the order too. `reasonOf(h)` looks up why Execution
 * rejected it, which the lists leave out.
 */
async function note(rows, reasonOf = async () => '') {
  if (!active() || !rows.length) return;
  await within(null, async () => {
    const orders = await Order.find({ handoverId: { $in: rows.map((h) => h._id) } }).lean();
    for (const o of orders) {
      const h = rows.find((x) => x._id === o.handoverId), was = { status: o.handoverStatus || '', proc: o.procStatus || 'pending' };
      const moved = h.status !== was.status, procMoved = h.procStatus !== was.proc;
      const unexplained = h.status === 'Rejected' && (moved || !o.handoverReason);
      if (h.site && JSON.stringify(h.site) !== JSON.stringify(o.siteProgress || null)) await Order.updateOne({ _id: o._id, handoverId: o.handoverId }, { siteProgress: h.site });
      if (!moved && !procMoved && !unexplained) continue;
      const why = unexplained ? h.rejectReason || (await reasonOf(h).catch(() => '')) : h.status === 'Rejected' ? o.handoverReason : '';
      if (!moved && !procMoved && !why) continue;
      const set = { handoverStatus: h.status, handoverRef: h.ref || o.handoverRef, handoverReason: why || '', procStatus: h.procStatus, procReason: h.procRejectReason || '' };
      // Two people may read at the same moment; only one of them records the change and tells Sales.
      const done = await Order.findOneAndUpdate({ _id: o._id, handoverId: o.handoverId, handoverStatus: o.handoverStatus, procStatus: o.procStatus }, set);
      if (!done) continue;
      const tell = (title, reason) => {
        const n = { type: 'project', title, message: `${o.id} (${set.handoverRef}) · ${o.client}${reason ? `: ${reason}` : ''}`, link: `/sales/order-confirmation?open=${encodeURIComponent(o.id)}` };
        notify('sales', { roles: ['Sales Head'], ...n });
        [...new Set([o.salesperson, o.manager].filter(Boolean))].forEach((userName) => notify('sales', { userName, ...n }));
      };
      if (moved && TITLE[h.status]) tell(TITLE[h.status], set.handoverReason);
      if (procMoved && PROC[h.procStatus]) tell(PROC[h.procStatus], set.procReason);
    }
  });
}
// The record itself must never fail because of this.
const noted = (rows, reasonOf) => note(rows, reasonOf).catch((e) => console.error('[handover]', e.message));

// Brings the orders up to date for someone who is signed in to the Sales Portal.
async function refresh(req) {
  if (!active() || !linked('handover')) return;
  const { handoverOf } = require('./handover');
  const H = await linkFor(req, 'handover').catch(() => null);
  if (!H) return;
  const r = await H.get('/handovers').catch(() => null);
  if (!r) return;
  await noted(r.handovers.map((h) => handoverOf(h, '')), async (h) => reasonIn((await H.get(`/handovers/${encodeURIComponent(h._id)}`)).activity));
}
const reasonIn = (activity) => { const no = [...(activity || [])].reverse().find((a) => a.toStatus === 'Rejected'); return no ? no.message : ''; };

module.exports = { active, inTurn, send, noted, refresh, reasonIn };
