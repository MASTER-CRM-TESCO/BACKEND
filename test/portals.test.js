// The department modules on the original portals: how their values are read, how two people's
// changes to one record are combined, and that nobody gains rights through a portal sign-in.
process.env.JWT_SECRET = 'test-secret';
const test = require('node:test');
const assert = require('node:assert');
const { sales, dayOf, time24, time12, followOf, statusOf } = require('../src/portals/sales');
const { settle } = require('../src/lib/crud');
const { connected } = require('../src/portals');

test('dates, times and statuses in every spelling of the original Sales apps', () => {
  for (const v of ['Jan 5, 2026', '05-01-2026, 04:30 PM', '2026-01-05T16:30', '5 January 2026']) assert.equal(dayOf(v), '2026-01-05', v);
  assert.equal(dayOf('Pending'), '');
  assert.equal(followOf('05-01-2026, 04:30 PM'), '2026-01-05T16:30');
  assert.equal(followOf('2026-01-05T16:30'), '2026-01-05T16:30');
  assert.equal(followOf('No Date'), '');
  for (const [a, b] of [['12:05 AM', '00:05'], ['12:05 PM', '12:05'], ['04:30 PM', '16:30'], ['16:30', '16:30']]) { assert.equal(time24(a), b); assert.equal(time24(time12(b)), b); }
  assert.deepEqual(['Hot Leads', 'Order Confirmed', 'Payment Collection', 'Completed', 'New Lead', 'JUNK'].map(statusOf), ['HOT', 'ORDER CONFIRMED', 'PAYMENT COLLECTION', 'COMPLETED', 'NEW LEAD', 'JUNK']);
});

test('changes to different fields are combined; the same field is a conflict', () => {
  const was = { name: 'A', phone: '1' };
  assert.deepEqual(settle({ name: 'B', phone: '1' }, was, { name: 'A', phone: '2' }), { name: 'B' });
  assert.throws(() => settle({ name: 'B' }, was, { name: 'C' }), (e) => e.status === 409 && e.code === 'CHANGED');
  assert.deepEqual(settle({ name: 'B' }, was, { name: 'B' }), { name: 'B' });
});

test('a Sales sign-in gives only the role of the server that issued it', () => {
  const s = sales.parse('1|token');
  assert.equal(s.server, 'SALES_MANAGER_API_URL');
  assert.equal(sales.who({ user: { id: 1, name: 'M', role: 'Sales Manager' } }, s).role, 'Sales Manager');
  assert.equal(sales.who({ user: { id: 1, name: 'M', role: 'Sales Head' } }, s).role, null);
  assert.throws(() => sales.parse('9|token'));
  assert.throws(() => sales.parse('token'));
});

test('without addresses no module is connected', () => {
  assert.deepEqual(connected(), []);
});
