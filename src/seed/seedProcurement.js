const Supplier = require('../models/procurement/Supplier');
const PurchaseOrder = require('../models/procurement/PurchaseOrder');
const Project = require('../models/procurement/Project');
const ProjectPayment = require('../models/procurement/ProjectPayment');
const Payment = require('../models/procurement/Payment');
const Challan = require('../models/procurement/DeliveryChallan');
const MaterialRequest = require('../models/procurement/MaterialRequest');

const VENDORS = [
  { vid: 'VEN-001', name: 'Jindal Steel & Power', material: 'MS Plates, Beams', mobile: '9840011223', gst: '33AAAAA0000A1Z5', creditLimit: 2500000, terms: '30 Days', status: 'Active', type: 'Supplier' },
  { vid: 'VEN-002', name: 'Tata BlueScope Steel', material: 'Colour-coated Sheets', mobile: '9840022334', gst: '33BBBBB1111B2Z6', creditLimit: 1800000, terms: '45 Days', status: 'Active', type: 'Supplier' },
  { vid: 'VEN-003', name: 'Hindustan Fasteners', material: 'Bolts, Anchor Fasteners', mobile: '9840033445', creditLimit: 400000, terms: 'Advance', status: 'Active', type: 'Supplier' },
  { vid: 'FAB-001', name: 'Sri Venkateswara Fabricators', material: 'PEB Fabrication', mobile: '9840044556', creditLimit: 1200000, terms: '50% Advance', status: 'Active', type: 'Fabricator' },
  { vid: 'FAB-002', name: 'Annai Engineering Works', material: 'Structural Fabrication', mobile: '9840055667', creditLimit: 900000, terms: '30 Days', status: 'Active', type: 'Fabricator' },
];
const PROJECTS = [
  { id: 'PRJ-001', name: 'Comfort Modulars PEB Factory', client: 'M/s Comfort Modulars', budget: 8500000, status: 'Active', salespersonName: 'Praga', quotedPrice: 9200000, projectLocation: 'Hosur' },
  { id: 'PRJ-002', name: 'Krishnan Moorthy Warehouse', client: 'Mr. Krishnan Moorthy', budget: 6200000, status: 'Active', salespersonName: 'Sathish', quotedPrice: 6800000, projectLocation: 'Coimbatore' },
];
const ORDERS = [
  { id: 'POL-001', po: 'PO-001', poDate: '2026-12-02', vid: 'VEN-001', project: 'Comfort Modulars PEB Factory', material: 'MS Beam ISMB 300', spec: 'IS 2062 E250', qty: 12, unit: 'Nos', rate: 48500, received: 12, paid: 400000 },
  { id: 'POL-002', po: 'PO-001', poDate: '2026-12-02', vid: 'VEN-001', project: 'Comfort Modulars PEB Factory', material: 'MS Plate 10mm', spec: 'IS 2062', qty: 40, unit: 'Sheets', rate: 6200, received: 25, paid: 0 },
  { id: 'POL-003', po: 'PO-002', poDate: '2026-12-05', vid: 'VEN-002', project: 'Krishnan Moorthy Warehouse', material: 'Colour-coated Roofing Sheet', spec: '0.5mm AZ150', qty: 850, unit: 'Sqm', rate: 540, received: 0, paid: 0 },
];
const CLIENT_PAYMENTS = [
  { id: 'PPM-001', project: 'Comfort Modulars PEB Factory', customerName: 'M/s Comfort Modulars', clientName: 'M/s Comfort Modulars', condition: 'Ongoing', totalOrderValue: 9200000, collectionSoFar: 4600000, dueDate: '2027-01-10', paymentTerms: '50% Adv, 40% on dispatch, 10% on erection', update: '2nd milestone received' },
  { id: 'PPM-002', project: 'Krishnan Moorthy Warehouse', customerName: 'Mr. Krishnan Moorthy', clientName: 'Mr. Krishnan Moorthy', condition: 'Payment Pending', totalOrderValue: 6800000, collectionSoFar: 2040000, dueDate: '2026-12-28', paymentTerms: '30% Adv, 60% dispatch, 10% erection', update: 'Advance received, dispatch pending' },
];
const VENDOR_PAYMENTS = [
  { id: 'PMT-001', po: 'PO-001', project: 'Comfort Modulars PEB Factory', vid: 'VEN-001', amount: 400000, date: '2026-12-04', method: 'Bank Transfer', refNo: 'NEFT889231', remarks: 'Advance against beams' },
];
const CHALLANS = [
  { id: 'DC-001', date: '2026-12-09', vid: 'VEN-001', project: 'Comfort Modulars PEB Factory', po: 'PO-001', status: 'Received', value: 582000, vehicleNo: 'TN38 BQ 4421', consigneeName: 'Comfort Modulars Site', purpose: 'Supply to Site', items: [{ material: 'MS Beam ISMB 300', qty: 12, unit: 'Nos', make: 'Jindal', weight: 5400 }] },
];
const MATERIAL_REQUESTS = [
  { ref: 'MR-2026-001', projectName: 'Krishnan Moorthy Warehouse', handoverRef: 'HO-2026-014', material: 'Anchor Bolts M24', spec: 'Grade 8.8', qty: 240, unit: 'Nos', neededBy: '2026-12-26', status: 'Pending Approval', requestedBy: 'SATHISH' },
  { ref: 'MR-2026-002', projectName: 'Comfort Modulars PEB Factory', handoverRef: 'HO-2026-011', material: 'Z-Purlin 200', spec: '2.0mm', qty: 180, unit: 'Nos', neededBy: '2026-12-30', status: 'Approved', requestedBy: 'SURESH' },
];

async function up(Model, docs, key) { let n = 0; for (const d of docs) { if (await Model.findOne({ [key]: d[key] })) continue; await Model.create(d); n++; } return n; }
async function seedProcurement() {
  return {
    vendors: await up(Supplier, VENDORS, 'vid'),
    projects: await up(Project, PROJECTS, 'id'),
    orders: await up(PurchaseOrder, ORDERS, 'id'),
    clientPayments: await up(ProjectPayment, CLIENT_PAYMENTS, 'id'),
    vendorPayments: await up(Payment, VENDOR_PAYMENTS, 'id'),
    challans: await up(Challan, CHALLANS, 'id'),
    materialRequests: await up(MaterialRequest, MATERIAL_REQUESTS, 'ref'),
  };
}
module.exports = { seedProcurement };
