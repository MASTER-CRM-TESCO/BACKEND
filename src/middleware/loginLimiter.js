// Slows down password guessing: after 10 failed logins for one account from one address,
// that address waits until 15 minutes after the first failure.
const WINDOW = 15 * 60 * 1000;
const MAX = 10;
const hits = new Map();

const limiter = (...failed) => function loginLimiter(req, res, next) {
  const now = Date.now();
  if (hits.size > 5000) for (const [k, h] of hits) if (h.until < now) hits.delete(k);
  const key = `${req.baseUrl}|${req.ip}|${String((req.body && (req.body.email || req.body.userId)) || '').trim().toLowerCase()}`;
  let h = hits.get(key);
  if (h && h.until < now) { hits.delete(key); h = null; }
  if (h && h.count >= MAX) {
    return res.status(429).json({ success: false, message: `Too many failed attempts. Try again in ${Math.ceil((h.until - now) / 60000)} minutes.` });
  }
  res.on('finish', () => {
    if (failed.includes(res.statusCode)) { const c = hits.get(key) || { count: 0, until: now + WINDOW }; c.count += 1; hits.set(key, c); }
    else if (res.statusCode === 200) hits.delete(key);
  });
  next();
};
module.exports = limiter(401);
// The main login: a portal that does not answer must not make guessing at the others free.
module.exports.mainLimiter = limiter(401, 429, 503);
// The main login passes a password on to the portals. One address may not try it on many accounts:
// an office shares an address, so this is well above what a day of typing errors needs.
const WRONG = 150;
const addresses = new Map();
module.exports.addressLimiter = function addressLimiter(req, res, next) {
  const now = Date.now();
  if (addresses.size > 5000) for (const [k, h] of addresses) if (h.until < now) addresses.delete(k);
  let h = addresses.get(req.ip);
  if (h && h.until < now) { addresses.delete(req.ip); h = null; }
  if (h && h.count >= WRONG) return res.status(429).json({ success: false, message: `Too many failed attempts. Try again in ${Math.ceil((h.until - now) / 60000)} minutes.` });
  res.on('finish', () => { if ([401, 503].includes(res.statusCode)) { const c = addresses.get(req.ip) || { count: 0, until: now + WINDOW }; c.count += 1; addresses.set(req.ip, c); } });
  return next();
};
// For codes sent by email, where a portal answers 400 to a wrong one.
module.exports.guessLimiter = limiter(400, 401);
