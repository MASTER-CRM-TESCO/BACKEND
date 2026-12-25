const mongoose = require('mongoose');
// Atomic sequence counter for generating ids like LD-1029, QT-5001.
const S = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } });
const Counter = mongoose.model('SalesCounter', S, 'sales_counters');
async function nextId(key, prefix, start) {
  const c = await Counter.findByIdAndUpdate(key, { $inc: { seq: 1 } }, { new: true, upsert: true, setDefaultsOnInsert: true });
  const n = (start || 1000) + c.seq;
  return `${prefix}-${n}`;
}
module.exports = { Counter, nextId };
