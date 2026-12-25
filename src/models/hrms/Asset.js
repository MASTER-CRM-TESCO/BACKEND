const mongoose = require('mongoose');
const S = new mongoose.Schema({
  name: { type: String, required: true, trim: true }, assetId: { type: String, default: '' },
  type: { type: String, default: '' }, serial: { type: String, default: '' },
  emp: { type: String, default: '' }, status: { type: String, default: 'Available' },
}, { timestamps: true, strict: false, collection: 'hrms_assets' });
module.exports = mongoose.model('HrAsset', S);
