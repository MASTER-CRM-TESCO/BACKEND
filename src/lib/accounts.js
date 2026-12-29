// Rules for changing accounts, shared by the MD's user screen, each department's team screen
// and the profile page. Records are assigned to people by name, so a name must stay unique
// and a rename has to follow into the records.
const User = require('../models/User');
const { HttpError } = require('./crud');
const { check } = require('./validate');

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function assertNameFree(name, exceptId) {
  const q = { name: new RegExp(`^${esc(String(name).trim())}$`, 'i') };
  if (exceptId) q._id = { $ne: exceptId };
  if (await User.findOne(q)) throw new HttpError(409, 'Another account already uses this name. Add an initial or surname to tell them apart.');
}

// [model file, fields that hold a person's name]
const NAMED = [
  ['sales/Lead', ['manager']], ['sales/Appointment', ['manager']], ['sales/Quotation', ['manager']],
  ['sales/Order', ['salesperson', 'manager']], ['sales/Payment', ['manager']], ['sales/Pipeline', ['manager', 'assignedTo']],
  ['design/DesignRequest', ['assignedDesigner', 'requestedBy', 'sourceUser', 'submittedBy']], ['design/Designer', ['name']],
  ['design/Document', ['uploadedBy']], ['design/Submittal', ['submittedBy']],
  ['execution/Project', ['engineerName']], ['execution/DailyReport', ['engineerName']],
  ['execution/MaterialRequest', ['engineerName', 'requestedBy']],
  ['execution/Handover', ['salespersonName', 'salesManager']], ['execution/WorkSchedule', ['assignee']], ['procurement/Project', ['salespersonName']],
  ['master/Notification', ['userName']],
];

async function renameEverywhere(from, to) {
  if (!from || from === to || (await User.findOne({ name: from }))) return; // someone else still has this name
  for (const [file, fields] of NAMED) {
    const Model = require(`../models/${file}`);
    for (const f of fields) await Model.updateMany({ [f]: from }, { [f]: to });
  }
  await require('../models/execution/Project').updateMany({ 'dailyTasks.assignee': from }, { $set: { 'dailyTasks.$[t].assignee': to } }, { arrayFilters: [{ 't.assignee': from }] });
}

// People log in with their email, username or Employee ID, so none of these may be another person's,
// whichever of the three it is there.
async function assertLoginFree({ email, username, employeeId }, exceptId) {
  for (const [label, value] of [['Email', email], ['Username', username], ['Employee ID', employeeId]]) {
    const v = String(value || '').trim();
    if (!v) continue;
    const other = await User.findOne({ $or: [{ email: v.toLowerCase() }, { username: v.toLowerCase() }, { employeeId: new RegExp(`^${esc(v)}$`, 'i') }], ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
    if (other) throw new HttpError(409, `${label} ${v} is already used by ${other.name}. Each employee can be added only once.`);
  }
}

function assertAccount(b, partial, { email = true } = {}) {
  const err = check(b, { name: ['required'], email: [...(email ? ['required'] : []), 'email'], phone: ['phone'] }, { partial });
  if (err) throw new HttpError(400, err);
}
function assertPassword(p) {
  if (String(p || '').length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
}

module.exports = { assertLoginFree, assertNameFree, renameEverywhere, assertAccount, assertPassword };
