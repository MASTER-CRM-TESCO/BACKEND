const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');

const File = { id: String, name: String, size: Number, type: { type: String } };
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },        // REQ-2026-024
  projectName: String, clientName: String, leadId: String,
  projectType: String,                                       // PEB / Tensile / Other ...
  designType: String,                                        // Structural / 3D / 2D + 3D
  service: String, requestedBy: String, location: String, budget: String, timeline: String,
  description: String, instructions: String, notes: String, // notes: what other modules wrote
  requestFrom: { type: String, default: 'Sales Team' },      // Sales Team / Project Team / Internal
  source: { type: String, default: 'design' },               // module that raised it: design / execution / procurement
  sourceUser: String, projectId: String, handoverRef: String, // who and what it came from
  assignedDesigner: { type: String, default: 'Unassigned' },
  assignedDate: String, dueDate: String, estHours: String,
  priority: { type: String, default: 'Medium' },
  status: { type: String, default: 'New' },                  // see lib/designRequests.js
  attachments: [File], approvedFiles: [File],
  approvedBy: String, approvedDate: String, submittedBy: String, submittedAt: Date,
  submissionCount: { type: Number, default: 0 },
  feedback: [{ _id: false, by: String, role: String, action: String, text: String, at: Date }],
  comments: [{ _id: false, by: String, role: String, text: String, at: Date }],
  history: [{ _id: false, title: String, desc: String, by: String, at: Date }],
  // Changes asked for outside a review, numbered Rev 1, Rev 2 …
  revisions: [{ _id: false, rev: String, status: String, comments: String, by: String, designer: String, oldVersion: String, newVersion: String, date: String, dueDate: String }],
  createdBy: String,
}, { timestamps: true });

module.exports = linkable('DesignRequest', mongoose.models.DesignRequest || mongoose.model('DesignRequest', S, 'master_design_requests'));
