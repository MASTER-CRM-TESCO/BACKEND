// Central registry of Master CRM modules and the roles each one supports.
// These role names mirror the login roles of the real portals:
// - HRMS has a single kind of login, the HR admin.
// - ERM has a single kind of login. Manager Access there comes from the ERM account itself.
// - Procurement tells the Purchase Manager (no money) from the Accounts Manager (full portal).
// Access control is driven entirely by this registry + the User.access grants.

const MODULES = {
  sales: {
    id: 'sales',
    name: 'Sales CRM',
    roles: ['Sales Head', 'Sales Manager', 'Sales Coordinator'],
  },
  design: {
    id: 'design',
    name: 'Design CRM',
    roles: ['Design Head', 'Design Team'],
  },
  execution: {
    id: 'execution',
    name: 'Execution CRM',
    roles: ['Execution Head', 'Execution Team'],
  },
  hrms: {
    id: 'hrms',
    name: 'HRMS',
    roles: ['HR Admin'],
  },
  erm: {
    id: 'erm',
    name: 'ERP / ERM',
    roles: ['ERM'],
  },
  procurement: {
    id: 'procurement',
    name: 'Procurement',
    roles: ['Purchase Manager', 'Accounts Manager'],
  },
};

const MODULE_IDS = Object.keys(MODULES);

// The login role of the MD accounts (User.isSuperAdmin). It belongs to no single module.
const MD_ROLE = 'Managing Director';

// Role names used before December 2026. Accounts and notifications saved with them keep working.
const FORMER_ROLES = {
  hrms: { 'HR Manager': 'HR Admin' },
  erm: { Employee: 'ERM', Manager: 'ERM' },
  procurement: { 'Purchase Admin': 'Accounts Manager' },
};
const currentRole = (moduleId, role) => (FORMER_ROLES[moduleId] || {})[role] || role;
const formerNames = (moduleId, roles) => Object.entries(FORMER_ROLES[moduleId] || {}).filter(([, now]) => roles.includes(now)).map(([old]) => old);

// The module a login role belongs to.
const moduleOfRole = (role) => MODULE_IDS.find((id) => MODULES[id].roles.includes(role));

// Validate that a (module, role) pair is legal per the registry.
function isValidAccess(moduleId, role) {
  const m = MODULES[moduleId];
  return !!m && m.roles.includes(role);
}

module.exports = { MODULES, MODULE_IDS, MD_ROLE, isValidAccess, currentRole, formerNames, moduleOfRole };
