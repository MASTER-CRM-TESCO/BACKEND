const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { isValidAccess, MODULE_IDS, MD_ROLE, currentRole, moduleOfRole } = require('../config/modules');

// One grant = access to a single module under a single role.
// A person can hold several grants (e.g. Sales Coordinator + Sales Manager,
// or an Execution Head who is also an ERM user).
const accessSchema = new mongoose.Schema(
  {
    module: { type: String, enum: MODULE_IDS, required: true },
    role: { type: String, required: true },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // Not everyone has a company email; those people sign in with a username or employee ID.
    email: { type: String, lowercase: true, trim: true, set: (v) => v || undefined },
    username: { type: String, unique: true, sparse: true, lowercase: true, trim: true, set: (v) => v || undefined },
    employeeId: { type: String, unique: true, sparse: true, trim: true, set: (v) => v || undefined },
    phone: { type: String, trim: true },
    designation: { type: String, trim: true },
    department: { type: String, trim: true },

    // Only for accounts that sign in with a password of Master CRM itself. People of a connected
    // portal have none: their portal checks it (lib/portalLogin.js).
    password: { type: String, minlength: 6, select: false },
    // The portal accounts that were confirmed as this person's: door (see lib/portalLogin.js) and id.
    // role: what they were there when it was last confirmed.
    // `loose`: their email was changed since, so a login with the new one may be another account there.
    portal: { type: [{ _id: false, door: String, id: String, role: String, at: Date, loose: Boolean }], default: [] },
    sessionsFrom: { type: Date }, // logins from before are not accepted any more

    // Central access control:
    // - isSuperAdmin: the MD accounts — full access to every module.
    // - access: explicit per-module role grants for everyone else.
    isSuperAdmin: { type: Boolean, default: false },
    access: { type: [accessSchema], default: [] },

    isActive: { type: Boolean, default: true },
    lastLoginAt: { type: Date },
    passwordSetAt: { type: Date },
    preferences: { type: mongoose.Schema.Types.Mixed, default: {} }, // the person's own settings
  },
  { timestamps: true }
);
userSchema.index({ email: 1 }, { unique: true, name: 'email_when_set', partialFilterExpression: { email: { $type: 'string' } } });
// One portal account belongs to one employee.
userSchema.index({ 'portal.door': 1, 'portal.id': 1 }, { unique: true, name: 'portal_account', partialFilterExpression: { 'portal.id': { $exists: true } } });

// Accounts saved under a former role name get the current one when they are read,
// and it is stored the next time the account is saved (at the latest at the next login).
userSchema.post('init', function () {
  const now = this.access.map((g) => ({ module: g.module, role: currentRole(g.module, g.role) }));
  if (now.every((g, i) => g.role === this.access[i].role)) return;
  this.access = now.filter((g, i) => now.findIndex((x) => x.module === g.module && x.role === g.role) === i);
});

// Hash password on create/change.
userSchema.pre('save', async function (next) {
  if (!this.isModified('password') || !this.password) return next();
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  this.passwordSetAt = new Date();
  next();
});

userSchema.methods.comparePassword = function (candidate) {
  return this.password ? bcrypt.compare(candidate, this.password) : Promise.resolve(false);
};

// Does this user have access to a module (optionally under a specific role)?
userSchema.methods.canAccess = function (moduleId, role) {
  if (this.isSuperAdmin || (moduleId === 'erm' && !role)) return true; // everyone has their own ERM account
  return this.access.some((g) => g.module === moduleId && (!role || g.role === role));
};

// The modules this user may open (for building the Master CRM home grid).
userSchema.methods.allowedModules = function () {
  if (this.isSuperAdmin) return [...MODULE_IDS];
  return [...new Set([...this.access.map((g) => g.module), 'erm'])];
};

// Roles this user holds within a given module.
userSchema.methods.rolesIn = function (moduleId) {
  if (this.isSuperAdmin) return ['*'];
  return this.access.filter((g) => g.module === moduleId).map((g) => g.role);
};

// May this account sign in under the chosen login role? Everyone has their own ERM.
userSchema.methods.canSignInAs = function (role) {
  if (role === MD_ROLE) return this.isSuperAdmin;
  const moduleId = moduleOfRole(role);
  return !!moduleId && (moduleId === 'erm' || this.canAccess(moduleId, role));
};

// The module whose dashboard opens after login: the chosen role's, else the person's only
// department. Null means the Master dashboard (MDs and people with several departments).
userSchema.methods.homeModule = function (role) {
  if (role) return moduleOfRole(role) || null;
  if (this.isSuperAdmin) return null;
  const departments = this.allowedModules().filter((m) => m !== 'erm');
  return departments.length > 1 ? null : departments[0] || 'erm';
};

userSchema.methods.toSafeJSON = function () {
  return {
    id: this._id,
    name: this.name,
    email: this.email || '',
    username: this.username || this.email || '',
    employeeId: this.employeeId,
    phone: this.phone,
    designation: this.designation,
    department: this.department,
    isSuperAdmin: this.isSuperAdmin,
    access: this.access,
    modules: this.allowedModules(),
    connected: require('../portals').connected(), // modules that work on an original portal
    ...(this.isSuperAdmin ? { direct: require('../portals').opensFor(this), setup: require('../portals').missingFor(this) } : {}), // portals this server signs an MD in to
    home: this.homeModule(),
    isActive: this.isActive,
    preferences: this.preferences || {},
    lastLoginAt: this.lastLoginAt,
  };
};

// Validate each grant against the module registry before saving.
userSchema.pre('validate', function (next) {
  for (const g of this.access) {
    if (!isValidAccess(g.module, g.role)) {
      return next(new Error(`Invalid access grant: ${g.module} / ${g.role}`));
    }
  }
  next();
});

// Explicit collection name: the database is shared with other Tesco applications, so
// Master CRM must never use (or index) a generic `users` collection.
const User = mongoose.model('User', userSchema, 'master_users');

// The first version had an index that allows only one account without an email. It is replaced by
// email_when_set. Only this collection of Master CRM is touched.
User.replaceOldIndex = async function () {
  try {
    await User.init();
    const names = (await User.collection.indexes()).map((i) => i.name);
    if (names.includes('email_1') && names.includes('email_when_set')) await User.collection.dropIndex('email_1');
  } catch (e) { console.error('[DB] indexes of master_users:', e.message); }
};

module.exports = User;
