const express = require('express');
const router = express.Router();
const Notification = require('../models/master/Notification');
const { MODULE_IDS } = require('../config/modules');
const { inbox } = require('../lib/notify');
const { handle, HttpError } = require('../lib/crud');
const { sendReminders } = require('../lib/reminders');
const { linked, portals, link, inModule } = require('../portals/core');
const ownSales = require('../portals/ownSales');
const PortalRead = require('../models/master/PortalRead');
const { asEmployee } = require('../lib/viewing');

router.use('/:module', asEmployee());

const view = (user) => (n) => ({
  _id: n._id, module: n.module, type: n.type, title: n.title, message: n.message, link: n.link,
  createdAt: n.createdAt, isRead: (n.readBy || []).includes(String(user._id)),
});

// The modules asked for: one, or 'all' for the bell in the top bar. ERM and HRMS have
// their own, at /api/erm/notifications and /api/hrms/notifications.
const modulesOf = (req) => {
  if (req.params.module === 'all') return MODULE_IDS.filter((m) => !['erm', 'hrms'].includes(m) && req.user.canAccess(m));
  if (!req.user.canAccess(req.params.module)) throw new HttpError(403, `No access to the ${req.params.module} module.`);
  return [req.params.module];
};
const wanted = (req, modules) => {
  const seen = { $or: modules.map((m) => inbox(req.user, m)) };
  return (req.user.preferences || {}).paymentAlerts === false ? { $and: [seen, { type: { $ne: 'payment' } }] } : seen;
};

// A connected module shows the notifications of its original portal. Where that portal can only
// mark all of them as read, a single one is remembered here for the person who opened it.
const remote = (m) => linked(m) && portals[m].notifications;
const readerOf = (m, L) => `${m}:${L.session.home || L.session.server || ''}:${L.session.id}`;
const fromPortal = (req, m) => inModule(req, m, async () => {
  const L = link(), p = portals[m];
  const [rows, own] = await Promise.all([p.notifications.list(L), PortalRead.findById(readerOf(m, L))]);
  const seen = new Set(own ? own.ids : []);
  return rows.map((n) => ({ ...n, module: m === 'handover' ? 'sales' : m, isRead: n.isRead || seen.has(n._id) }));
}, []);
// While Sales keeps its own records, comments on its handovers are still made in the Sales Portal.
const away = (req, all) => [...all.filter(remote), ...(all.includes('sales') && !req.viewing && ownSales.active() && remote('handover') ? ['handover'] : [])];
const newest = (a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0);

router.get('/:module', handle(async (req, res) => {
  const all = modulesOf(req);
  const local = all.filter((m) => !remote(m));
  for (const m of local) await sendReminders(m);
  const filter = wanted(req, local);
  const own = local.length ? (await Notification.find(filter).sort({ createdAt: -1 }).limit(100)).map(view(req.user)) : [];
  const unread = local.length ? await Notification.countDocuments({ $and: [filter, { readBy: { $ne: String(req.user._id) } }] }) : 0;
  const theirs = (await Promise.all(away(req, all).map((m) => fromPortal(req, m)))).flat().filter((n) => (req.user.preferences || {}).paymentAlerts !== false || n.type !== 'payment');
  res.json({ success: true, data: [...own, ...theirs].sort(newest).slice(0, 100), unreadCount: unread + theirs.filter((n) => !n.isRead).length });
}));

const markInPortal = (req, m, ids) => inModule(req, m, async () => {
  const L = link(), p = portals[m].notifications;
  const kept = [];
  for (const id of ids) if (!p.read || (await p.read(L, id)) === false) kept.push(id);
  return kept.length && PortalRead.findByIdAndUpdate(readerOf(m, L), { $addToSet: { ids: { $each: kept } } }, { upsert: true });
}, null);

router.post('/:module/read-all', handle(async (req, res) => {
  const all = modulesOf(req), local = all.filter((m) => !remote(m));
  if (local.length) await Notification.updateMany(wanted(req, local), { $addToSet: { readBy: String(req.user._id) } });
  for (const m of away(req, all)) {
    const open = (await fromPortal(req, m)).filter((n) => !n.isRead).map((n) => n._id);
    if (open.length) await markInPortal(req, m, open);
  }
  res.json({ success: true });
}));

router.patch('/:module/:id/read', handle(async (req, res) => {
  // Looked up first: a person can only mark what was shown to them.
  for (const m of away(req, modulesOf(req))) {
    const n = (await fromPortal(req, m)).find((x) => x._id === req.params.id);
    if (n) { await markInPortal(req, m, [n._id]); return res.json({ success: true, data: { ...n, isRead: true } }); }
  }
  const local = modulesOf(req).filter((m) => !remote(m)), known = /^[a-f0-9]{24}$/i.test(req.params.id);
  const doc = local.length && known && await Notification.findOneAndUpdate({ $and: [{ _id: req.params.id }, wanted(req, local)] }, { $addToSet: { readBy: String(req.user._id) } }, { new: true });
  if (!doc) throw new HttpError(404, 'Notification not found.');
  res.json({ success: true, data: view(req.user)(doc) });
}));

module.exports = router;
