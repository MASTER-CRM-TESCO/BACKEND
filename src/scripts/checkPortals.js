// npm run check:portals
// Compares what the original portals hold with what Master CRM shows of it, before the modules
// are switched on or at any time later. It only reads. It signs in with logins typed here, each
// person's own, and keeps none of them. It never opens a database.
require('dotenv').config();
const readline = require('readline');
require('../portals');
const { portals, linked, linkFor } = require('../portals/core');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const lines = rl[Symbol.asyncIterator]();
let hidden = false;
const echo = rl._writeToOutput.bind(rl);
rl._writeToOutput = (s) => { if (!hidden) echo(s); };
async function ask(question, secret) {
  process.stdout.write(question);
  hidden = !!secret && !!process.stdin.isTTY;
  const { value } = await lines.next();
  if (hidden) process.stdout.write('\n');
  hidden = false;
  return String(value || '').trim();
}

const twice = (list) => { const n = {}; for (const x of list.filter(Boolean)) n[x] = (n[x] || 0) + 1; return Object.keys(n).filter((k) => n[k] > 1); };
const some = (list) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''}`;
const listOf = (r) => (Array.isArray(r) ? r : r && typeof r === 'object' ? Object.values(r).find(Array.isArray) : null);
// These show a selection or a calculation on purpose, so their number may differ from the portal's.
const DERIVED = { SalesPipeline: 'one per lead with a value, as the portals show it' };

async function check(id) {
  const p = portals[id];
  if (!linked(id)) { console.log(`\n${p.name}: no address set, not connected.`); return; }
  console.log(`\n${p.name}`);
  const userId = await ask('  Login (empty to skip): ');
  if (!userId) return;
  const password = await ask('  Password: ', true), role = p.roles ? await ask(`  Role (${p.roles.join(' / ')}): `) : undefined;
  const { token, r } = await p.login({ userId, password, role });
  if (!token) { p.api.answer(r, 'POST', '/login'); throw new Error('The sign-in was not accepted.'); }
  const L = await linkFor({ headers: { [`x-${id}-token`]: token }, user: { _id: 'check', rolesIn: () => [], canAccess: () => false } }, id);
  console.log(`  Signed in as ${L.session.name}, ${L.session.role}. The numbers are those this person may see.`);

  const read = new Map(), call = L.call;
  L.call = async (path, opts) => { const got = await call(path, opts), l = listOf(got); const k = path.split('?')[0]; if (l) { if (!read.has(k)) read.set(k, new Set()); l.forEach((x, i) => read.get(k).add((x && (x._id || x.id)) || `${path} ${i}`)); } return got; }; // long lists come in pages that overlap
  for (const [name, model] of Object.entries(p.models || {})) {
    read.clear();
    L.fresh();
    try {
      const rows = await model.bound(L).find({}), ids = twice(rows.map((x) => x.id || x.ref));
      console.log(`  ${name}: ${rows.length} shown. Portal: ${[...read].map(([k, n]) => `${k} ${n.size}`).join(', ') || 'no list'}${DERIVED[name] ? ` (${DERIVED[name]})` : ''}`);
      if (ids.length) console.log(`    Same number used more than once: ${some(ids)}`);
      if (name === 'SalesLead') { const phones = twice(rows.map((x) => String(x.phone).replace(/\D/g, '').slice(-10))); if (phones.length) console.log(`    ${phones.length} phone numbers appear on more than one lead.`); }
    } catch (e) { console.log(`  ${name}: could not be read. ${e.message}`); }
  }
  if (id === 'handover') console.log(`  Handovers: ${(await L.get('/handovers')).handovers.length} in the portal.`);
}

(async () => {
  for (const id of Object.keys(portals)) { try { await check(id); } catch (e) { console.log(`  ${e.message}`); } }
  rl.close();
  process.exit(0);
})();
