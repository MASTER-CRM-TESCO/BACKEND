const { nextId } = require('../models/sales/Counter');
const { check, words } = require('./validate');

const OID = /^[a-f0-9]{24}$/i;
const SERVER_FIELDS = new Set(['_id', '__v', 'createdAt', 'updatedAt', 'createdBy']);

// An error with an HTTP status, for hooks to throw.
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function fail(res, e) {
  if (e.status) return res.status(e.status).json({ success: false, message: e.message, ...(typeof e.code === 'string' ? { code: e.code } : {}), ...e.details });
  if (e.code === 11000) return res.status(409).json({ success: false, message: 'A record with this ID already exists.' });
  if (e.name === 'ValidationError') {
    const first = Object.values(e.errors || {})[0];
    return res.status(400).json({ success: false, message: (first && first.message) || e.message });
  }
  if (e.name === 'CastError') return res.status(400).json({ success: false, message: `Invalid value for ${e.path}.` });
  console.error('[api]', e);
  return res.status(500).json({ success: false, message: 'Something went wrong on the server. Please try again.' });
}

// Express handler that reports errors as JSON.
const handle = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => fail(res, e));

// Matches a record by its business id (e.g. LD-1029) or its Mongo _id.
function byId(id, idField = 'id') {
  const or = [];
  if (idField !== '_id') or.push({ [idField]: id });
  if (OID.test(id)) or.push({ _id: id });
  return or.length ? { $or: or } : { _id: null };
}

// Keep only fields the schema defines, so a request cannot invent or overwrite others.
function pickFields(Model, body, extra = []) {
  const paths = Model.schema.paths;
  const tops = new Set(Object.keys(paths).map((p) => p.split('.')[0]));
  const out = {};
  for (const [k, v] of Object.entries(body || {})) {
    if (SERVER_FIELDS.has(k) || extra.includes(k) || !tops.has(k)) continue;
    out[k] = v;
  }
  return out;
}

// The next free id for a collection. Skips numbers already taken by seeded or imported records.
async function freeId(Model, key, { idPrefix: p, idStart = 0, idField = 'id', pad = 0, taken, body }) {
  const idPrefix = typeof p === 'function' ? p(body) : p;
  if (Model.nextId) return Model.nextId(idPrefix, pad); // an original portal numbers its own records
  for (let i = 0; i < 2000; i++) {
    const [, n] = /-(\d+)$/.exec(await nextId(key, idPrefix, idStart));
    const id = `${idPrefix}-${n.padStart(pad, '0')}`;
    if (!(await Model.findOne({ [idField]: id })) && !(taken && (await taken(id)))) return id;
  }
  throw new Error('Could not allocate an id');
}

// People edit the same record in Master CRM and in the original portals. `_was` holds the values a
// form was opened with: a field the person did not touch is left out, so it cannot undo a newer
// change, and a field that someone else has changed meanwhile is reported instead of overwritten.
// A form shows numbers as text and nothing for 0, so those count as the same.
const none = (v) => v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false;
const flat = (v) => (Array.isArray(v) ? v.map(flat) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => k !== 'path' && k !== '_id' && !none(v[k])).map((k) => [k, flat(v[k])])) : none(v) ? '' : String(v));
const same = (a, b) => JSON.stringify(flat(JSON.parse(JSON.stringify(a ?? '')))) === JSON.stringify(flat(JSON.parse(JSON.stringify(b ?? ''))));
function settle(body, was, now, labels = {}) {
  if (!was || typeof was !== 'object') return body;
  const out = { ...body }, taken = [];
  for (const k of Object.keys(out)) {
    if (!(k in was)) continue;
    if (same(out[k], was[k])) delete out[k];
    else if (!same(now[k], was[k]) && !same(now[k], out[k])) taken.push(labels[k] || words(k));
  }
  if (taken.length) throw Object.assign(new HttpError(409, `${taken.join(', ')} ${taken.length > 1 ? 'were' : 'was'} changed by someone else while you were editing. Close the form, look at the new value and try again.`), { code: 'CHANGED' });
  return out;
}

/**
 * Adds list / get / create / update / delete routes for one collection.
 *   idField, idPrefix, idStart, pad  how records are numbered (idPrefix may be a function
 *                                    of the new record)
 *   ownId                            pattern of an id the user may choose instead of the next number
 *   counterKey                       counter name (defaults to the path)
 *   taken(id)                        true when another collection already uses this id
 *   scope(req)                       filter for the records this user may see and change
 *   rules, labels                    validation (see lib/validate.js)
 *   locked                           fields a client may never set (server managed)
 *   guarded: { field: (req) => bool} fields only some users may set; others get 403
 *   can: { create, update, remove }  (req, doc) => bool; default: anyone in the module
 *   view(doc, req)                   what this user is shown of a record
 *   before / after                   { create, update, remove } hooks
 */
// A hook may answer { warning } when the record is saved but something that follows is not.
const notes = (r) => (r && r.warning ? { warning: r.warning } : {});
function crud(router, path, Model, opts = {}) {
  const { idField = 'id', idPrefix, idStart, pad, taken, counterKey = path, rules, labels, ownId, locked = [], guarded = {}, can = {}, before = {}, after = {} } = opts;
  const scope = opts.scope || (() => ({}));
  const view = opts.view || ((doc) => doc);
  const hide = opts.lockId === false ? [] : [idField];
  const find = async (req) => {
    const doc = await Model.findOne({ $and: [byId(req.params.id, idField), scope(req)] });
    if (!doc) throw new HttpError(404, 'Record not found.');
    return doc;
  };
  const allow = (kind, req, doc) => {
    if (can[kind] && !can[kind](req, doc)) throw new HttpError(403, 'You do not have permission for this action.');
  };
  const input = (req) => {
    for (const [field, ok] of Object.entries(guarded)) {
      if (req.body && field in req.body && !ok(req)) throw new HttpError(403, 'You do not have permission to change this field.');
    }
    return pickFields(Model, req.body, locked);
  };

  router.get(`/${path}`, handle(async (req, res) => {
    const filter = { $and: [opts.query ? opts.query(req) : {}, scope(req)] };
    res.json({ success: true, data: (await Model.find(filter).sort({ createdAt: -1 }).limit(5000)).map((d) => view(d, req)) });
  }));

  router.get(`/${path}/:id`, handle(async (req, res) => res.json({ success: true, data: view(await find(req), req) })));

  router.post(`/${path}`, handle(async (req, res) => {
    allow('create', req);
    const body = input(req);
    const own = ownId && String(body[idField] || '').trim().toUpperCase();
    if (own) {
      if (!ownId.test(own)) throw new HttpError(400, `${(labels && labels[idField]) || 'The ID'} can use letters, numbers and dashes only.`);
      if (await Model.findOne({ [idField]: own })) throw new HttpError(409, `${own} already exists.`);
      body[idField] = own;
    } else if (idPrefix) delete body[idField];
    if (Model.schema.paths.createdBy) body.createdBy = req.user.name;
    if (before.create) await before.create(body, req);
    const err = check(body, rules, { labels });
    if (err) throw new HttpError(400, err);
    let doc;
    for (let i = 0; !doc; i++) {
      if (idPrefix && !own) body[idField] = await freeId(Model, counterKey, { idPrefix, idStart, idField, pad, taken, body });
      try { doc = await Model.create(body); } catch (e) { if (!(idPrefix && !own && e.code === 11000 && i < 5)) throw e; }
    }
    const more = after.create && await after.create(doc, req);
    res.status(201).json({ success: true, data: view(doc, req), ...notes(more) });
  }));

  router.patch(`/${path}/:id`, handle(async (req, res) => {
    const prev = await find(req);
    allow('update', req, prev);
    const body = settle(input(req), req.body && req.body._was, prev, labels);
    hide.forEach((k) => delete body[k]);
    if (before.update) await before.update(body, prev, req);
    const err = check(body, rules, { labels, partial: true });
    if (err) throw new HttpError(400, err);
    const old = prev.toObject ? prev.toObject() : { ...prev };
    const doc = await Model.findOneAndUpdate({ _id: prev._id }, body, { new: true, runValidators: true });
    const more = after.update && await after.update(doc, old, req);
    res.json({ success: true, data: view(doc, req), ...notes(more) });
  }));

  router.delete(`/${path}/:id`, handle(async (req, res) => {
    const doc = await find(req);
    allow('remove', req, doc);
    if (before.remove) await before.remove(doc, req);
    await Model.findOneAndDelete({ _id: doc._id });
    if (after.remove) await after.remove(doc, req);
    res.json({ success: true });
  }));
}

module.exports = { crud, handle, fail, byId, freeId, pickFields, settle, same, HttpError };
