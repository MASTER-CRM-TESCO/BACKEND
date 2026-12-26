const { only, holds } = require('./access');
const design = (n) => require(`../models/design/${n}`);
const exec = (n) => require(`../models/execution/${n}`);
const sales = (n) => require(`../models/sales/${n}`);
const proc = (n) => require(`../models/procurement/${n}`);
const own = (field) => (u) => (only(u, 'sales', 'Sales Manager', 'Sales Coordinator', 'Sales Head') ? { [field]: u.name } : {});

const SOURCES = [
  { module: 'sales', kind: 'Lead', link: '/sales/lead-management', Model: sales('Lead'), fields: ['id', 'name', 'company', 'phone', 'location'], scope: own('manager'), view: (r) => ({ id: r.id, title: r.name, sub: r.status }) },
  { module: 'sales', kind: 'Quotation', link: '/sales/quotations', Model: sales('Quotation'), fields: ['id', 'client', 'leadId'], scope: own('manager'), view: (r) => ({ id: r.id, title: r.client, sub: r.approvalStatus }) },
  { module: 'sales', kind: 'Order', link: '/sales/order-confirmation', Model: sales('Order'), fields: ['id', 'client', 'leadId'], scope: own('salesperson'), view: (r) => ({ id: r.id, title: r.client, sub: r.type }) },
  { module: 'design', kind: 'Design request', link: '/design/design-requests', can: (u) => holds(u, 'design', 'Design Head'), Model: design('DesignRequest'), fields: ['id', 'projectName', 'clientName', 'leadId'], view: (r) => ({ id: r.id, title: r.projectName, sub: r.status }) },
  { module: 'design', kind: 'Design task', link: '/design/assigned-tasks', can: (u) => only(u, 'design', 'Design Team', 'Design Head'), Model: design('DesignRequest'), fields: ['id', 'projectName', 'clientName', 'leadId'], scope: (u) => ({ assignedDesigner: u.name }), view: (r) => ({ id: r.id, title: r.projectName, sub: r.status }) },
  { module: 'execution', kind: 'Site', link: '/execution/projects', can: (u) => holds(u, 'execution', 'Execution Head'), Model: exec('Project'), fields: ['id', 'projectName', 'clientName', 'location', 'handoverRef'], view: (r) => ({ id: r.id, title: r.projectName, sub: `${r.clientName || ''} · ${r.status}` }) },
  { module: 'execution', kind: 'My site', link: '/execution/my-sites', can: (u) => only(u, 'execution', 'Execution Team', 'Execution Head'), Model: exec('Project'), fields: ['id', 'projectName', 'clientName', 'location'], scope: (u) => ({ engineerName: u.name }), view: (r) => ({ id: r.id, title: r.projectName, sub: `${r.clientName || ''} · ${r.status}` }) },
  { module: 'execution', kind: 'Handover', link: '/execution/handovers', can: (u) => holds(u, 'execution', 'Execution Head'), Model: exec('Handover'), fields: ['ref', 'projectName', 'clientName', 'location', 'leadId'], view: (r) => ({ id: r.ref, title: r.clientName || r.projectName, sub: `${r.ref} · ${r.status}` }) },
  { module: 'execution', kind: 'Material request', link: '/execution/material-requests', can: (u) => holds(u, 'execution', 'Execution Head'), Model: exec('MaterialRequest'), fields: ['ref', 'material', 'projectName'], view: (r) => ({ id: r.ref, title: r.material, sub: `${r.projectName || ''} · ${r.status}` }) },
  { module: 'procurement', kind: 'Purchase order', link: '/procurement/purchase-orders', Model: proc('PurchaseOrder'), fields: ['po', 'material', 'vendorName', 'project'], view: (r) => ({ id: r.po, title: r.po, sub: `${r.vendorName || ''} · ${r.project || ''}` }) },
  { module: 'procurement', kind: 'Vendor', link: '/procurement/vendors', Model: proc('Supplier'), fields: ['vid', 'name', 'material', 'mobile'], scope: () => ({ type: { $ne: 'Fabricator' } }), view: (r) => ({ id: r.vid, title: r.name, sub: r.material }) },
  { module: 'procurement', kind: 'Fabricator', link: '/procurement/fabricators', Model: proc('Supplier'), fields: ['vid', 'name', 'material', 'mobile'], scope: () => ({ type: 'Fabricator' }), view: (r) => ({ id: r.vid, title: r.name, sub: r.material }) },
  { module: 'procurement', kind: 'Project', link: '/procurement/projects', Model: proc('Project'), fields: ['id', 'name', 'code', 'client'], view: (r) => ({ id: r.id, title: r.name, sub: r.client }) },
  { module: 'procurement', kind: 'Challan', link: '/procurement/delivery-challan', Model: proc('DeliveryChallan'), fields: ['id', 'project', 'po'], view: (r) => ({ id: r.id, title: r.project || r.po || r.id, sub: r.status }) },
  { module: 'hrms', kind: 'Employee', link: '/hrms/employees', Model: require('../models/hrms/Employee'), fields: ['employeeId', 'firstName', 'lastName', 'email', 'phone', 'departmentName'], view: (r) => ({ id: r.employeeId, title: `${r.firstName} ${r.lastName || ''}`.trim(), sub: r.designationTitle || r.departmentName }) },
  { module: 'hrms', kind: 'Asset', link: '/hrms/assets', Model: require('../models/hrms/Asset'), fields: ['assetId', 'name', 'serial', 'emp'], view: (r) => ({ id: r.assetId, title: r.name, sub: r.emp || r.status }) },
  { module: 'erm', kind: 'My leave', link: '/erm/leave-management', Model: require('../models/erm/Leave'), fields: ['leaveType', 'permissionType', 'reason'], scope: (u) => ({ employeeId: String(u.employeeId || '-').toUpperCase() }), view: (r) => ({ id: r._id, title: r.leaveType || 'Permission', sub: `${r.startDate || r.date} · ${r.status}` }) },
  { module: 'erm', kind: 'My claim', link: '/erm/allowance', Model: require('../models/erm/Allowance'), fields: ['fromLocation', 'toLocation', 'type'], scope: (u) => ({ employeeId: String(u.employeeId || '-').toUpperCase() }), view: (r) => ({ id: r._id, title: `${r.fromLocation} to ${r.toLocation}`, sub: `${r.date} · ${r.status}` }) },
];

module.exports = { SOURCES, holds };
