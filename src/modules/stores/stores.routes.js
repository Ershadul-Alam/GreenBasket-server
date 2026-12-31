import { Router } from 'express';
import { getCollections } from '../../config/db.js';
import {
  verifyToken,
  verifyAdmin,
  verifyActiveStoreManager,
} from '../../middleware/auth.js';
import { AppError, asyncHandler, sendSuccess } from '../../middleware/errorHandler.js';
import { assertValidObjectId, cleanString } from '../../utils/validators.js';

const router = Router();

function serializeStore(store) {
  if (!store) return null;
  return {
    ...store,
    _id: store._id?.toString?.() ?? store._id,
    id: store._id?.toString?.() ?? store.id,
    managerId: store.managerId?.toString?.() ?? store.managerId ?? null,
    isActive: store.isActive !== false,
  };
}

/**
 * GET /api/stores
 * Public: list active grocery stores with product count.
 */
router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const { stores, products } = getCollections();
    const activeStores = await stores.find({ isActive: { $ne: false } }).sort({ name: 1 }).toArray();
    const counts = await products
      .aggregate([
        { $match: { isActive: { $ne: false } } },
        { $group: { _id: '$storeId', productCount: { $sum: 1 } } },
      ])
      .toArray();
    const countMap = new Map(counts.map((c) => [String(c._id), c.productCount]));

    const data = activeStores.map((s) => ({
      ...serializeStore(s),
      productCount: countMap.get(s._id.toString()) || 0,
    }));

    return sendSuccess(res, data, 'Stores retrieved successfully.');
  })
);

/**
 * GET /api/stores/admin/all
 * Admin: list all stores (including inactive).
 */
router.get(
  '/admin/all',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (_req, res) => {
    const { stores, products, users } = getCollections();
    const [allStores, counts, managers] = await Promise.all([
      stores.find({}).sort({ createdAt: -1 }).toArray(),
      products.aggregate([{ $group: { _id: '$storeId', productCount: { $sum: 1 } } }]).toArray(),
      users.find({ role: 'storeManager' }, { projection: { name: 1, email: 1, isActive: 1 } }).toArray(),
    ]);

    const countMap = new Map(counts.map((c) => [String(c._id), c.productCount]));
    const managerMap = new Map(managers.map((m) => [m._id.toString(), m]));

    const data = allStores.map((s) => {
      const m = managerMap.get(String(s.managerId));
      return {
        ...serializeStore(s),
        productCount: countMap.get(s._id.toString()) || 0,
        manager: m
          ? { _id: m._id.toString(), name: m.name, email: m.email, isActive: m.isActive !== false }
          : null,
      };
    });

    return sendSuccess(res, data, 'All stores retrieved successfully.');
  })
);

/**
 * GET /api/stores/my-store
 * Active Store Manager: retrieve their own assigned store.
 */
router.get(
  '/my-store',
  verifyToken,
  verifyActiveStoreManager,
  asyncHandler(async (req, res) => {
    return sendSuccess(res, serializeStore(req.store), 'Assigned store retrieved.');
  })
);

/**
 * PATCH /api/stores/my-store
 * Active Store Manager: update their own assigned store info.
 */
router.patch(
  '/my-store',
  verifyToken,
  verifyActiveStoreManager,
  asyncHandler(async (req, res) => {
    const { stores, products } = getCollections();
    const updates = { updatedAt: new Date() };

    if (req.body?.name !== undefined) {
      const name = cleanString(req.body.name);
      if (name.length < 2) throw new AppError(400, 'Store name must be at least 2 characters.');
      updates.name = name;
    }
    if (req.body?.description !== undefined) updates.description = cleanString(req.body.description);
    if (req.body?.logo !== undefined) updates.logo = cleanString(req.body.logo);
    if (req.body?.address !== undefined) updates.address = cleanString(req.body.address);
    if (req.body?.contactNumber !== undefined) updates.contactNumber = cleanString(req.body.contactNumber);

    await stores.updateOne({ _id: req.store._id }, { $set: updates });
    if (updates.name) {
      await products.updateMany(
        { storeId: req.store._id.toString() },
        { $set: { storeName: updates.name } }
      );
    }

    const updated = await stores.findOne({ _id: req.store._id });
    return sendSuccess(res, serializeStore(updated), 'Store details updated successfully.');
  })
);

/**
 * POST /api/stores
 * Admin: create a new store.
 */
router.post(
  '/',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const name = cleanString(req.body?.name);
    if (name.length < 2) throw new AppError(400, 'Store name is required.');

    const { stores } = getCollections();
    const now = new Date();
    const doc = {
      name,
      description: cleanString(req.body?.description),
      logo: cleanString(req.body?.logo),
      address: cleanString(req.body?.address),
      contactNumber: cleanString(req.body?.contactNumber),
      managerId: cleanString(req.body?.managerId) || null,
      isActive: req.body?.isActive !== false,
      createdAt: now,
      updatedAt: now,
    };

    const result = await stores.insertOne(doc);
    return sendSuccess(res, serializeStore({ ...doc, _id: result.insertedId }), 'Store created.', 201);
  })
);

/**
 * PATCH /api/stores/:id
 * Admin: update a store or toggle isActive.
 */
router.patch(
  '/:id',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const storeId = assertValidObjectId(req.params.id, 'store ID');
    const { stores, products } = getCollections();
    const updates = { updatedAt: new Date() };

    if (req.body?.name !== undefined) {
      const name = cleanString(req.body.name);
      if (name.length < 2) throw new AppError(400, 'Store name must be at least 2 characters.');
      updates.name = name;
    }
    if (req.body?.description !== undefined) updates.description = cleanString(req.body.description);
    if (req.body?.logo !== undefined) updates.logo = cleanString(req.body.logo);
    if (req.body?.address !== undefined) updates.address = cleanString(req.body.address);
    if (req.body?.contactNumber !== undefined) updates.contactNumber = cleanString(req.body.contactNumber);
    if (typeof req.body?.isActive === 'boolean') updates.isActive = req.body.isActive;

    const result = await stores.updateOne({ _id: storeId }, { $set: updates });
    if (result.matchedCount === 0) throw new AppError(404, 'Store not found.');

    if (updates.name) {
      await products.updateMany({ storeId: storeId.toString() }, { $set: { storeName: updates.name } });
    }

    const updated = await stores.findOne({ _id: storeId });
    return sendSuccess(res, serializeStore(updated), 'Store updated successfully.');
  })
);

export default router;
