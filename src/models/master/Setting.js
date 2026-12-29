const mongoose = require('mongoose');

// Settings of Master CRM as a whole, one record per subject.
// `access`: { registeredOnly } — see lib/employees.js.
const S = new mongoose.Schema({ _id: String, value: { type: mongoose.Schema.Types.Mixed, default: {} } }, { timestamps: true });

module.exports = mongoose.model('MasterSetting', S, 'master_settings');
