// Seeds the Master CRM's OWN database with representative users.
// Idempotent: upserts by email, never overwrites an existing user's password.
// Usage: npm run seed   (uses MASTER_MONGO_URI). Also importable for tests.
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const User = require('../models/User');

const DEFAULT_PASSWORD = process.env.SEED_PASSWORD || 'tesco123';

// 3 MD accounts (full access) + representative users per module/role (names mirror the portals).
const USERS = [
  // --- Managing Directors (super admins) ---
  { name: 'Vimal R', email: 'vimal.md@tescostructures.com', employeeId: 'TES001', designation: 'Managing Director', isSuperAdmin: true },
  { name: 'Praveen MD', email: 'praveen.md@tescostructures.com', employeeId: 'TES002', designation: 'Managing Director', isSuperAdmin: true },
  { name: 'Saleem MD', email: 'saleem.md@tescostructures.com', employeeId: 'TES003', designation: 'Managing Director', isSuperAdmin: true },

  // --- Sales ---
  { name: 'Saleem Khan', email: 'salestescostructures@gmail.com', employeeId: 'TES010', designation: 'Sales Head', department: 'Sales', access: [{ module: 'sales', role: 'Sales Head' }] },
  { name: 'Praveenraja P', email: 'praveenraja@tescostructures.com', employeeId: 'TES011', designation: 'BD Manager', department: 'Sales', access: [{ module: 'sales', role: 'Sales Manager' }] },
  { name: 'Indhumathi T', email: 'indhumathi@tescostructures.com', employeeId: 'TES012', designation: 'Sales Coordinator', department: 'Sales', access: [{ module: 'sales', role: 'Sales Coordinator' }] },

  // --- Design ---
  { name: 'Karthick M', email: 'karthick@tescostructures.com', employeeId: 'TES054', designation: 'Senior Structural Engineer', department: 'Design', access: [{ module: 'design', role: 'Design Head' }] },
  { name: 'Yasar Arafath A', email: 'yasar@tescostructures.com', employeeId: 'TES007', designation: 'Design Engineer', department: 'Design', access: [{ module: 'design', role: 'Design Team' }] },

  // --- Execution ---
  { name: 'Vimal (Exec)', email: 'exec.head@tescostructures.com', employeeId: 'TES020', designation: 'Execution Head', department: 'Execution', access: [{ module: 'execution', role: 'Execution Head' }] },
  { name: 'Mugesh', email: 'mugesh@tescostructures.com', employeeId: 'TES021', designation: 'Site Engineer', department: 'Execution', access: [{ module: 'execution', role: 'Execution Team' }] },

  // --- HRMS ---
  { name: 'HR Admin', email: 'hr@tescostructures.com', employeeId: 'TES030', designation: 'HR Administrator', department: 'HRM', access: [{ module: 'hrms', role: 'HR Admin' }] },

  // --- ERM (self-service) ---
  { name: 'Monica R', email: 'monica.tescodigitals@gmail.com', employeeId: 'TES047', designation: 'Web Developer', department: 'Software Development', access: [{ module: 'erm', role: 'Employee' }] },

  // --- Procurement ---
  { name: 'Purchase Manager', email: 'purchase@tescostructures.com', employeeId: 'TES040', designation: 'Purchase Manager', department: 'Purchase', access: [{ module: 'procurement', role: 'Purchase Manager' }] },
];

async function seed() {
  let created = 0, skipped = 0;
  for (const u of USERS) {
    const existing = await User.findOne({ email: u.email.toLowerCase() });
    if (existing) { skipped++; continue; }
    await User.create({ ...u, password: DEFAULT_PASSWORD });
    created++;
  }
  return { created, skipped, total: USERS.length };
}

module.exports = { seed, USERS, DEFAULT_PASSWORD };

// Run directly (npm run seed) — seeds users + each module's data.
if (require.main === module) {
  const { seedSales } = require('./seedSales');
  const { seedExecution } = require('./seedExecution');
  const { seedDesign } = require('./seedDesign');
  const { seedProcurement } = require('./seedProcurement');
  const { seedHrms } = require('./seedHrms');
  const { seedErm } = require('./seedErm');
  connectDB()
    .then(async () => {
      const u = await seed();
      console.log(`[seed] users — created ${u.created}, skipped ${u.skipped}.`);
      console.log('[seed] sales —', JSON.stringify(await seedSales()));
      console.log('[seed] execution —', JSON.stringify(await seedExecution()));
      console.log('[seed] design —', JSON.stringify(await seedDesign()));
      console.log('[seed] procurement —', JSON.stringify(await seedProcurement()));
      console.log('[seed] hrms —', JSON.stringify(await seedHrms()));
      console.log('[seed] erm —', JSON.stringify(await seedErm()));
      return mongoose.connection.close();
    })
    .then(() => process.exit(0))
    .catch((e) => { console.error('[seed] error:', e.message); process.exit(1); });
}
