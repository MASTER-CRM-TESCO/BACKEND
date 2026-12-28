const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const Mixed = mongoose.Schema.Types.Mixed;
// Order Confirmation / Project handover
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },      // HO-2026-010 / PF-1001
  leadId: String, client: String, type: String, location: String,
  salesperson: String, manager: String, value: { type: Number, default: 0 },
  status: { type: String, default: 'Order Confirmed' },
  contact: String, billingName: String, mobile: String, altMobile: String,
  siteAddress: String, billingAddress: String, gst: String, emailWhatsapp: String,
  dateOfOrder: String, proposalRef: String, size: String,
  design3d: Boolean, design2d: Boolean, transportClientScope: String, scaffoldingClientScope: String,
  startDate: String, completionDate: String, leadTime: String,
  paymentTerms: { type: [Mixed], default: [] },            // { term, percentage, value, collected }
  siteEngineerVisit: Boolean, declaration: Boolean, signature: String, attachments: { type: [Mixed], default: [] },
  createdBy: String,
}, { timestamps: true, strict: false });
module.exports = linkable('SalesOrder', mongoose.model('SalesOrder', S, 'sales_orders'));
