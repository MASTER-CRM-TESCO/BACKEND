// Fixed values of the sales process, as used by the original Sales portals.
const LEAD_STATUS = ['NEW LEAD', 'HOT', 'WARM', 'COLD', 'APPT FIXED', 'QUOTATION SEND', 'NEGOTIATION', 'ORDER CONFIRMED', 'PAYMENT COLLECTION', 'COMPLETED', 'JUNK', 'LOST'];
const CLOSED = ['ORDER CONFIRMED', 'PAYMENT COLLECTION', 'COMPLETED', 'JUNK', 'LOST']; // no more follow-ups
const STAGES = ['New', 'Hot', 'Warm', 'Cold', 'Appointment Fixed', 'Lost'];
const APPT_STATUS = ['Waiting', 'Assigned', 'Upcoming', 'Started', 'Completed', 'Cancelled'];

function stageOf(status) {
  const s = String(status || '').toLowerCase();
  if (s.includes('hot')) return 'Hot';
  if (s.includes('warm') || s.includes('quotation')) return 'Warm';
  if (s.includes('lost')) return 'Lost';
  if (s.includes('cold') || s.includes('junk')) return 'Cold';
  if (s.includes('appt') || s.includes('appoint')) return 'Appointment Fixed';
  return 'New';
}
const isUnassigned = (m) => !m || /unassigned/i.test(m);

// An order, a payment plan or a payment moves its lead forward, never back.
const LATE = ['ORDER CONFIRMED', 'PAYMENT COLLECTION', 'COMPLETED'];
const movesOn = (from, to) => from !== to && (!LATE.includes(to) || LATE.indexOf(from) < LATE.indexOf(to));

module.exports = { movesOn, LEAD_STATUS, CLOSED, STAGES, APPT_STATUS, stageOf, isUnassigned };
