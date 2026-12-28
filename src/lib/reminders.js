// Date-based notifications (follow-up due, payment due). They are worked out when someone
// opens their notifications, at most every five minutes, and each one is sent only once.
const { notify } = require('./notify');
const { ymd, daysBetween } = require('./dates');
const { num, inr } = require('./money');

const WINDOW = 5 * 60 * 1000;
const last = {};

const JOBS = {
  async sales(today) {
    const Lead = require('../models/sales/Lead');
    const Payment = require('../models/sales/Payment');
    const { CLOSED } = require('./salesRules');
    const ISO = /^\d{4}-\d{2}-\d{2}/;
    for (const l of await Lead.find({ status: { $nin: CLOSED }, followUpDone: { $ne: true } })) {
      if (!ISO.test(l.followUp || '') || l.followUp.slice(0, 10) > today) continue;
      const day = l.followUp.slice(0, 10);
      notify('sales', {
        onceKey: `lead-followup:${l.id}:${day}`, type: 'lead', title: 'Follow-up Reminder', link: '/sales/lead-management',
        message: `Follow-up with ${l.name} (${l.id}) ${day === today ? 'is due today' : `was due on ${day.split('-').reverse().join('-')}`}.`,
        userName: l.manager, roles: ['Sales Coordinator', 'Sales Head'],
      });
    }
    for (const p of await Payment.find({})) {
      const due = num(p.pendingPayments);
      if (!ISO.test(p.dueDate || '') || due <= 0) continue;
      const day = p.dueDate.slice(0, 10), days = daysBetween(today, day);
      if (days > 3) continue;
      const kind = days > 0 ? 'soon' : days === 0 ? 'today' : 'overdue';
      const when = { soon: `is due on ${day.split('-').reverse().join('-')}`, today: 'is due today', overdue: `is overdue since ${day.split('-').reverse().join('-')}` }[kind];
      notify('sales', {
        onceKey: `payment-${kind}:${p.id}:${day}`, type: 'payment', link: '/sales/payment-collection',
        title: { soon: 'Payment Due Soon', today: 'Payment Due Today', overdue: 'Payment Overdue' }[kind],
        message: `Payment of ${inr(due)} from ${p.customer || p.leadId || p.id} ${when}.`,
        userName: p.manager, roles: ['Sales Coordinator', 'Sales Head'],
      });
    }
  },

  // A site without an update today: its engineer is reminded until the update is sent.
  async execution(today) {
    const Project = require('../models/execution/Project');
    const DailyReport = require('../models/execution/DailyReport');
    const done = new Set((await DailyReport.find({ date: today })).map((r) => r.projectId));
    for (const p of await Project.find({ status: { $ne: 'Completed' }, engineerName: { $nin: ['Unassigned', '', null] } })) {
      if (!done.has(p.id)) notify('execution', { onceKey: `site-update:${p.id}:${today}`, type: 'pending', title: 'Daily update pending', message: p.projectName, userName: p.engineerName, link: `/execution/submit-update?project=${p.id}` });
    }
  },

  // Late deliveries go to everyone in Procurement, payments that are due to the Accounts Manager.
  async procurement(today) {
    const P = require('./procurement');
    const orders = P.groupOrders(await require('../models/procurement/PurchaseOrder').find({}), await require('../models/procurement/Supplier').find({}), today);
    for (const g of orders) {
      const link = `/procurement/purchase-orders?open=${encodeURIComponent(g.po)}`;
      if (g.overdueDays > 0) notify('procurement', { onceKey: `po-late:${g.po}:${g.expDate}`, type: 'delivery', title: 'Delivery overdue', message: `${g.po} from ${g.vendorName} is ${g.overdueDays} day(s) late.`, roles: ['Purchase Manager', 'Accounts Manager'], link });
      if (g.payOverdueDays > 0) notify('procurement', { onceKey: `po-due:${g.po}:${g.dueDate}`, type: 'payment', title: 'Vendor payment overdue', message: `${inr(g.out)} to ${g.vendorName} for ${g.po}.`, roles: ['Accounts Manager'], link: `/procurement/payment-progress?tab=vendor&open=${encodeURIComponent(g.po)}` });
    }
  },
};

async function sendReminders(moduleId) {
  if (!JOBS[moduleId] || Date.now() - (last[moduleId] || 0) < WINDOW) return;
  last[moduleId] = Date.now();
  try { await JOBS[moduleId](ymd()); } catch (e) { console.error('[reminders]', e.message); }
}

module.exports = { sendReminders, JOBS };
