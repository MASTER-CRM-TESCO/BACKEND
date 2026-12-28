// View Individual Accounts: the employees of a module, opening and closing a view, what the
// employee has done, and the log of who viewed whom. For the Managing Directors only; how the
// module itself is shown as the employee is in lib/viewing.js.
const express = require('express');
const router = express.Router();
const AccountView = require('../models/master/AccountView');
const { handle } = require('../lib/crud');
const { linked, portals } = require('../portals/core');
const { VIEWABLE, assertAllowed, listAccounts, findAccount, enterView, record, endVisit } = require('../lib/viewing');
const { activityOf } = require('../lib/activity');

const shown = ({ user, ...u }) => u;
const send = (res, data) => res.json({ success: true, data });

router.use('/:module', (req, res, next) => handle(async () => { assertAllowed(req, req.params.module); next(); })(req, res));

router.get('/:module', handle(async (req, res) => {
  const m = req.params.module;
  res.json({ success: true, data: await listAccounts(req, m), roles: VIEWABLE[m], source: linked(m) ? portals[m].name : 'Master CRM' });
}));

router.get('/:module/log', handle(async (req, res) => {
  const rows = await AccountView.find({ module: req.params.module }).sort({ startedAt: -1 }).limit(200);
  send(res, rows.map((v) => ({ id: String(v._id), viewerName: v.viewerName, accountName: v.accountName, employeeId: v.employeeId, role: v.role, source: v.source, startedAt: v.startedAt, lastAt: v.lastAt, endedAt: v.endedAt || null, pages: v.pages, blocked: v.blocked })));
}));

router.post('/:module/:id/open', handle(async (req, res) => {
  const { account } = await findAccount(req, req.params.module, req.params.id);
  await record(req, req.params.module, account);
  send(res, shown(account));
}));

router.post('/:module/:id/close', handle(async (req, res) => {
  await endVisit(req, req.params.module, { id: req.params.id });
  send(res, null);
}));

router.get('/:module/:id/activity', handle(async (req, res) => {
  const { module: m, id } = req.params;
  await enterView(req, m, id, 'activity');
  send(res, await req.viewing.run(() => activityOf(m, req.user.name)));
}));

module.exports = router;
