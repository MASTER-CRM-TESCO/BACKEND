// Sample requests for development, from the employees in seedHrms.js.
const Allowance = require('../models/erm/Allowance');
const Complaint = require('../models/erm/Complaint');
const Payslip = require('../models/erm/Payslip');
const { ymd } = require('../lib/dates');
const { payslipFor, monthOf, addDays } = require('../lib/attendance');

const who = { employeeId: 'TES012', employeeName: 'Indhumathi T' };
async function seedErm() {
  const prev = addDays(`${ymd().slice(0, 7)}-01`, -1), m = monthOf({ month: +prev.slice(5, 7), year: +prev.slice(0, 4) });
  const once = async (Model, docs) => ((await Model.countDocuments()) ? 0 : (await Model.insertMany(docs)).length);
  return {
    allowances: await once(Allowance, [{ ...who, type: 'travel', purpose: 'Client Meeting', fromLocation: 'Chennai Office', toLocation: 'Client site, Sriperumbudur', date: ymd(), transport: 'Car', distance: 42, amount: 630 }]),
    complaints: await once(Complaint, [{ ...who, subject: 'Laptop running slow', description: 'The office laptop needs a service or an upgrade.', priority: 'medium' }]),
    payslips: await once(Payslip, [{ ...who, month: m.month, year: m.year, monthLabel: m.label, status: 'processed', source: 'structure', ...payslipFor({ salary: 32000 }) }]),
  };
}
module.exports = { seedErm };
