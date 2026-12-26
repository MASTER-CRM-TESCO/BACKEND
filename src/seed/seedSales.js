// Seeds representative Sales data into the Master CRM DB (idempotent by `id`).
const Lead = require('../models/sales/Lead');
const Quotation = require('../models/sales/Quotation');
const Order = require('../models/sales/Order');
const Payment = require('../models/sales/Payment');
const Pipeline = require('../models/sales/Pipeline');
const Appointment = require('../models/sales/Appointment');
const Notification = require('../models/master/Notification');

const LEADS = [
  { id: 'LD-1775', date: '2026-12-19', name: 'SMI Industries', workType: 'TENSILE', services: 'Tensile Roofing', location: 'Hosur', city: 'Hosur', projectValue: '467223', phone: '9842000000', email: 'sml@mail.com', expectedStart: '2027-01-05', area: '2,400', designReq: 'Yes', status: 'NEW LEAD', manager: 'Thariq', followUp: '2026-12-22', notes: 'Site survey pending' },
  { id: 'LD-1771', date: '2026-12-18', name: 'Hosur Marriage Hall', workType: 'PEB', services: 'PEB Structure', location: 'Hosur', city: 'Hosur', phone: '9003000000', area: '6,500', designReq: 'No', status: 'QUOTATION SEND', manager: 'Madhan', followUp: '2026-12-21', notes: 'Quote v2 sent' },
  { id: 'LD-1763', date: '2026-12-17', name: 'Jagdesh', workType: '3D Design', services: '3D Design', location: 'Chennai', city: 'Chennai', phone: '8870000000', designReq: 'Yes', status: 'HOT', manager: 'Agsal', followUp: '2026-12-20', notes: 'Call back today' },
  { id: 'LD-1760', date: '2026-12-16', name: 'Nikhil Kumar', workType: 'PEB', services: 'PEB + 2D', location: 'Bengaluru', city: 'Bengaluru', phone: '7708000000', expectedStart: '2027-01-12', area: '8,000', designReq: 'No', status: 'WARM', manager: 'Unassigned', followUp: '2026-12-19' },
  { id: 'LD-1754', date: '2026-12-15', name: 'Rasha Karambaya', workType: 'Other roofing', services: 'Other Roofing', location: 'Salem', city: 'Salem', projectValue: '130000', phone: '9500000000', area: '1,800', designReq: 'No', status: 'ORDER CONFIRMED', manager: 'Thariq', notes: 'Advance received' },
];
const QUOTES = [
  { id: 'QT-5001', leadId: 'LD-1771', client: 'Hosur Marriage Hall', description: 'PEB Building — Hosur Marriage Hall', amount: '1820000', approvalStatus: 'Pending', quotationStatus: 'Prepared', manager: 'Madhan' },
  { id: 'QT-5002', leadId: 'LD-1770', client: 'Siraj', description: 'PEB Building — Architect Siraj', amount: '950000', approvalStatus: 'Pending', quotationStatus: 'In Preparation', manager: 'Saravanan' },
  { id: 'QT-5003', leadId: 'LD-1763', client: 'Jagdesh', description: 'Tensile Roofing — Jagdesh', amount: '430000', approvalStatus: 'Pending', quotationStatus: 'In Preparation', manager: 'Agsal' },
  { id: 'QT-5004', leadId: 'LD-1611', client: 'Rasha Karambaya', description: 'PEB Building — Rasha', amount: '640000', approvalStatus: 'Approved', quotationStatus: 'Prepared', manager: 'Thariq' },
];
const ORDERS = [{ id: 'HO-2026-010', leadId: 'LD-1775', client: 'SMI Industries', type: 'Tensile roofing', location: 'Hosur', salesperson: 'Saravanan', value: 467223, status: 'Order Confirmed' }];
const PAYMENTS = [{ id: 'INV-1024', leadId: 'LD-1754', customer: 'Rasha Karambaya', orderValue: 130000, amountCollected: 128000, pendingPayments: 2000, dueDate: '2026-12-28', manager: 'Thariq', method: 'Bank Transfer' }];
const PIPELINE = [
  { id: 'OP-1007', leadId: 'LD-1775', customer: 'Comfort Modulars', service: 'PEB', stage: 'Warm', assignedTo: 'Thariq', expectedClose: '2026-12-28', value: 14000000, lastActivity: 'Quote sent', followUp: '2026-12-22', manager: 'Thariq' },
  { id: 'OP-1008', leadId: 'LD-1770', customer: 'Sunrise Builders', service: 'TENSILE', stage: 'Hot', assignedTo: 'Madhan', expectedClose: '2027-01-05', value: 32000000, lastActivity: 'Site visit', followUp: '2026-12-24', manager: 'Madhan' },
];
const APPTS = [
  { leadId: 'LD-1771', title: 'Hosur Marriage Hall — Site Visit', date: '2026-12-23', timeStart: '11:30', timeEnd: '12:30', manager: 'Thariq', phone: '9003000000', location: 'Hosur site', status: 'Assigned' },
  { leadId: 'LD-1754', title: 'Rasha Karambaya — Measurement', date: '2026-12-21', timeStart: '10:00', timeEnd: '11:00', manager: 'Madhan', phone: '9500000000', location: 'Salem', status: 'Completed' },
];
const NOTIFS = [
  { module: 'sales', type: 'lead', title: 'New lead assigned', message: 'LD-1775 · SMI Industries assigned to Thariq', userName: 'Thariq', roles: ['Sales Coordinator', 'Sales Head'] },
  { module: 'sales', type: 'quotation', title: 'Quotation approved', message: 'Rasha Karambaya quotation approved by Sales Head', userName: 'Thariq', roles: ['Sales Coordinator', 'Sales Head'] },
];

async function upsertBy(Model, docs, key = 'id') {
  let n = 0;
  for (const d of docs) {
    if (await Model.findOne({ [key]: d[key] })) continue;
    await Model.create(d); n++;
  }
  return n;
}

async function seedSales() {
  const counts = {
    leads: await upsertBy(Lead, LEADS),
    quotations: await upsertBy(Quotation, QUOTES),
    orders: await upsertBy(Order, ORDERS),
    payments: await upsertBy(Payment, PAYMENTS),
    pipeline: await upsertBy(Pipeline, PIPELINE),
    appointments: (await Appointment.countDocuments()) ? 0 : (await Appointment.insertMany(APPTS)).length,
    notifications: (await Notification.countDocuments({ module: 'sales' })) ? 0 : (await Notification.insertMany(NOTIFS)).length,
  };
  return counts;
}

module.exports = { seedSales };
