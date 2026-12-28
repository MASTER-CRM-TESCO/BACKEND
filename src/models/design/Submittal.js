const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');

// A file handed in by the design team for one request. Every upload is kept, as version history.
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },        // SUB-001
  requestId: { type: String, required: true, index: true },
  projectName: String, category: String, deliverable: String,
  version: { type: String, default: 'V1' }, revisionTag: String, remarks: String,
  file: { id: String, name: String, size: Number, type: { type: String } },
  submittedBy: String,
  status: { type: String, default: 'Pending Head Review' },  // / Approved by Head / Revision Requested / Rejected
}, { timestamps: true });

module.exports = linkable('DesignSubmittal', mongoose.model('DesignSubmittal', S, 'master_design_submittals'));
