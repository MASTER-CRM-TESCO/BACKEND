const mongoose = require('mongoose');
const { linkable } = require('../../portals/core');
const Mixed = mongoose.Schema.Types.Mixed;
// A site. Created when the Execution Head accepts a Sales handover.
const S = new mongoose.Schema({
  id: { type: String, required: true, unique: true },       // PRJ-1001
  projectName: { type: String, required: true }, clientName: String, location: String,
  engineerName: { type: String, default: 'Unassigned' },    // assigned team member
  priority: { type: String, default: 'Medium' },            // Urgent/High/Medium/Low
  status: { type: String, default: 'Not Started' },         // see lib/execution.js
  scope: String, instructions: String,
  startDate: String, dueDate: String, assignedAt: Date,
  projectValue: { type: Number, default: 0 }, size: String,
  handoverRef: String, leadId: String, handoverAttachments: { type: [Mixed], default: [] },
  comments: { type: [Mixed], default: [] },                 // { by, role, text, at }
  dailyTasks: { type: [Mixed], default: [] },               // { id, title, details, dueDate, status, assignee, history }
  assignmentHistory: { type: [Mixed], default: [] },        // { name, by, at }
  workSchedule: Mixed, createdBy: String,
}, { timestamps: true });
module.exports = linkable('ExecProject', mongoose.model('ExecProject', S, 'exec_projects'));
