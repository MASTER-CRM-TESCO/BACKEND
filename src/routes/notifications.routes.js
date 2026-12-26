const express = require('express');
const router = express.Router();
const Notification = require('../models/master/Notification');
const { MODULE_IDS } = require('../config/modules');
const { inbox } = require('../lib/notify');
const { handle, HttpError } = require('../lib/crud');
const { sendReminders } = require('../lib/reminders');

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
const wanted = (req) => {
  const seen = { $or: modulesOf(req).map((m) => inbox(req.user, m)) };
  return (req.user.preferences || {}).paymentAlerts === false ? { $and: [seen, { type: { $ne: 'payment' } }] } : seen;
};

router.get('/:module', handle(async (req, res) => {
  for (const m of modulesOf(req)) await sendReminders(m);
  const filter = wanted(req);
  const items = (await Notification.find(filter).sort({ createdAt: -1 }).limit(100)).map(view(req.user));
  res.json({ success: true, data: items, unreadCount: await Notification.countDocuments({ $and: [filter, { readBy: { $ne: String(req.user._id) } }] }) });
}));

router.post('/:module/read-all', handle(async (req, res) => {
  await Notification.updateMany(wanted(req), { $addToSet: { readBy: String(req.user._id) } });
  res.json({ success: true });
}));

router.patch('/:module/:id/read', handle(async (req, res) => {
  const doc = await Notification.findOneAndUpdate({ $and: [{ _id: req.params.id }, wanted(req)] }, { $addToSet: { readBy: String(req.user._id) } }, { new: true });
  if (!doc) throw new HttpError(404, 'Notification not found.');
  res.json({ success: true, data: view(req.user)(doc) });
}));

module.exports = router;
