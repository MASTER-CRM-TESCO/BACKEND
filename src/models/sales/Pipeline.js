const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },      // OP-<lead number>
  leadId: String, customer: String, company: String, service: String,
  stage: { type: String, default: 'New' },                 // see lib/salesRules.js
  assignedTo: String, expectedClose: String, value: { type: Number, default: 0 },
  lastActivity: String, followUp: String, manager: String, createdBy: String,
}, { timestamps: true });
module.exports = linkable('SalesPipeline', mongoose.model('SalesPipeline', S, 'sales_pipeline'));
