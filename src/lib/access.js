// Role checks used by the module routes. MDs (super admins) hold every role.
const holds = (user, moduleId, ...roles) =>
  !!user && (user.isSuperAdmin || user.rolesIn(moduleId).some((r) => roles.includes(r)));

// True when `role` is the most a user has in a module: none of `above` is held.
const only = (user, moduleId, role, ...above) =>
  !user.isSuperAdmin && holds(user, moduleId, role) && !holds(user, moduleId, ...above);

module.exports = { holds, only };
