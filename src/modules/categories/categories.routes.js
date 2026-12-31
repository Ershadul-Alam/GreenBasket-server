import { Router } from 'express';
import { getCollections } from '../../config/db.js';
import { verifyToken, verifyAdmin } from '../../middleware/auth.js';
import { AppError, asyncHandler, sendSuccess } from '../../middleware/errorHandler.js';
import { assertValidObjectId, cleanString } from '../../utils/validators.js';

const router = Router();

function serializeCategory(cat, productCount = undefined) {
  return {
    ...cat,
    _id: cat._id?.toString?.() ?? cat._id,
    id: cat._id?.toString?.() ?? cat.id,
    isActive: cat.isActive !== false,
    ...(productCount !== undefined ? { productCount } : {}),
  };
}

/**
 * GET /api/categories
 * Public: list active grocery categories with product counts.
 */
router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const { categories, products } = getCollections();
    const [cats, counts] = await Promise.all([
      categories.find({ isActive: { $ne: false } }).sort({ name: 1 }).toArray(),
      products
        .aggregate([
          { $match: { isActive: { $ne: false } } },
          { $group: { _id: '$categoryId', count: { $sum: 1 } } },
        ])
        .toArray(),
    ]);
    const countMap = new Map(counts.map((c) => [String(c._id), c.count]));
    return sendSuccess(
      res,
      cats.map((c) => serializeCategory(c, countMap.get(c._id.toString()) || 0)),
      'Categories retrieved successfully.'
    );
  })
);

/**
 * GET /api/categories/admin/all
 * Admin: list all categories (including inactive).
 */
router.get(
  '/admin/all',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (_req, res) => {
    const { categories, products } = getCollections();
    const [cats, counts] = await Promise.all([
      categories.find({}).sort({ name: 1 }).toArray(),
      products.aggregate([{ $group: { _id: '$categoryId', count: { $sum: 1 } } }]).toArray(),
    ]);
    const countMap = new Map(counts.map((c) => [String(c._id), c.count]));
    return sendSuccess(
      res,
      cats.map((c) => serializeCategory(c, countMap.get(c._id.toString()) || 0)),
      'All categories retrieved.'
    );
  })
);

/**
 * POST /api/categories
 * Admin: create category.
 */
router.post(
  '/',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const name = cleanString(req.body?.name);
    if (name.length < 2) throw new AppError(400, 'Category name must be at least 2 characters.');

    const { categories } = getCollections();
    const existing = await categories.findOne({ name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } });
    if (existing) throw new AppError(409, 'A category with this name already exists.');

    const doc = {
      name,
      description: cleanString(req.body?.description),
      image: cleanString(req.body?.image),
      isActive: req.body?.isActive !== false,
      createdAt: new Date(),
    };
    const result = await categories.insertOne(doc);
    return sendSuccess(res, serializeCategory({ ...doc, _id: result.insertedId }, 0), 'Category created.', 201);
  })
);

/**
 * PATCH /api/categories/:id
 * Admin: update category.
 */
router.patch(
  '/:id',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const categoryId = assertValidObjectId(req.params.id, 'category ID');
    const { categories, products } = getCollections();
    const updates = {};

    if (req.body?.name !== undefined) {
      const name = cleanString(req.body.name);
      if (name.length < 2) throw new AppError(400, 'Category name must be at least 2 characters.');
      updates.name = name;
    }
    if (req.body?.description !== undefined) updates.description = cleanString(req.body.description);
    if (req.body?.image !== undefined) updates.image = cleanString(req.body.image);
    if (typeof req.body?.isActive === 'boolean') updates.isActive = req.body.isActive;

    const result = await categories.updateOne({ _id: categoryId }, { $set: updates });
    if (result.matchedCount === 0) throw new AppError(404, 'Category not found.');

    if (updates.name) {
      await products.updateMany({ categoryId: categoryId.toString() }, { $set: { categoryName: updates.name } });
    }

    const updated = await categories.findOne({ _id: categoryId });
    return sendSuccess(res, serializeCategory(updated), 'Category updated successfully.');
  })
);

/**
 * DELETE /api/categories/:id
 * Admin: delete category only if no products reference it.
 */
router.delete(
  '/:id',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const categoryId = assertValidObjectId(req.params.id, 'category ID');
    const { categories, products } = getCollections();

    const referencedCount = await products.countDocuments({
      categoryId: { $in: [categoryId.toString(), categoryId] },
    });
    if (referencedCount > 0) {
      throw new AppError(
        409,
        `Cannot delete category while ${referencedCount} product(s) reference it. Reassign or deactivate instead.`
      );
    }

    const result = await categories.deleteOne({ _id: categoryId });
    if (result.deletedCount === 0) throw new AppError(404, 'Category not found.');
    return sendSuccess(res, null, 'Category deleted successfully.');
  })
);

export default router;
