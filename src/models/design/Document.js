const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');

const S = new mongoose.Schema({
  name: { type: String, required: true },                    // file name
  projectName: String, uploadedBy: String, createdBy: String,
  version: { type: String, default: 'V1' }, uploadDate: String,
  category: { type: String, default: '2D Requirements' },    // 2D Requirements / 3D Briefs / BOQ Files / Site References
  file: { id: String, name: String, size: Number, type: { type: String } },
}, { timestamps: true });

module.exports = linkable('DesignDocument', mongoose.model('DesignDocument', S, 'master_design_documents'));
