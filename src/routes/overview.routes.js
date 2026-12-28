// Headline figures for the Home page cards and the module sidebars.
const express = require('express');
const router = express.Router();
const { handle, HttpError } = require('../lib/crud');
const { isDelayed } = require('../lib/execution');
const { only } = require('../lib/access');
const P = require('../lib/procurement');
const { MODULE_IDS } = require('../config/modules');
const { ymd } = require('../lib/dates');
const { num, inr } = require('../lib/money');
const { inModule } = require('../portals/core');
const { asEmployee } = require('../lib/viewing');
const Notification = require('../models/master/Notification');
const M = (m, n) => require(`../models/${m}/${n}`);

const short = (n) => (n >= 1e7 ? `₹${+(n / 1e7).toFixed(2)}Cr` : n >= 1e5 ? `₹${+(n / 1e5).toFixed(2)}L` : inr(n));
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '0%');
const sum = (rows, k) => rows.reduce((s, r) => s + num(r[k]), 0);
const deals = (rows) => rows.filter((p) => p.stage !== 'Lost');

// Three figures per module, limited to what this user may see. ERM's and HRMS's come from
// /api/erm/stats and /api/hrms/stats, with the sign-in of the original portal.
const STATS = {
  async sales(u) {
    const f = only(u, 'sales', 'Sales Manager', 'Sales Coordinator', 'Sales Head') ? { manager: u.name } : {};
    const [leads, pipe] = await Promise.all([M('sales', 'Lead').find(f), M('sales', 'Pipeline').find(f)]);
    const won = leads.filter((l) => ['ORDER CONFIRMED', 'PAYMENT COLLECTION', 'COMPLETED'].includes(l.status)).length;
    return [[String(leads.length), 'Leads'], [short(sum(deals(pipe), 'value')), 'Pipeline'], [pct(won, leads.length), 'Win rate']];
  },
  async design(u) {
    const reqs = await M('design', 'DesignRequest').find(only(u, 'design', 'Design Team', 'Design Head') ? { assignedDesigner: u.name } : {});
    const n = (...s) => String(reqs.filter((r) => s.includes(r.status)).length);
    return [[n('Assigned', 'In Progress'), 'Active'], [n('Waiting Review'), 'Review'], [n('Approved', 'Completed'), 'Approved']];
  },
  async execution(u) {
    const team = only(u, 'execution', 'Execution Team', 'Execution Head');
    const [sites, reports] = await Promise.all([M('execution', 'Project').find(team ? { engineerName: u.name } : {}), M('execution', 'DailyReport').find({ date: ymd(), ...(team ? { engineerName: u.name } : {}) })]);
    return [[String(sites.filter((p) => p.status !== 'Completed').length), 'Sites'], [String(reports.length), 'Updates'], [String(sites.filter((p) => isDelayed(p)).length), 'Delayed']];
  },
  async procurement(u) {
    const [lines, vendors] = await Promise.all([M('procurement', 'PurchaseOrder').find({}), M('procurement', 'Supplier').find({})]);
    const orders = P.groupOrders(lines, vendors), waiting = orders.filter((g) => g.delivery !== 'Completed').length;
    return [[String(orders.length), 'POs'], [String(vendors.length), 'Vendors'], P.isAdmin(u) ? [short(sum(orders, 'out')), 'Due'] : [String(waiting), 'Open POs']];
  },
};

// A connected module counts only while the MD is signed in to its portal.
async function company(req) {
  const today = ymd(), year = today.slice(0, 4), month = today.slice(0, 7);
  const [orders, pipe, projects, notes] = await Promise.all([
    inModule(req, 'sales', () => M('sales', 'Order').find({}), []), inModule(req, 'sales', () => M('sales', 'Pipeline').find({}), []), inModule(req, 'execution', () => M('execution', 'Project').find({}), []),
    Notification.find({}).sort({ createdAt: -1 }).limit(500),
  ]);
  const day = (o) => (/^\d{4}-\d{2}/.test(o.dateOfOrder || '') ? o.dateOfOrder : ymd(new Date(o.createdAt || Date.now())));
  const booked = (prefix) => sum(orders.filter((o) => day(o).startsWith(prefix)), 'value');
  const months = Array.from({ length: 6 }, (_, i) => { const d = new Date(Date.UTC(+year, +today.slice(5, 7) - 6 + i, 1)); return [d.toISOString().slice(0, 7), d.toLocaleString('en-IN', { month: 'short', timeZone: 'UTC' })]; });
  const live = projects.filter((p) => p.status !== 'Completed');
  const recent = notes.filter((n) => Date.now() - new Date(n.createdAt) < 30 * 864e5);
  const seen = new Set();
  return {
    year: booked(year), month: booked(month), lastMonth: booked(months[4][0]), monthLabel: months[5][1],
    pipeline: sum(deals(pipe), 'value'), deals: deals(pipe).length,
    sites: live.length, delayed: live.filter((p) => isDelayed(p)).length,
    revenue: months.map(([k, label]) => ({ label, value: +(booked(k) / 1e7).toFixed(2) })),
    activity: Object.fromEntries(MODULE_IDS.map((m) => [m, recent.filter((n) => n.module === m).length])),
    feed: notes.filter((n) => !seen.has(n.title + n.message) && seen.add(n.title + n.message)).slice(0, 6).map((n) => ({ module: n.module, title: n.title, sub: n.message, at: n.createdAt, link: n.link })),
  };
}

router.get('/', handle(async (req, res) => {
  const open = Object.keys(STATS).filter((m) => req.user.canAccess(m));
  const stats = await Promise.all(open.map((m) => inModule(req, m, STATS[m])));
  res.json({ success: true, data: { modules: Object.fromEntries(open.flatMap((m, i) => (stats[i] ? [[m, stats[i]]] : []))), company: req.user.isSuperAdmin ? await company(req) : null } });
}));

// The figures of one module for the employee whose account is being viewed.
router.get('/:module', asEmployee(), handle(async (req, res) => {
  const m = req.params.module;
  if (!Object.hasOwn(STATS, m) || !req.user.canAccess(m)) throw new HttpError(403, `No access to the ${m} module.`);
  res.json({ success: true, data: await inModule(req, m, STATS[m]) });
}));

module.exports = router;
