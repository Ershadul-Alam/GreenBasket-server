import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getCollections } from '../../config/db.js';
import { verifyToken, verifyAdmin, sanitizeUser, normalizeRole } from '../../middleware/auth.js';
import { AppError, asyncHandler, sendSuccess } from '../../middleware/errorHandler.js';
import { assertValidObjectId, cleanString, escapeRegex } from '../../utils/validators.js';

const router = Router();

/**
 * GET /api/users/profile
 */
router.get(
  '/profile',
  verifyToken,
  asyncHandler(async (req, res) => {
    const { users, stores } = getCollections();
    const user = await users.findOne({ _id: req.user._id });
    if (!user) throw new AppError(404, 'User not found.');

    const safe = sanitizeUser(user);
    let store = null;
    if (safe.role === 'storeManager') {
      if (safe.storeId && ObjectId.isValid(safe.storeId)) {
        store = await stores.findOne({ _id: new ObjectId(safe.storeId) });
      }
      if (!store) {
        store = await stores.findOne({ managerId: safe.id });
      }
    }

    return sendSuccess(res, {
      user: safe,
      store: store ? { ...store, _id: store._id.toString(), id: store._id.toString() } : null,
    });
  })
);

/**
 * PATCH /api/users/profile
 * Allows any authenticated user to update their own safe profile fields.
 */
router.patch(
  '/profile',
  verifyToken,
  asyncHandler(async (req, res) => {
    const { users } = getCollections();
    const updates = { updatedAt: new Date() };

    if (req.body?.name !== undefined) {
      const name = cleanString(req.body.name);
      if (name.length < 2) throw new AppError(400, 'Name must be at least 2 characters.');
      updates.name = name;
    }
    if (req.body?.image !== undefined || req.body?.photoUrl !== undefined) {
      updates.image = cleanString(req.body.image ?? req.body.photoUrl);
    }
    if (req.body?.phone !== undefined) {
      updates.phone = cleanString(req.body.phone);
    }
    if (req.body?.address !== undefined) {
      updates.address = cleanString(req.body.address);
    }

    await users.updateOne({ _id: req.user._id }, { $set: updates });
    const updated = await users.findOne({ _id: req.user._id });
    return sendSuccess(res, sanitizeUser(updated), 'Profile updated successfully.');
  })
);

/**
 * GET /api/users
 * Admin: list and search all users with optional role/status filters.
 */
router.get(
  '/',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const { users, stores } = getCollections();
    const filter = {};

    const search = cleanString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ name: regex }, { email: regex }];
    }

    const roleParam = cleanString(req.query.role).toLowerCase();
    if (roleParam && roleParam !== 'all') {
      if (roleParam === 'customer' || roleParam === 'user') {
        filter.role = { $in: ['customer', 'user', null] };
      } else if (roleParam === 'storemanager' || roleParam === 'manager') {
        filter.role = 'storeManager';
      } else if (roleParam === 'admin') {
        filter.role = 'admin';
      }
    }

    const statusParam = cleanString(req.query.status).toLowerCase();
    if (statusParam === 'active') filter.isActive = { $ne: false };
    if (statusParam === 'inactive' || statusParam === 'deactivated') filter.isActive = false;

    const allUsers = await users.find(filter).sort({ createdAt: -1 }).toArray();
    const allStores = await stores.find({}).toArray();
    const storeById = new Map(allStores.map((s) => [s._id.toString(), s]));
    const storeByManagerId = new Map(allStores.map((s) => [String(s.managerId), s]));

    const serialized = allUsers.map((u) => {
      const safe = sanitizeUser(u);
      const store =
        (safe.storeId && storeById.get(safe.storeId)) ||
        storeByManagerId.get(safe.id) ||
        null;
      return {
        ...safe,
        store: store
          ? {
              _id: store._id.toString(),
              name: store.name,
              address: store.address,
              isActive: store.isActive !== false,
            }
          : null,
      };
    });

    return sendSuccess(res, serialized, 'Users retrieved successfully.');
  })
);

/**
 * GET /api/users/managers
 * Admin: list all Store Managers with their assigned store details.
 */
router.get(
  '/managers',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (_req, res) => {
    const { users, stores } = getCollections();
    const managers = await users.find({ role: 'storeManager' }).sort({ createdAt: -1 }).toArray();
    const allStores = await stores.find({}).toArray();
    const storeById = new Map(allStores.map((s) => [s._id.toString(), s]));
    const storeByManagerId = new Map(allStores.map((s) => [String(s.managerId), s]));

    const result = managers.map((m) => {
      const safe = sanitizeUser(m);
      const store =
        (safe.storeId && storeById.get(safe.storeId)) ||
        storeByManagerId.get(safe.id) ||
        null;
      return {
        ...safe,
        store: store
          ? {
              _id: store._id.toString(),
              name: store.name,
              address: store.address,
              contactNumber: store.contactNumber,
              isActive: store.isActive !== false,
            }
          : null,
      };
    });

    return sendSuccess(res, result, 'Store managers retrieved successfully.');
  })
);

/**
 * PATCH /api/users/:id/status
 * Admin: activate or deactivate a user/Store Manager account.
 */
router.patch(
  '/:id/status',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const userId = assertValidObjectId(req.params.id, 'user ID');
    if (typeof req.body?.isActive !== 'boolean') {
      throw new AppError(400, 'Boolean isActive field is required.');
    }

    if (userId.toString() === req.user._id.toString() && !req.body.isActive) {
      throw new AppError(400, 'You cannot deactivate your own admin account.');
    }

    const { users } = getCollections();
    const result = await users.updateOne(
      { _id: userId },
      { $set: { isActive: req.body.isActive, updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) throw new AppError(404, 'User not found.');

    const updated = await users.findOne({ _id: userId });
    return sendSuccess(
      res,
      sanitizeUser(updated),
      `Account ${req.body.isActive ? 'activated' : 'deactivated'} successfully.`
    );
  })
);

/**
 * PATCH /api/users/:id/role
 * Admin: update a user's role.
 */
router.patch(
  '/:id/role',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const userId = assertValidObjectId(req.params.id, 'user ID');
    const rawRole = cleanString(req.body?.role);
    if (!['admin', 'storeManager', 'customer', 'user'].includes(rawRole)) {
      throw new AppError(400, 'Role must be admin, storeManager, or customer.');
    }
    const nextRole = normalizeRole(rawRole);

    const { users } = getCollections();
    const result = await users.updateOne(
      { _id: userId },
      { $set: { role: nextRole, updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) throw new AppError(404, 'User not found.');

    const updated = await users.findOne({ _id: userId });
    return sendSuccess(res, sanitizeUser(updated), 'User role updated successfully.');
  })
);

export default router;
