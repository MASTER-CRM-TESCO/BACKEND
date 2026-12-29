const mongoose = require('mongoose');

// Sessions that were logged out before they ran out, so that their token is not accepted again.
// MongoDB removes each entry once the token would have run out anyway.
const S = new mongoose.Schema({ _id: String, until: { type: Date, expires: 0 } });

module.exports = mongoose.model('EndedSession', S, 'master_ended_sessions');
