const mongoose = require('mongoose');

// Which notifications of an original portal a person has opened in Master CRM, for portals that
// cannot mark a single one as read. Only the ids are kept, never the notifications.
const S = new mongoose.Schema({ _id: String, ids: [String] }, { timestamps: true });

module.exports = mongoose.model('PortalRead', S, 'master_portal_reads');
