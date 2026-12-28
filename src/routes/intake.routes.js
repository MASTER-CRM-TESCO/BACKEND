// New enquiries sent by the website, ad forms or an automation tool, without a person signed in.
// The sender shows the key from LEAD_INTAKE_KEY in the x-api-key header. Field names, the check
// for messages that are not enquiries, and the handling of repeat enquiries follow the original
// Sales Coordinator portal.
const crypto = require('crypto');
const router = require('express').Router();
const Lead = require('../models/sales/Lead');
const { handle, freeId, HttpError } = require('../lib/crud');
const { notify } = require('../lib/notify');
const { ymd, stamp } = require('../lib/dates');
const { linked, within } = require('../portals/core');
const { intake } = require('../portals/sales');

const SOURCES = { email: 'EMAIL', whatsapp: 'WHATSAPP', website: 'WEBSITE ENQUIRY', meta_ads: 'META LEADS', meta: 'META LEADS', google_ads: 'META LEADS', linkedin: 'LINKEDIN LEADS', referral: 'REFERRAL', cold: 'COLD CALLING' };
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

function withKey(req, res, next) {
  const key = (process.env.LEAD_INTAKE_KEY || '').trim();
  if (!key) return next(new HttpError(503, 'Lead intake is not set up. Add LEAD_INTAKE_KEY to the server settings.'));
  const given = req.get('x-api-key');
  if (!given || !crypto.timingSafeEqual(digest(given), digest(key))) return next(new HttpError(401, 'Invalid or missing API key.'));
  return next();
}

const clean = (v, max = 300) => String(v == null ? '' : v).trim().slice(0, max);
const first = (o, ...keys) => { for (const k of keys) { const v = o[k]; if (v != null && typeof v !== 'object' && String(v).trim()) return clean(v); } return ''; };

// Meta sends the answers of a form as [{ name, values: [..] }]; the questions are worded freely.
function formAnswers(b) {
  let f = b.field_data || b.fieldData || b['Field data'] || b['field data'];
  if (typeof f === 'string') { try { f = JSON.parse(f); } catch { f = null; } }
  if (!f || typeof f !== 'object') return {};
  const rows = Array.isArray(f) ? f.filter((x) => x && typeof x === 'object').map((x) => [x.name ?? x.key, x.values ?? x.value]) : Object.entries(f);
  const flat = rows.map(([k, v]) => [clean(k).toLowerCase(), clean(Array.isArray(v) ? v[0] : v)]).filter(([k, v]) => k && v);
  const find = (re) => (flat.find(([k]) => re.test(k)) || [])[1] || '';
  return {
    name: find(/full\s*name|customer\s*name|^name$|full_name/), email: find(/e-?mail/), phone: find(/phone|mobile|contact|whats\s*app/), city: find(/^city$|town|location/),
    area: find(/sq\s*\.?\s*ft|sqft|area|built\s*up/), timeline: find(/start|plan|timeline|when|begin/),
  };
}

function read(b) {
  const a = formAnswers(b);
  const service = first(b, 'service', 'projectType', 'Service', 'Services', 'Service Type', 'services'), s = service.toLowerCase();
  const source = first(b, 'source', 'Lead Source', 'LeadSource', 'leadSource') || 'email';
  const at = new Date(b.receivedAt || b.Date || b.date || Date.now());
  return {
    name: first(b, 'fullName', 'name', 'Customer Name', 'CustomerName', 'Customer name', 'customerName', 'Full Name', 'FullName', 'Name') || a.name || 'Unknown',
    phone: first(b, 'phone', 'Phone Number', 'PhoneNumber', 'phoneNumber', 'mobile', 'Mobile', 'Mobile Number', 'Contact Number', 'contact') || a.phone || '',
    email: first(b, 'email', 'Email', 'Email ID', 'emailId', 'E-mail') || a.email || '',
    projectType: /peb|pre[ -]engineer/.test(s) ? 'PEB' : s.includes('tensile') ? 'Tensile' : s.includes('roof') ? 'Other Roofing' : service,
    services: service,
    source: SOURCES[source.toLowerCase()] || source.toUpperCase(),
    notes: clean(first(b, 'message', 'notes', 'Message', 'Notes') && (b.message || b.notes || b.Message || b.Notes), 5000),
    campaign: first(b, 'campaign', 'Campaign'),
    sourceLeadId: first(b, 'Lead ID', 'LeadID', 'sourceLeadId', 'leadId'),
    city: first(b, 'city', 'City') || a.city || '',
    area: first(b, 'area', 'Total Sqft Area?', 'Total Sqft Area', 'Sqft Area', 'Built Up Area', 'sqft') || a.area || '',
    timeline: first(b, 'timeline', 'Planned To Start The Projects?', 'Planed To Start The Projects?', 'Start The Projects?', 'Expected Timeline', 'startWhen', 'start') || a.timeline || '',
    platform: first(b, 'platform', 'Platform'), adSet: first(b, 'adset', 'Adset', 'Ad Set', 'adSet'), adName: first(b, 'ad', 'Ad', 'adName'),
    at: Number.isNaN(at.getTime()) ? new Date() : at, dated: !!(b.receivedAt || b.Date || b.date) && !Number.isNaN(at.getTime()),
  };
}

// Bank alerts, one-time passwords and other mail that is not from a customer.
function notAName(n) {
  if (/(account\s*number|a\/c\s*no|ifsc|beneficiary|\bbank\b|neft|imps|\brtgs\b|upi\s*ref|transaction|txn|\botp\b|statement|invoice\s*no|debited|credited)/i.test(n)) return true;
  const digits = n.replace(/\D/g, '').length;
  return digits >= 6 || digits / n.length > 0.4 || n.length > 60;
}

async function known(email, phone) {
  if (email) { const hit = await Lead.findOne({ email }); if (hit) return hit; }
  const digits = phone.replace(/\D/g, '');
  if (!digits) return null;
  return (await Lead.find({ phone: { $nin: ['', null] } })).find((l) => String(l.phone).replace(/\D/g, '') === digits) || null;
}

const FILL = ['email', 'phone', 'projectType', 'city', 'area', 'timeline', 'platform', 'adSet', 'adName', 'campaign'];
const receive = handle(async (req, res) => {
  const { at, dated, ...v } = read(req.body || {});
  if (notAName(v.name) || (v.name === 'Unknown' && !v.email && !v.phone.replace(/\D/g, ''))) return res.json({ success: true, status: 'skipped', reason: 'Not a valid lead enquiry (failed name/contact validation).' });

  const old = await known(v.email, v.phone);
  if (old) {
    const have = old.toObject ? old.toObject() : old, set = Object.fromEntries(FILL.filter((k) => v[k] && !have[k]).map((k) => [k, v[k]]));
    const cut = have.name && (/phone\s*$/i.test(have.name) || (v.name.toLowerCase().startsWith(have.name.toLowerCase()) && v.name.length > have.name.length));
    if (v.name !== 'Unknown' && (!have.name || have.name === 'Unknown' || cut)) set.name = v.name;
    const enriched = Object.keys(set).length > 0;
    if (dated && have.date !== ymd(at)) set.date = ymd(at);
    if (!Object.keys(set).length) return res.json({ success: true, status: 'skipped', id: old.id, message: 'Duplicate lead, already exists' });
    if (enriched) set.history = [...(have.history || []), { timestamp: stamp(at), message: `Lead enriched from ${v.source} automation`, remark: v.campaign }];
    await Lead.findOneAndUpdate({ _id: old._id }, set, { new: true });
    return res.json({ success: true, status: 'updated', id: old.id });
  }

  const body = {
    ...v, date: ymd(at), status: 'NEW LEAD', manager: 'Unassigned', priority: 'Medium', followUp: '', createdBy: 'Lead intake',
    notes: v.notes || (v.sourceLeadId ? `Source Lead ID: ${v.sourceLeadId}` : ''), history: [{ timestamp: stamp(at), message: `Lead captured from ${v.source}`, remark: v.campaign }],
  };
  let lead;
  for (let i = 0; !lead; i++) {
    try { lead = await Lead.create({ ...body, id: await freeId(Lead, 'leads', { idPrefix: 'LD', idStart: 1700 }) }); } catch (e) { if (e.code !== 11000 || i >= 5) throw e; }
  }
  notify('sales', { type: 'lead', title: 'New Lead Received', message: `${lead.name} (${lead.id}) is waiting for a manager.`, link: '/sales/lead-management', roles: ['Sales Coordinator', 'Sales Head'], userName: '' });
  return res.status(201).json({ success: true, status: 'created', id: lead.id, _id: lead._id });
});
// While Sales works on the original portals, enquiries go into their list as well.
router.post('/', withKey, (req, res) => (linked('sales') ? within(intake(req), () => receive(req, res)) : receive(req, res)));
router.use((e, req, res, next) => (e.status ? res.status(e.status).json({ success: false, message: e.message }) : next(e)));

module.exports = router;
