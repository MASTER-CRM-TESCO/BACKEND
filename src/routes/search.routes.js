// Search box in the top bar: looks through the main records of every module the user can open.
const express = require('express');
const router = express.Router();
const { handle } = require('../lib/crud');
const { SOURCES } = require('../lib/searchSources');
const { inModule } = require('../portals/core');

router.get('/', handle(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ success: true, data: [] });
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const open = SOURCES.filter((s) => req.user.canAccess(s.module));
  const found = await Promise.all(open.map((s) => inModule(req, s.module, async (user) => {
    if (s.can && !s.can(user)) return [];
    const rows = await s.Model.find({ $and: [{ $or: s.fields.map((f) => ({ [f]: re })) }, s.scope ? s.scope(user) : {}] }).sort({ createdAt: -1 }).limit(5);
    const hits = rows.map((r) => ({ module: s.module, kind: s.kind, link: s.link, ...s.view(r) }));
    return hits.filter((h, i) => hits.findIndex((x) => x.id === h.id) === i); // an order has one record per line
  }, [])));
  res.json({ success: true, data: found.flat().slice(0, 30) });
}));

module.exports = router;
