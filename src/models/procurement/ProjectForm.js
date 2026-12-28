const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const Mixed = mongoose.Schema.Types.Mixed;
// Proposal, handover form or design record kept with a procurement project.
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },    // FRM-PR-001 / FRM-HO-001 / FRM-DS-001
  kind: { type: String, required: true },                // proposal / handover / design
  projectId: { type: String, required: true }, ref: String, title: String, date: String,
  data: Mixed, files: { type: [Mixed], default: [] },    // { id, name, size, type, category }
  createdBy: String,
}, { timestamps: true, minimize: false, collection: 'procurement_forms' });
module.exports = linkable('ProcProjectForm', mongoose.model('ProcProjectForm', S));
