// Master CRM can share a database with other applications, so every model must write to a
// clearly named collection of its own. No live MongoDB required.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const OWN = /^(master|sales|design|exec|hrms|erm|procurement)_[a-z_]+$/;

// Collections the six original portals keep in the shared database. Master CRM must never use them.
const ORIGINAL = `accessroles assets departments design_activities design_boqs design_designers design_documents
  design_drawings design_files design_notifications design_requests design_revisions design_submittals design_users
  designations employees ep_notifications ho_handovers ho_notifications managers material_counters
  material_requests notifications purchase_challans purchase_files purchase_form_files purchase_forms purchase_invoices
  purchase_managers purchase_orders purchase_payments purchase_project_history purchase_project_payments purchase_projects purchase_suppliers
  users`.split(/\s+/);

const load = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((f) => {
  const p = path.join(dir, f.name);
  if (f.isDirectory()) load(p); else if (f.name.endsWith('.js')) require(p);
});
load(path.join(__dirname, '../src/models'));

const names = mongoose.modelNames().map((n) => mongoose.model(n).collection.name);
let fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ✓', name); } catch (e) { console.log('  ✗', name, '→', e.message); fail++; } };

console.log('Collections');
t('every collection has a Master CRM prefix', () => assert.deepStrictEqual(names.filter((n) => !OWN.test(n)), []));
t('no collection of an original portal is used', () => assert.deepStrictEqual(names.filter((n) => ORIGINAL.includes(n)), []));
t('no two models share a collection', () => assert.strictEqual(new Set(names).size, names.length));
t('accounts are stored in master_users', () => assert.strictEqual(mongoose.model('User').collection.name, 'master_users'));

console.log(`\n${4 - fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
