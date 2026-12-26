const mongoose = require('mongoose');
// Company announcements (scope 'company', from HR) and team announcements (scope 'team', from
// a manager). `audienceIds` is the team at the time of posting.
const S = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 200 }, description: { type: String, required: true, maxlength: 5000 },
  scope: { type: String, enum: ['company', 'team'], default: 'company' }, audienceIds: { type: [String], default: undefined },
  category: { type: String, default: 'General' }, priority: { type: String, default: 'Low' },
  isPinned: { type: Boolean, default: false }, attachments: { type: [mongoose.Schema.Types.Mixed], default: [] },
  postedBy: { type: String, default: 'HR' }, postedById: { type: String, default: '' },
  publishDate: { type: Date, default: Date.now }, readBy: { type: [String], default: [] },
}, { timestamps: true, collection: 'hrms_announcements' });
module.exports = mongoose.model('HrAnnouncement', S);
