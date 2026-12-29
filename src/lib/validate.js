// Field rules shared by the module routes. A rule set maps a field name to a list of rules:
//   { name: ['required'], phone: ['phone'], value: ['amount'], dueDate: ['date'] }
const blank = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim());

const CHECKS = {
  email: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v).trim()) || 'must be a valid email address',
  phone: (v) => { const d = String(v).replace(/\D/g, ''); return (/^[\d\s()+\-/.,]+$/.test(String(v)) && d.length >= 10) || 'must be a phone number with at least 10 digits'; },
  // An Indian mobile number, with or without +91 or 0 in front.
  mobile: (v) => /^(91|0)?[6-9]\d{9}$/.test(String(v).replace(/\D/g, '')) || 'must be a 10-digit mobile number',
  link: (v) => /^https?:\/\/\S+$/i.test(String(v).trim()) || 'must be a web link that starts with https://',
  amount: (v) => (Number.isFinite(Number(v)) && Number(v) >= 0) || 'must be a number, zero or more',
  positive: (v) => (Number.isFinite(Number(v)) && Number(v) > 0) || 'must be more than zero',
  date: (v) => (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/.test(String(v)) && !Number.isNaN(new Date(v).getTime())) || 'must be a valid date',
};

const words = (k) => k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

// Returns an error message, or null when `body` satisfies `rules`. On a partial update
// (`partial`), only the fields that were sent are checked.
function check(body, rules, { partial = false, labels = {} } = {}) {
  for (const [field, list] of Object.entries(rules || {})) {
    const v = body[field];
    if (partial && !(field in body)) continue;
    const label = labels[field] || words(field);
    if (blank(v)) {
      if (list.includes('required')) return `${label} is required.`;
      continue;
    }
    for (const rule of list) {
      if (rule === 'required') continue;
      const allowed = Array.isArray(rule) ? (rule.includes(v) || `must be one of: ${rule.join(', ')}`) : CHECKS[rule](v);
      if (allowed !== true) return `${label} ${allowed}.`;
    }
  }
  return null;
}

module.exports = { check, blank, words };
