// Tesco works in India, while the server may run in UTC. These return local dates and times.
const TZ = 'Asia/Kolkata';
const ymd = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const hm = (d = new Date()) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const stamp = (d = new Date()) => `${ymd(d).split('-').reverse().join('-')}, ${hm(d)}`;
// Whole days from one YYYY-MM-DD to another (end - start).
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
module.exports = { TZ, ymd, hm, stamp, daysBetween };
