const mongoose = require('mongoose');
const S = new mongoose.Schema({
  name: { type: String, required: true },                    // file name
  projectName: String, uploadedBy: String,
  version: { type: String, default: 'v1' }, uploadDate: String,
  category: { type: String, default: '2D Requirements' },    // 2D Requirements / 3D Briefs / BOQ Files / Site References
  fileData: String,
}, { timestamps: true, strict: false });
module.exports = mongoose.model('DesignDocument', S, 'design_documents');
