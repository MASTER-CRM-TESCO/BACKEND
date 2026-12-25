// Central registry of Master CRM modules and the roles each one supports.
// These role names mirror the real portals so the frontend role switchers map 1:1.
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
    roles: ['HR Admin', 'HR Manager'],
  },
  erm: {
    id: 'erm',
    name: 'ERP / ERM',
    roles: ['Employee', 'Manager'],
  },
  procurement: {
    id: 'procurement',
    name: 'Procurement',
    roles: ['Purchase Manager', 'Purchase Admin'],
  },
};

const MODULE_IDS = Object.keys(MODULES);

// Validate that a (module, role) pair is legal per the registry.
function isValidAccess(moduleId, role) {
  const m = MODULES[moduleId];
  return !!m && m.roles.includes(role);
}

module.exports = { MODULES, MODULE_IDS, isValidAccess };
