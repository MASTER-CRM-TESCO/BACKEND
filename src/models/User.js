const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { isValidAccess, MODULE_IDS } = require('../config/modules');

// One grant = access to a single module under a single role.
// A person can hold several grants (e.g. Sales Coordinator + Sales Manager,
// or an Execution Head who is also an ERM Employee).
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
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    employeeId: { type: String, unique: true, sparse: true, trim: true },
    phone: { type: String, trim: true },
    designation: { type: String, trim: true },
    department: { type: String, trim: true },

    password: { type: String, required: true, minlength: 6, select: false },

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

// Hash password on create/change.
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  this.passwordSetAt = new Date();
  next();
});

userSchema.methods.comparePassword = function (candidate) {
  return bcrypt.compare(candidate, this.password);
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

userSchema.methods.toSafeJSON = function () {
  return {
    id: this._id,
    name: this.name,
    email: this.email,
    employeeId: this.employeeId,
    phone: this.phone,
    designation: this.designation,
    department: this.department,
    isSuperAdmin: this.isSuperAdmin,
    access: this.access,
    modules: this.allowedModules(),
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
module.exports = mongoose.model('User', userSchema, 'master_users');
