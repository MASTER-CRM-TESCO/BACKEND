const mongoose = require('mongoose');
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },      // OP-1007
  leadId: String, customer: String, company: String, service: String,
  stage: { type: String, default: 'Qualified' },           // Qualified/Proposal/Negotiation/Won/Lost
  assignedTo: String, expectedClose: String, value: { type: Number, default: 0 },
  lastActivity: String, followUp: String, manager: String,
}, { timestamps: true });
module.exports = mongoose.model('SalesPipeline', S, 'sales_pipeline');
