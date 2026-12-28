// Rules between the steps of a workflow, and enquiries sent in by the website or ad forms.
process.env.JWT_SECRET = 'test-secret';
const request = require('supertest');
const { memModel } = require('./helpers/memModel');
const sent = [];
require('../src/models/master/Notification').create = async (d) => { sent.push(d); return d; };
const Lead = require('../src/models/sales/Lead');
const store = memModel([{ _id: 'a', id: 'LD-1', name: 'Old Client', email: 'old@x.com', phone: '+91 98765 43210', status: 'HOT', manager: 'M', history: [] }]);
['find', 'findOne', 'create', 'findOneAndUpdate'].forEach((k) => { Lead[k] = store[k]; });
const { Counter } = require('../src/models/sales/Counter');
let seq = 0; Counter.findByIdAndUpdate = async () => ({ seq: (seq += 1) });
const { movesOn } = require('../src/lib/salesRules');
const app = require('../src/app');

let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { console.log('  ✓', n); pass++; } else { console.log('  ✗', n); fail++; } };
const post = (body, key) => request(app).post('/api/sales/leads/intake').set(key ? { 'x-api-key': key } : {}).send(body);

(async () => {
  ok('a lead moves forward', movesOn('HOT', 'ORDER CONFIRMED') && movesOn('ORDER CONFIRMED', 'PAYMENT COLLECTION') && movesOn('PAYMENT COLLECTION', 'COMPLETED'));
  ok('a lead never moves back by itself', !movesOn('PAYMENT COLLECTION', 'ORDER CONFIRMED') && !movesOn('COMPLETED', 'PAYMENT COLLECTION'));

  delete process.env.LEAD_INTAKE_KEY;
  ok('intake is off until a key is set → 503', (await post({ name: 'A' }, 'x')).status === 503);
  process.env.LEAD_INTAKE_KEY = 'intake-test';
  ok('no key or a wrong one → 401', (await post({ name: 'A' })).status === 401 && (await post({ name: 'A' }, 'nope')).status === 401);

  const made = await post({ field_data: [{ name: 'full_name', values: ['Ravi K'] }, { name: 'phone_number', values: ['9000000001'] }, { name: 'city', values: ['Salem'] }], source: 'meta_ads' }, 'intake-test');
  const lead = made.body.id && await Lead.findOne({ id: made.body.id });
  ok('an ad form becomes an unassigned new lead', made.status === 201 && lead.name === 'Ravi K' && lead.phone === '9000000001' && lead.city === 'Salem' && lead.source === 'META LEADS' && lead.status === 'NEW LEAD' && lead.manager === 'Unassigned');
  ok('the office hears about it', sent.some((n) => n.title === 'New Lead Received' && n.roles.includes('Sales Coordinator')));
  ok('the same enquiry again adds nothing', (await post({ name: 'Ravi K', phone: '+91-9000000001'.slice(4) }, 'intake-test')).body.status === 'skipped');
  const more = await post({ name: 'Old Client', email: 'old@x.com', city: 'Hosur' }, 'intake-test'), old = await Lead.findOne({ id: 'LD-1' });
  ok('a known client is filled in, not repeated', more.body.status === 'updated' && old.city === 'Hosur' && old.status === 'HOT' && old.manager === 'M');
  ok('bank alerts are not leads', (await post({ name: 'Your A/C No 1234567 debited' }, 'intake-test')).body.status === 'skipped');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
