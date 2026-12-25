const mongoose = require('mongoose');
const HistorySchema = new mongoose.Schema({ timestamp: String, message: String, remark: String }, { _id: false });
const LeadSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },     // LD-1029
  date: String, name: String, projectType: String, workType: String,
  phone: String, email: String, source: String, services: String,
  budget: String, projectValue: String, city: String, area: String,
  location: String, expectedStart: String, designReq: String,
  status: { type: String, default: 'NEW LEAD' },           // temperature/status
  manager: { type: String, default: 'Unassigned' },        // assigned to
  followUp: String, priority: String, notes: String,
  history: [HistorySchema],
}, { timestamps: true, strict: false });
LeadSchema.index({ createdAt: -1 }); LeadSchema.index({ status: 1 }); LeadSchema.index({ manager: 1 });
module.exports = mongoose.model('SalesLead', LeadSchema, 'sales_leads');
