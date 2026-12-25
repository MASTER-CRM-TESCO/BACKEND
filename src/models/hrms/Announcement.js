const mongoose = require('mongoose');
const S = new mongoose.Schema({
  title: { type: String, required: true, trim: true }, description: { type: String, required: true },
  postedBy: { type: String, default: 'HR' },
  category: { type: String, default: 'General' }, priority: { type: String, default: 'Normal' },
  status: { type: String, enum: ['Draft', 'Published', 'Archived'], default: 'Published' },
  audience: { type: String, default: 'All' }, isPinned: { type: Boolean, default: false },
  publishDate: { type: Date, default: Date.now }, createdByName: { type: String, default: '' },
}, { timestamps: true, strict: false, collection: 'hrms_announcements' });
module.exports = mongoose.model('HrAnnouncement', S);
