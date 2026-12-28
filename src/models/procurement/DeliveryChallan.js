const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const Item = new mongoose.Schema({ material: String, qty: Number, unit: String, make: String, weight: Number, remarks: String }, { _id: false });
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },    // DC-001
  date: String, vid: String, project: String, po: String, items: [Item],
  status: { type: String, default: 'Received' }, value: Number, supplierRef: String,
  vehicleNo: String, driverName: String, driverMobile: String,
  consigneeName: String, consigneeAddress: String, consigneeMobile: String,
  purpose: String, notes: String, document: mongoose.Schema.Types.Mixed, createdBy: String,
}, { timestamps: true, strict: false, collection: 'procurement_challans' });
module.exports = linkable('ProcChallan', mongoose.model('ProcChallan', S));
