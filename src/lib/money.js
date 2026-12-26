// Amounts may be stored as "₹4,67,223" in older records.
const num = (v) => (typeof v === 'number' ? v : Number(String(v || 0).replace(/[^0-9.-]/g, '')) || 0);
const inr = (v) => `₹${num(v).toLocaleString('en-IN')}`;
module.exports = { num, inr };
