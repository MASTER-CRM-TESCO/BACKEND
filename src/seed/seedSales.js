// Seeds representative Sales data into the Master CRM DB (idempotent by `id`).
const Lead = require('../models/sales/Lead');
const Quotation = require('../models/sales/Quotation');
const Order = require('../models/sales/Order');
const Payment = require('../models/sales/Payment');
const Pipeline = require('../models/sales/Pipeline');
const Appointment = require('../models/sales/Appointment');
const Notification = require('../models/sales/Notification');

const LEADS = [
  { id: 'LD-1775', date: '19-12-26', name: 'SMI Industries', workType: 'TENSILE', services: 'Tensile Roofing', location: 'Hosur', city: 'Hosur', projectValue: '₹4,67,223', phone: '9842xxxxxx', email: 'sml@mail.com', expectedStart: '05-Jan', area: '2,400', designReq: 'Yes', status: 'NEW LEAD', manager: 'Thariq', followUp: '22-Dec', notes: 'Site survey pending' },
  { id: 'LD-1771', date: '18-12-26', name: 'Hosur Marriage Hall', workType: 'PEB', services: 'PEB Structure', location: 'Hosur', city: 'Hosur', phone: '9003xxxxxx', area: '6,500', designReq: 'No', status: 'QUOTATION SEND', manager: 'Madhan', followUp: '21-Dec', notes: 'Quote v2 sent' },
  { id: 'LD-1763', date: '17-12-26', name: 'Jagdesh', workType: '3D Design', services: '3D Design', location: 'Chennai', city: 'Chennai', phone: '8870xxxxxx', designReq: 'Yes', status: 'HOT', manager: 'Agsal', followUp: '20-Dec', notes: 'Call back today' },
  { id: 'LD-1760', date: '16-12-26', name: 'Nikhil Kumar', workType: 'PEB', services: 'PEB + 2D', location: 'Bengaluru', city: 'Bengaluru', phone: '7708xxxxxx', expectedStart: '12-Jan', area: '8,000', designReq: 'No', status: 'WARM', manager: 'Unassigned', followUp: '19-Dec' },
  { id: 'LD-1754', date: '15-12-26', name: 'Rasha Karambaya', workType: 'Other roofing', services: 'Other Roofing', location: 'Salem', city: 'Salem', projectValue: '₹1,30,000', phone: '9500xxxxxx', area: '1,800', designReq: 'No', status: 'ORDER CONFIRMED', manager: 'Thariq', notes: 'Advance received' },
];
const QUOTES = [
  { id: 'QT-5001', leadId: 'LD-1771', client: 'Hosur Marriage Hall', description: 'PEB Building — Hosur Marriage Hall', amount: '1820000', approvalStatus: 'Pending', quotationStatus: 'Prepared', manager: 'Madhan' },
  { id: 'QT-5002', leadId: 'LD-1770', client: 'Siraj', description: 'PEB Building — Architect Siraj', amount: '950000', approvalStatus: 'Pending', quotationStatus: 'In Preparation', manager: 'Saravanan' },
  { id: 'QT-5003', leadId: 'LD-1763', client: 'Jagdesh', description: 'Tensile Roofing — Jagdesh', amount: '430000', approvalStatus: 'Pending', quotationStatus: 'In Preparation', manager: 'Agsal' },
  { id: 'QT-5004', leadId: 'LD-1611', client: 'Rasha Karambaya', description: 'PEB Building — Rasha', amount: '640000', approvalStatus: 'Approved', quotationStatus: 'Prepared', manager: 'Thariq' },
];
const ORDERS = [{ id: 'HO-2026-010', leadId: 'LD-1775', client: 'SMI Industries', type: 'Tensile roofing', location: 'Hosur', salesperson: 'Saravanan', value: 467223, status: 'Order Confirmed' }];
const PAYMENTS = [{ id: 'INV-1024', leadId: 'LD-1754', customer: 'Rasha Karambaya', orderValue: 130000, amountCollected: 128000, dueDate: '2026-12-28', manager: 'Thariq', method: 'Bank Transfer' }];
const PIPELINE = [
  { id: 'OP-1007', leadId: 'LD-1775', customer: 'Comfort Modulars', service: 'PEB', stage: 'Proposal', assignedTo: 'Thariq', expectedClose: '28-Dec', value: 14000000, lastActivity: 'Quote sent', followUp: '22-Dec', manager: 'Thariq' },
  { id: 'OP-1008', leadId: 'LD-1770', customer: 'Sunrise Builders', service: 'TENSILE', stage: 'Qualified', assignedTo: 'Madhan', expectedClose: '05-Jan', value: 32000000, lastActivity: 'Site visit', followUp: '24-Dec', manager: 'Madhan' },
];
const APPTS = [
  { leadId: 'LD-1771', title: 'Hosur Marriage Hall — Site Visit', date: '2026-12-23', timeStart: '11:30 AM', timeEnd: '12:30 PM', manager: 'Thariq', phone: '9003xxxxxx', location: 'Hosur site', status: 'Upcoming' },
  { leadId: 'LD-1754', title: 'Rasha Karambaya — Measurement', date: '2026-12-21', timeStart: '10:00 AM', timeEnd: '11:00 AM', manager: 'Madhan', phone: '9500xxxxxx', location: 'Salem', status: 'Completed' },
];
const NOTIFS = [
  { entityType: 'lead', title: 'New lead assigned', message: 'LD-1775 · SMI Industries assigned to Thariq', manager: 'Thariq', eventAt: new Date().toISOString() },
  { entityType: 'quotation', title: 'Quotation approved', message: 'Rasha Karambaya quotation approved by Sales Head', manager: 'Thariq', eventAt: new Date().toISOString() },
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
    notifications: (await Notification.countDocuments()) ? 0 : (await Notification.insertMany(NOTIFS)).length,
  };
  return counts;
}

module.exports = { seedSales };
