const mongoose = require('mongoose');
const Item = new mongoose.Schema({ material: String, qty: Number, unit: String, make: String, weight: Number, remarks: String }, { _id: false });
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },    // DC-001
  date: String, vid: String, project: String, po: String, items: [Item],
  status: { type: String, default: 'Received' }, value: Number,
  vehicleNo: String, driverName: String, consigneeName: String, consigneeAddress: String,
  purpose: String, notes: String,
}, { timestamps: true, strict: false, collection: 'procurement_challans' });
module.exports = mongoose.model('ProcChallan', S);
