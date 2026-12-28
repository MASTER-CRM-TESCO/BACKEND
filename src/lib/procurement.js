// Purchase order figures and rules, shared by the Procurement routes, dashboard and overview.
// An order is stored as one record per material line; the lines share the PO number. All
// totals, delivery and payment states are worked out here, never stored.
const { num } = require('./money');
const { ymd, daysBetween } = require('./dates');
const { holds } = require('./access');

const VENDOR_STATUS = ['Ongoing', 'Inactive', 'Blocked'];
const PROJECT_STATUS = ['Ongoing', 'On Hold', 'Completed', 'Cancelled'];
const TERMS = ['Advance', '7 Days', '15 Days', '30 Days', '45 Days', '60 Days'];
const UNITS = ['MT', 'Kg', 'Nos', 'Sq.ft', 'Sq.m', 'Rft', 'Mtr', 'Ltr', 'Bag', 'Set', 'Lot'];
const METHODS = ['UPI', 'Cash', 'Cheque', 'Bank Transfer', 'Card', 'Other'];
const CHALLAN_STATUS = ['Received', 'Partial', 'Pending'];
const PURPOSES = ['Supply to Site', 'Job Work', 'Returnable', 'Non-Returnable'];
const STAGES = ['Ordered', 'Processing', 'Dispatched', 'In Transit', 'Reached Site'];

// Client money, vendor payments, new projects and handover decisions belong to the Accounts
// Manager. A Purchase Manager works with vendors, orders, requests and challans.
const isAdmin = (user) => holds(user, 'procurement', 'Accounts Manager');

const text = (v) => String(v ?? '').trim();
const poKey = (v) => text(v).toUpperCase();
const same = (a, b) => !!text(a) && text(a).toLowerCase() === text(b).toLowerCase();
const isOngoing = (s) => ['', 'active', 'ongoing'].includes(text(s).toLowerCase());
const isFab = (v) => /fabricator/i.test(v.type || '');
const pct = (part, whole, done) => (done ? 100 : whole > 0 ? Math.min(99, Math.max(0, Math.round((part / whole) * 100))) : 0);
const overdue = (date, today) => (/^\d{4}-\d{2}-\d{2}/.test(date || '') && date < today ? daysBetween(date, today) : 0);

// Sub total, GST per rate, charges and the rounded grand total of one order.
function totals(lines) {
  const h = lines[0] || {}, igst = h.taxType === 'igst', taxTransport = h.transportGst !== false;
  const loading = num(h.loading), transport = num(h.transport), chargeRate = num(h.chargesGstPct);
  const rates = new Map();
  const add = (rate, taxable) => { if (taxable) { const r = rates.get(rate) || { rate, taxable: 0, gst: 0 }; r.taxable += taxable; r.gst += taxable * rate / 100; rates.set(rate, r); } };
  let sub = 0;
  for (const l of lines) { const a = num(l.qty) * num(l.rate); sub += a; add(num(l.gstPct), a); }
  const charges = loading + (taxTransport ? transport : 0);
  add(chargeRate, charges);
  const byRate = [...rates.values()].sort((a, b) => a.rate - b.rate), gst = byRate.reduce((s, r) => s + r.gst, 0);
  const exact = sub + charges + gst + (taxTransport ? 0 : transport), grand = Math.round(exact);
  return { sub, loading, transport, transportGst: taxTransport, taxable: sub + charges, gst, igst, byRate, roundOff: grand - exact, grand };
}

function lineState(l, today = ymd()) {
  const qty = num(l.qty), got = num(l.received), done = qty > 0 && got >= qty, late = done ? 0 : overdue(l.expDate, today);
  return { amount: qty * num(l.rate), pending: Math.max(qty - got, 0), delivery: done ? 'Completed' : late ? 'Overdue' : l.expDate === today ? 'Due today' : got > 0 ? 'Partial' : 'Pending' };
}

// One summary per PO number.
function groupOrders(lines, vendors = [], today = ymd()) {
  const byPo = new Map();
  for (const raw of lines) { const l = raw.toObject ? raw.toObject() : raw; const k = poKey(l.po); if (k) byPo.set(k, [...(byPo.get(k) || []), l]); }
  return [...byPo].map(([po, ls]) => {
    ls.sort((a, b) => num(a.sort) - num(b.sort));
    const h = ls[0], t = totals(ls), sum = (k) => ls.reduce((s, l) => s + num(l[k]), 0), units = [...new Set(ls.map((l) => l.unit).filter(Boolean))];
    const qty = sum('qty'), received = ls.reduce((s, l) => s + Math.min(num(l.received), num(l.qty)), 0), paid = sum('paid'), out = Math.max(t.grand - paid, 0);
    const delivered = qty > 0 && received >= qty, settled = t.grand > 0 && out <= 0.5;
    const first = (k) => ls.map((l) => l[k]).filter(Boolean).sort()[0] || '';
    const late = delivered ? 0 : Math.max(0, ...ls.filter((l) => num(l.received) < num(l.qty)).map((l) => overdue(l.expDate, today)));
    const payLate = settled ? 0 : Math.max(0, ...ls.map((l) => overdue(l.dueDate, today)));
    const vendor = vendors.find((v) => v.vid === h.vid);
    return {
      po, poType: h.poType || '', poDate: h.poDate, createdAt: ls.map((l) => l.createdAt).filter(Boolean).sort((a, b) => new Date(a) - new Date(b))[0], updatedAt: ls.map((l) => l.updatedAt).filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0],
      vid: h.vid || '', vendorName: vendor ? vendor.name : h.vendorName || h.vid || '', projects: h.projects && h.projects.length ? h.projects : [h.project].filter(Boolean),
      ...Object.fromEntries(['loading', 'transport', 'chargesGstPct', 'taxType', 'transportGst', 'paymentMethod', 'terms', 'notes', 'deliveryDate', 'deliveryAddress', 'invoice', 'attachments', 'fabAddress', 'fabMobile', 'client', 'siteEngineer', 'siteMobile', 'siteAddress', 'mrRef', 'createdBy'].map((k) => [k, h[k]])),
      items: ls.map((l) => ({ ...Object.fromEntries(['id', 'material', 'description', 'spec', 'hsn', 'make', 'weight', 'project', 'qty', 'unit', 'rate', 'gstPct', 'received', 'expDate', 'dueDate', 'paid'].map((k) => [k, l[k]])), ...lineState(l, today) })),
      totals: t, value: t.grand, paid, out, qty, received, pending: ls.reduce((s, l) => s + lineState(l).pending, 0), unit: units.length === 1 ? units[0] : '',
      expDate: first('expDate') || h.deliveryDate || '', dueDate: first('dueDate'), overdueDays: late, payOverdueDays: payLate,
      delPct: pct(received, qty, delivered), payPct: pct(paid, t.grand, settled),
      delivery: delivered ? 'Completed' : late ? 'Overdue' : !delivered && ls.some((l) => l.expDate === today && num(l.received) < num(l.qty)) ? 'Due today' : received > 0 ? 'Partial' : 'Pending',
      payment: settled ? 'Paid' : paid > 0 ? 'Partial' : 'Unpaid',
    };
  }).sort((a, b) => a.po.localeCompare(b.po, undefined, { numeric: true }));
}

// What a Purchase Manager sees: the order without what has been paid.
const withoutPayments = (g) => {
  const { paid, out, payPct, payment, payOverdueDays, dueDate, ...rest } = g;
  return { ...rest, items: g.items.map(({ paid: p, dueDate: d, ...i }) => i) };
};

// An order for several projects is tracked per project. Its value is shared by the line
// amounts; a payment counts for the project it was made for.
function paymentRows(g, pays) {
  const base = { po: g.po, vid: g.vid, vendorName: g.vendorName, dueDate: g.dueDate, payOverdueDays: g.payOverdueDays };
  const names = [...new Set(g.items.map((i) => text(i.project)).filter(Boolean))];
  if (names.length < 2) return [{ ...base, key: g.po, project: g.projects.join(', '), value: g.value, paid: g.paid, out: g.out, status: g.payment, payments: pays, split: false }];
  const all = g.items.reduce((s, i) => s + i.amount, 0) || 1;
  let left = g.value;
  const rest = pays.filter((p) => !names.includes(text(p.project)));
  return names.map((project, i) => {
    const value = i === names.length - 1 ? left : Math.round(g.value * g.items.filter((x) => text(x.project) === project).reduce((s, x) => s + x.amount, 0) / all);
    left -= value;
    const mine = [...pays.filter((p) => text(p.project) === project), ...(i ? [] : rest)];
    const paid = pays.length ? mine.reduce((s, p) => s + num(p.amount), 0) : g.items.filter((x) => text(x.project) === project).reduce((s, x) => s + num(x.paid), 0), out = Math.max(value - paid, 0);
    return { ...base, key: `${g.po}::${project}`, project, value, paid, out, status: value > 0 && out <= 0.5 ? 'Paid' : paid > 0 ? 'Partial' : 'Unpaid', payOverdueDays: out > 0 ? g.payOverdueDays : 0, payments: mine, split: true };
  });
}

// Money received from a client against one project's order value.
function clientOrder(doc, today = ymd()) {
  const r = doc.toObject ? doc.toObject() : { ...doc }, receipts = r.payments || [];
  const received = receipts.length ? receipts.reduce((s, p) => s + num(p.amount), 0) : num(r.collectionSoFar), value = num(r.totalOrderValue), out = value - received;
  return {
    ...r, payments: receipts, totalOrderValue: value, received, out, paidPct: value > 0 ? Math.round((received / value) * 100) : received > 0 ? 100 : 0,
    status: received <= 0 ? 'Unpaid' : value > 0 && received >= value ? 'Paid' : 'Partial', overdueDays: out > 0 ? overdue(r.dueDate, today) : 0,
    lastDate: receipts.map((p) => p.date).filter(Boolean).sort().pop() || '',
  };
}

module.exports = { VENDOR_STATUS, PROJECT_STATUS, TERMS, UNITS, METHODS, CHALLAN_STATUS, PURPOSES, STAGES, isAdmin, text, poKey, same, isOngoing, isFab, totals, groupOrders, withoutPayments, paymentRows, clientOrder };
