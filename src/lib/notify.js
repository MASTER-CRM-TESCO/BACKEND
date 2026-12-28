const Notification = require('../models/master/Notification');
const { formerNames } = require('../config/modules');
const { link } = require('../portals/core');

// Record a notification in the background. A failure must never undo the action it describes.
function notify(moduleId, n) {
  if (link()) return Promise.resolve(); // a connected module: the original portal tells its people itself
  return Promise.resolve(Notification.create({ module: moduleId, ...n }))
    .catch((e) => { if (e.code !== 11000) console.error('[notify]', e.message); });
}

// What this user should see in one module: addressed to them, or to a role they hold.
// MDs see everything that goes to a role.
function inbox(user, moduleId) {
  const mine = [{ userName: user.name }];
  if (user.employeeId) mine.push({ employeeId: user.employeeId });
  const roles = user.rolesIn(moduleId);
  mine.push(user.isSuperAdmin ? { 'roles.0': { $exists: true } } : { roles: { $in: [...roles, ...formerNames(moduleId, roles)] } });
  return { module: moduleId, $or: mine };
}

module.exports = { notify, inbox };
