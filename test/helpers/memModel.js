// Minimal in-memory stand-in for a Mongoose model, enough to exercise the routes
// (find().sort().limit(), findOne, create, findOneAndUpdate, findOneAndDelete,
// findByIdAndUpdate, updateMany) without a live MongoDB.
let _id = 0;
const oid = () => (++_id).toString(16).padStart(24, '0');

function matches(doc, filter) {
  if (!filter || Object.keys(filter).length === 0) return true;
  for (const [k, v] of Object.entries(filter)) {
    if (k === '$or') {
      const ok = v.some((cond) => Object.entries(cond).every(([ck, cv]) => cv === undefined || String(doc[ck]) === String(cv)));
      if (!ok) return false;
    } else if (v && typeof v === 'object' && !Array.isArray(v) && (('$ne' in v) || ('$in' in v))) {
      if ('$ne' in v && String(doc[k] ?? '') === String(v.$ne)) return false;
      if ('$in' in v && !v.$in.map(String).includes(String(doc[k] ?? ''))) return false;
    } else if (String(doc[k] ?? '') !== String(v)) return false;
  }
  return true;
}

function query(list) {
  const p = Promise.resolve(list);
  p.sort = () => query(list);
  p.limit = () => query(list);
  return p;
}

function memModel(seed = []) {
  const store = seed.map((d) => ({ _id: oid(), createdAt: new Date(), ...d }));
  return {
    _store: store,
    find: (f) => query(store.filter((d) => matches(d, f))),
    findOne: (f) => Promise.resolve(store.find((d) => matches(d, f)) || null),
    create: (doc) => { const d = { _id: oid(), createdAt: new Date(), ...doc }; store.push(d); return Promise.resolve(d); },
    findOneAndUpdate: (f, upd) => { const d = store.find((x) => matches(x, f)); if (d) Object.assign(d, upd); return Promise.resolve(d || null); },
    findOneAndDelete: (f) => { const i = store.findIndex((x) => matches(x, f)); if (i < 0) return Promise.resolve(null); return Promise.resolve(store.splice(i, 1)[0]); },
    findByIdAndUpdate: (id, upd) => { const d = store.find((x) => String(x._id) === String(id)); if (d) Object.assign(d, upd); return Promise.resolve(d || null); },
    updateMany: (f, upd) => { const m = store.filter((d) => matches(d, f)); m.forEach((d) => Object.assign(d, upd)); return Promise.resolve({ modifiedCount: m.length }); },
  };
}

module.exports = { memModel };
