const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const Mixed = mongoose.Schema.Types.Mixed;
const HistorySchema = new mongoose.Schema({ timestamp: String, message: String, remark: String, by: String }, { _id: false });
const LeadSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },     // LD-1029
  date: String, name: String, company: String, projectType: String, workType: String,
  phone: String, email: String, source: String, services: String,
  budget: String, projectValue: String, city: String, area: String,
  location: String, expectedStart: String, designReq: String,
  status: { type: String, default: 'NEW LEAD' },           // see lib/salesRules.js
  manager: { type: String, default: 'Unassigned' },        // assigned to
  followUp: String, followUpDone: Boolean, priority: String, notes: String, notesAt: String, notesBy: String,
  designDetails: { type: Mixed, default: undefined },      // Design Requirement Form
  wizard: { type: Mixed, default: undefined },             // every answer of the Add Lead form
  attachments: { type: [Mixed], default: [] },             // { id, name, size } from /api/files
  history: [HistorySchema], createdBy: String,
}, { timestamps: true, strict: false });
LeadSchema.index({ createdAt: -1 }); LeadSchema.index({ status: 1 }); LeadSchema.index({ manager: 1 });
module.exports = linkable('SalesLead', mongoose.model('SalesLead', LeadSchema, 'sales_leads'));
