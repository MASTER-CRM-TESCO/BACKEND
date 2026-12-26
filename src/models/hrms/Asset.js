const mongoose = require('mongoose');
const S = new mongoose.Schema({
  assetId: { type: String, unique: true, sparse: true },            // AST-001
  name: { type: String, required: true, trim: true }, type: { type: String, default: 'Laptop' },
  serial: { type: String, default: '', trim: true },
  employeeId: { type: String, default: '', uppercase: true, trim: true }, emp: { type: String, default: '' },
  status: { type: String, enum: ['Assigned', 'Available', 'Under Repair', 'Retired', 'Lost'], default: 'Available' },
  condition: { type: String, enum: ['New', 'Good', 'Fair', 'Poor'], default: 'Good' },
  issuedDate: { type: String, default: '' }, returnedDate: { type: String, default: '' }, notes: { type: String, default: '' },
}, { timestamps: true, collection: 'hrms_assets' });
module.exports = mongoose.model('HrAsset', S);
