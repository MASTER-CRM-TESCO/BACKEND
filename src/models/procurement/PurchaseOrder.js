const mongoose = require('mongoose');
// One line per material; lines share a `po` number. Totals derived on client.
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },    // line id
  po: { type: String, required: true },                  // PO-001
  poDate: String, vid: String, project: String,
  material: String, spec: String,
  qty: { type: Number, default: 0 }, unit: String, rate: { type: Number, default: 0 },
  received: { type: Number, default: 0 }, expDate: String, dueDate: String,
  paid: { type: Number, default: 0 },
}, { timestamps: true, strict: false, collection: 'procurement_orders' });
S.index({ po: 1 });
module.exports = mongoose.model('ProcPurchaseOrder', S);
