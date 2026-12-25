const mongoose = require('mongoose');
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },       // PRJ-1001
  projectName: String, clientName: String, location: String,
  engineerName: { type: String, default: 'Unassigned' },    // assigned engineer
  priority: { type: String, default: 'Medium' },            // Urgent/High/Medium/Low
  status: { type: String, default: 'Work In Progress' },    // Not Started/Work In Progress/Delayed/Completed
  lastUpdate: String, dueDate: String, handoverRef: String, leadId: String,
}, { timestamps: true, strict: false });
module.exports = mongoose.model('ExecProject', S, 'exec_projects');
