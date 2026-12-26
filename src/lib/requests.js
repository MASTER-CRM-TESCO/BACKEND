// Requests that employees file and that go to their manager first and then to HR: leave and
// permission, allowance claims, and attendance corrections.
const { HttpError, byId } = require('./crud');
const { inr } = require('./money');
const S = require('./staff');

const dmy = (d) => String(d || '').split('-').reverse().join('-');
const KINDS = {
  leaves: { Model: require('../models/erm/Leave'), link: '/erm/leave-management', hrLink: '/hrms/approvals', type: 'leave', label: (r) => (r.requestType === 'permission' ? 'Permission' : r.leaveType || 'Leave'), when: (r) => (r.requestType === 'permission' ? `${dmy(r.date)}, ${r.startTime} to ${r.endTime}` : r.startDate === r.endDate ? dmy(r.startDate) : `${dmy(r.startDate)} to ${dmy(r.endDate)}`) },
  allowances: { Model: require('../models/erm/Allowance'), link: '/erm/allowance', hrLink: '/hrms/allowance', type: 'allowance', label: (r) => `${r.type === 'petrol' ? 'Petrol' : 'Travel'} allowance`, when: (r) => `${dmy(r.date)}, ${inr(r.amount)}` },
  'attendance-requests': { Model: require('../models/erm/AttendanceRequest'), link: '/erm/attendance', hrLink: '/hrms/approvals?tab=attendance', type: 'attendance', label: () => 'Attendance request', when: (r) => dmy(r.date) },
};

function decisionOf(body) {
  const d = String((body && body.decision) || '');
  if (!['Approved', 'Rejected'].includes(d)) throw new HttpError(400, 'Choose Approved or Rejected.');
  return d;
}
async function load(kind, id) {
  const doc = await KINDS[kind].Model.findOne(byId(id, '_id'));
  if (!doc) throw new HttpError(404, 'Request not found.');
  return doc;
}
// How much of a claim is paid. Without an amount the whole claim is approved.
function amounts(claim, body, fallback = claim) {
  const v = body.approvedAmount === undefined || body.approvedAmount === '' ? fallback : Number(body.approvedAmount);
  if (!Number.isFinite(v) || v < 0 || v > claim) throw new HttpError(400, `Approved amount must be between 0 and ${inr(claim)}.`);
  return { approvedAmount: v, rejectedAmount: Math.round((claim - v) * 100) / 100 };
}

// Tier 1. A rejection by the manager ends the request.
async function managerDecision(kind, doc, body, byName) {
  const k = KINDS[kind], decision = decisionOf(body), ok = decision === 'Approved', now = new Date();
  if (doc.status !== 'pending') throw new HttpError(409, `This request is already ${doc.status}.`);
  if (doc.managerStatus) throw new HttpError(409, `The manager has already ${doc.managerStatus.toLowerCase()} this request.`);
  const set = { managerStatus: decision, managerStatusBy: byName, managerStatusAt: now };
  if (kind !== 'allowances') set.managerComment = String(body.comment || '').trim();
  else Object.assign(set, ok ? amounts(doc.amount, body) : { approvedAmount: 0, rejectedAmount: doc.amount }, { amountComment: String(body.comment || '').trim() });
  if (!ok) Object.assign(set, { status: 'rejected', reviewedBy: `Manager (${byName})`, reviewedAt: now });
  const saved = await k.Model.findOneAndUpdate({ _id: doc._id, managerStatus: '', status: 'pending' }, set, { new: true });
  if (!saved) throw new HttpError(409, 'Someone else has just decided this request.');
  S.notifyEmployee(doc.employeeId, { type: k.type, title: `${k.label(doc)} ${ok ? 'approved by your manager' : 'rejected'}`, message: `${k.when(doc)}. ${ok ? 'HR will make the final decision.' : `Rejected by ${byName}.`}${body.comment ? ` ${body.comment}` : ''}`, link: k.link });
  if (ok) S.notifyHR({ type: k.type, title: `${k.label(doc)} to review`, message: `${doc.employeeName}: ${k.when(doc)}. Approved by ${byName}.`, link: k.hrLink });
  return saved;
}

// Tier 2. HR decides after the manager has approved. Someone without a manager goes straight to HR.
async function hrDecision(kind, doc, body, byName) {
  const k = KINDS[kind], decision = decisionOf(body), ok = decision === 'Approved', now = new Date();
  if (doc.status !== 'pending') throw new HttpError(409, `This request is already ${doc.status}.`);
  const set = { status: ok ? 'approved' : 'rejected', hrComment: String(body.comment || '').trim(), reviewedBy: byName, reviewedAt: now };
  if (doc.managerStatus !== 'Approved') {
    const emp = await require('../models/hrms/Employee').findOne({ employeeId: doc.employeeId });
    if (emp && emp.assignedTo) throw new HttpError(409, 'The manager has not approved this request yet.');
    Object.assign(set, { managerStatus: decision, managerStatusBy: byName, managerStatusAt: now });
  }
  if (kind === 'allowances') Object.assign(set, ok ? amounts(doc.amount, body, doc.managerStatus === 'Approved' ? doc.approvedAmount : doc.amount) : { approvedAmount: 0, rejectedAmount: doc.amount });
  const saved = await k.Model.findOneAndUpdate({ _id: doc._id, status: 'pending' }, set, { new: true });
  if (!saved) throw new HttpError(409, 'Someone else has just decided this request.');
  const paid = kind === 'allowances' && ok ? ` Approved amount ${inr(set.approvedAmount)}.` : '';
  S.notifyEmployee(doc.employeeId, { type: k.type, title: `${k.label(doc)} ${set.status}`, message: `${k.when(doc)}.${paid}${set.hrComment ? ` ${set.hrComment}` : ''}`, link: k.link });
  return saved;
}

module.exports = { KINDS, load, managerDecision, hrDecision, dmy };
