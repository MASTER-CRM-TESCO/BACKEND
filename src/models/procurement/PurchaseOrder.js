const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const Mixed = mongoose.Schema.Types.Mixed;
// One record per material line. Lines of an order share the PO number and carry the same
// order details; totals are worked out in lib/procurement.js.
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true }, sort: Number,
  po: { type: String, required: true },                  // PO-001
  poType: String,                                        // '' or 'fabricator' (labour work order)
  poDate: String, vid: String, vendorName: String, project: String, projects: [String],
  material: String, description: String, spec: String, hsn: String, make: String, weight: Number,
  qty: { type: Number, default: 0 }, unit: String, rate: { type: Number, default: 0 }, gstPct: { type: Number, default: 0 },
  received: { type: Number, default: 0 }, expDate: String, dueDate: String,
  paid: { type: Number, default: 0 },                    // from the vendor payments; kept on the first line
  loading: Number, transport: Number, transportGst: { type: Boolean, default: true }, chargesGstPct: Number, taxType: String,
  paymentMethod: String, terms: String, notes: String, deliveryDate: String, deliveryAddress: String,
  fabAddress: String, fabMobile: String, client: String, siteEngineer: String, siteMobile: String, siteAddress: String,
  invoice: Mixed, attachments: { type: [Mixed], default: [] }, mrRef: String, createdBy: String,
}, { timestamps: true, strict: false, collection: 'procurement_orders' });
S.index({ po: 1 });
module.exports = linkable('ProcPurchaseOrder', mongoose.model('ProcPurchaseOrder', S));
