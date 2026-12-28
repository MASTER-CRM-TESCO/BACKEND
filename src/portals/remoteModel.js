// A model whose records live in an original portal. It answers the few Mongoose calls our routes
// use, by reading the portal's list and saving through the portal's own API.
const { HttpError } = require('../lib/crud');

const val = (v) => (v instanceof Date ? v.toISOString() : v && typeof v === 'object' && v.toHexString ? String(v) : v);
const str = (v) => String(val(v) ?? '');
const at = (doc, path) => path.split('.').reduce((o, k) => (o == null ? o : Array.isArray(o) ? o.flatMap((x) => (x == null ? [] : [x[k]])) : o[k]), doc);

const OPS = {
  $ne: (vals, x) => !vals.includes(str(x)), $in: (vals, x) => x.map(str).some((y) => vals.includes(y)), $nin: (vals, x) => !x.map(str).some((y) => vals.includes(y)),
  $gte: (vals, x) => vals[0] >= str(x), $lte: (vals, x) => vals[0] <= str(x), $gt: (vals, x) => vals[0] > str(x), $lt: (vals, x) => vals[0] < str(x),
  $exists: (vals, x, raw) => (raw !== undefined) === x,
};
function matches(doc, filter) {
  return Object.entries(filter || {}).every(([k, v]) => {
    if (k === '$or') return v.some((f) => matches(doc, f));
    if (k === '$and') return v.every((f) => matches(doc, f));
    const raw = at(doc, k), vals = (Array.isArray(raw) ? raw : [raw]).map(str);
    if (v instanceof RegExp) return vals.some((x) => v.test(x));
    if (v && typeof v === 'object' && !v.toHexString && !(v instanceof Date)) {
      return Object.entries(v).every(([op, x]) => {
        if (op === '$elemMatch') return (raw || []).some((d) => matches(d, x));
        if (!OPS[op]) throw new Error(`remoteModel: ${op} is not supported`);
        return OPS[op](vals, x, raw);
      });
    }
    return vals.includes(str(v));
  });
}

function compare(spec) {
  const keys = Object.entries(spec || {});
  return (a, b) => {
    for (const [k, dir] of keys) {
      const x = val(at(a, k)) ?? '', y = val(at(b, k)) ?? '';
      const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
      if (d) return d * dir;
    }
    return 0;
  };
}
// The list, sorted or cut when asked, with details added to what is left.
function query(rows, one, hydrate) {
  const run = async () => { const list = await rows(); const out = hydrate ? await hydrate(list) : list; return one ? out[0] || null : out; };
  return {
    sort: (s) => query(async () => [...(await rows())].sort(compare(s)), one, hydrate),
    limit: (n) => query(async () => (await rows()).slice(0, n), one, hydrate),
    select: () => query(rows, one, hydrate), lean: () => query(rows, one, hydrate),
    then: (ok, no) => run().then(ok, no), catch: (no) => run().catch(no),
  };
}

const plain = (v) => JSON.parse(JSON.stringify(v ?? null));
// Written out with sorted keys and without empty values, so equal records compare equal.
const norm = (v) => (Array.isArray(v) ? v.map(norm) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined && v[k] !== null && v[k] !== '' && k !== 'path').map((k) => [k, norm(v[k])])) : v ?? '');
const equal = (a, b) => JSON.stringify(norm(plain(a))) === JSON.stringify(norm(plain(b)));
// Only what this save really changes, so nothing newer is written over.
const changes = (doc, set) => Object.fromEntries(Object.entries(set).filter(([k, v]) => v !== undefined && !equal(doc[k], v)));

/**
 * def: list(L)              every record, in Master CRM's shape, each with _id
 *      create(L, doc)       saves a new one and returns it
 *      update(L, doc, set)  saves the changed fields and returns the record
 *      remove(L, doc)
 *      hydrate(L, docs)     adds details that the list does not carry
 *      nextId(L, prefix, pad)
 *      extras               calls of this model only, each called with L first
 */
function remoteModel(def) {
  const refuse = (what) => async () => { throw new HttpError(400, `${what} is done in the original portal.`); };
  const { create = refuse('Creating this'), update = refuse('Changing this'), remove = refuse('Deleting this') } = def;
  return {
    bound(L) {
      const all = () => def.list(L), some = (f) => async () => (await all()).filter((d) => matches(d, f));
      const hydrate = def.hydrate && ((docs) => def.hydrate(L, docs));
      const find = (f) => query(some(f), false, hydrate), findOne = (f) => query(some(f), true, hydrate && ((docs) => hydrate(docs.slice(0, 1))));
      const change = async (doc, set) => {
        if (Object.keys(set).some((k) => k[0] === '$')) throw new Error('remoteModel: update operators are not supported');
        const diff = changes(doc, set);
        return Object.keys(diff).length ? { ...doc, ...(await update(L, doc, diff)) } : doc;
      };
      return {
        remote: true, find, findOne,
        findById: (id) => findOne({ _id: id }),
        create: async (doc) => { try { return await create(L, plain(doc)); } catch (e) { if (e.status === 409 && /already exists/i.test(e.message)) e.code = 11000; throw e; } },
        findOneAndUpdate: async (f, set) => { const d = await findOne(f); return d ? change(d, set) : null; },
        findByIdAndUpdate: async (id, set) => { const d = await findOne({ _id: id }); return d ? change(d, set) : null; },
        findOneAndDelete: async (f) => { const d = await findOne(f); if (d) await remove(L, d); return d; },
        deleteOne: async (f) => { const d = await findOne(f); if (d) await remove(L, d); return { deletedCount: d ? 1 : 0 }; },
        countDocuments: async (f) => (await some(f)()).length,
        updateMany: async (f, set) => { const docs = await some(f)(); for (const d of docs) await change(d, set); return { modifiedCount: docs.length }; },
        deleteMany: async (f) => { const docs = await some(f)(); for (const d of docs) await remove(L, d); return { deletedCount: docs.length }; },
        nextId: def.nextId && ((prefix, pad) => def.nextId(L, prefix, pad)),
        ...Object.fromEntries(Object.entries(def.extras || {}).map(([k, fn]) => [k, (...a) => fn(L, ...a)])),
      };
    },
  };
}

// The number after the highest one in use, as the original portals count.
const after = (rows, key, prefix, pad = 3) => {
  const max = rows.reduce((m, r) => { const s = String(r[key] || ''), n = s.startsWith(`${prefix}-`) ? Number(s.slice(prefix.length + 1)) : NaN; return Number.isInteger(n) && n > m ? n : m; }, 0);
  return `${prefix}-${String(max + 1).padStart(pad, '0')}`;
};

module.exports = { remoteModel, matches, changes, equal, after };
