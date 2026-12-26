const mongoose = require('mongoose');
// Where a checked-in person was, about every two minutes while the app is open.
const S = new mongoose.Schema({
  employeeId: { type: String, required: true, uppercase: true, trim: true }, date: { type: String, required: true },
  at: { type: Date, default: Date.now }, lat: { type: Number, required: true }, lng: { type: Number, required: true }, accuracy: Number,
}, { collection: 'erm_location_pings' });
S.index({ employeeId: 1, date: 1, at: 1 });
module.exports = mongoose.model('ErmLocationPing', S);
