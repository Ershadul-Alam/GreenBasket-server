import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getCollections } from '../../config/db.js';
import {
  verifyToken,
  verifyAdmin,
  verifyActiveStoreManager,
} from '../../middleware/auth.js';
import { AppError, asyncHandler, sendSuccess } from '../../middleware/errorHandler.js';
import {
  assertValidObjectId,
  cleanString,
  escapeRegex,
  roundCurrency,
  serializeProduct,
  toPositiveNumber,
} from '../../utils/validators.js';

const router = Router();

/**
 * Helper to enrich product arrays with category & store names where needed.
 */
async function enrichProducts(rawProducts) {
  if (!rawProducts.length) return [];
  const { categories, stores } = getCollections();

  const catIds = [
    ...new Set(
      rawProducts
        .map((p) => p.categoryId?.toString?.())
        .filter((id) => id && ObjectId.isValid(id))
    ),
  ].map((id) => new ObjectId(id));

  const storeIds = [
    ...new Set(
      rawProducts
        .map((p) => p.storeId?.toString?.())
        .filter((id) => id && ObjectId.isValid(id))
    ),
  ].map((id) => new ObjectId(id));

  const [cats, storeDocs] = await Promise.all([
    catIds.length ? categories.find({ _id: { $in: catIds } }).toArray() : [],
    storeIds.length ? stores.find({ _id: { $in: storeIds } }).toArray() : [],
  ]);

  const catMap = new Map(cats.map((c) => [c._id.toString(), c]));
  const storeMap = new Map(storeDocs.map((s) => [s._id.toString(), s]));

  return rawProducts.map((p) => {
    const cat = catMap.get(String(p.categoryId));
    const store = storeMap.get(String(p.storeId));
    return serializeProduct(p, {
      categoryName: p.categoryName || cat?.name || 'Uncategorized',
      storeName: p.storeName || store?.name || 'GreenBasket Partner',
      store: store
        ? {
            _id: store._id.toString(),
            name: store.name,
            address: store.address,
            contactNumber: store.contactNumber,
            logo: store.logo || '',
          }
        : null,
    });
  });
}

/**
 * GET /api/products
 * Public: Server-side search, filtering, sorting, and pagination via MongoDB.
 */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { products } = getCollections();

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 12));
    const skip = (page - 1) * limit;

    const match = { isActive: { $ne: false } };

    const search = cleanString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), 'i');
      match.$or = [{ name: regex }, { description: regex }, { categoryName: regex }, { storeName: regex }];
    }

    const categoryParam = cleanString(req.query.category);
    if (categoryParam && categoryParam !== 'all') {
      if (ObjectId.isValid(categoryParam)) {
        match.categoryId = { $in: [categoryParam, new ObjectId(categoryParam)] };
      } else {
        match.categoryName = new RegExp(`^${escapeRegex(categoryParam)}$`, 'i');
      }
    }

    const storeParam = cleanString(req.query.store);
    if (storeParam && storeParam !== 'all') {
      match.storeId = storeParam;
    }

    if (req.query.featured === 'true') {
      match.isFeatured = true;
    }

    const stockStatus = cleanString(req.query.stockStatus || req.query.availability).toLowerCase();
    if (stockStatus === 'in-stock' || stockStatus === 'available') {
      match.stockQuantity = { $gt: 10 };
    } else if (stockStatus === 'low-stock') {
      match.stockQuantity = { $gt: 0, $lte: 10 };
    } else if (stockStatus === 'out-of-stock') {
      match.stockQuantity = { $lte: 0 };
    }

    const minPrice = req.query.minPrice !== undefined && req.query.minPrice !== '' ? Number(req.query.minPrice) : null;
    const maxPrice = req.query.maxPrice !== undefined && req.query.maxPrice !== '' ? Number(req.query.maxPrice) : null;

    const pipeline = [{ $match: match }];

    // Compute effectivePrice & discountAmount inside aggregation for accurate filtering/sorting
    pipeline.push({
      $addFields: {
        effectivePrice: {
          $cond: {
            if: {
              $and: [
                { $gt: ['$discountedPrice', 0] },
                { $lt: ['$discountedPrice', '$price'] },
              ],
            },
            then: '$discountedPrice',
            else: '$price',
          },
        },
        discountAmount: {
          $cond: {
            if: {
              $and: [
                { $gt: ['$discountedPrice', 0] },
                { $lt: ['$discountedPrice', '$price'] },
              ],
            },
            then: { $subtract: ['$price', '$discountedPrice'] },
            else: 0,
          },
        },
        discountPercent: {
          $cond: {
            if: {
              $and: [
                { $gt: ['$discountedPrice', 0] },
                { $lt: ['$discountedPrice', '$price'] },
                { $gt: ['$price', 0] },
              ],
            },
            then: {
              $multiply: [
                { $divide: [{ $subtract: ['$price', '$discountedPrice'] }, '$price'] },
                100,
              ],
            },
            else: 0,
          },
        },
      },
    });

    const computedMatch = {};
    if (req.query.hasDiscount === 'true' || req.query.discount === 'true' || req.query.offers === 'true') {
      computedMatch.discountAmount = { $gt: 0 };
    }
    if (Number.isFinite(minPrice) && minPrice >= 0) {
      computedMatch.effectivePrice = { ...(computedMatch.effectivePrice || {}), $gte: minPrice };
    }
    if (Number.isFinite(maxPrice) && maxPrice >= 0) {
      computedMatch.effectivePrice = { ...(computedMatch.effectivePrice || {}), $lte: maxPrice };
    }
    if (Object.keys(computedMatch).length > 0) {
      pipeline.push({ $match: computedMatch });
    }

    const sortKey = cleanString(req.query.sort).toLowerCase();
    let sortStage = { createdAt: -1 };
    if (sortKey === 'price_asc' || sortKey === 'price-asc') {
      sortStage = { effectivePrice: 1, createdAt: -1 };
    } else if (sortKey === 'price_desc' || sortKey === 'price-desc') {
      sortStage = { effectivePrice: -1, createdAt: -1 };
    } else if (sortKey === 'discount' || sortKey === 'biggest_discount') {
      sortStage = { discountPercent: -1, discountAmount: -1, createdAt: -1 };
    } else if (sortKey === 'newest') {
      sortStage = { createdAt: -1 };
    }

    pipeline.push({
      $facet: {
        items: [{ $sort: sortStage }, { $skip: skip }, { $limit: limit }],
        totalCount: [{ $count: 'count' }],
      },
    });

    const [result] = await products.aggregate(pipeline).toArray();
    const rawItems = result?.items || [];
    const totalResults = result?.totalCount?.[0]?.count || 0;
    const totalPages = Math.max(1, Math.ceil(totalResults / limit));

    const enriched = await enrichProducts(rawItems);

    return sendSuccess(res, enriched, 'Products retrieved successfully.', 200, {
      currentPage: page,
      pageSize: limit,
      totalResults,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    });
  })
);

/**
 * GET /api/products/featured
 */
router.get(
  '/featured',
  asyncHandler(async (req, res) => {
    const { products } = getCollections();
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 8));
    const items = await products
      .find({ isActive: { $ne: false }, isFeatured: true })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    const enriched = await enrichProducts(items);
    return sendSuccess(res, enriched, 'Featured products retrieved.');
  })
);

/**
 * GET /api/products/special-offers
 */
router.get(
  '/special-offers',
  asyncHandler(async (req, res) => {
    const { products } = getCollections();
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 6));
    const items = await products
      .find({
        isActive: { $ne: false },
        discountedPrice: { $gt: 0 },
        $expr: { $lt: ['$discountedPrice', '$price'] },
      })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    const enriched = await enrichProducts(items);
    return sendSuccess(res, enriched, 'Special offers retrieved.');
  })
);

/**
 * GET /api/products/manager/my-products
 * Active Store Manager: strictly scoped to their assigned store.
 */
router.get(
  '/manager/my-products',
  verifyToken,
  verifyActiveStoreManager,
  asyncHandler(async (req, res) => {
    const { products } = getCollections();
    const storeIdStr = req.store._id.toString();
    const filter = { storeId: storeIdStr, isActive: { $ne: false } };

    const search = cleanString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ name: regex }, { categoryName: regex }];
    }

    const items = await products.find(filter).sort({ createdAt: -1 }).toArray();
    const enriched = await enrichProducts(items);
    return sendSuccess(res, enriched, 'Store products retrieved.');
  })
);

/**
 * GET /api/products/admin/all
 * Admin: monitor all products platform-wide.
 */
router.get(
  '/admin/all',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const { products } = getCollections();
    const filter = {};
    const search = cleanString(req.query.search);
    if (search) {
      const regex = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ name: regex }, { storeName: regex }, { categoryName: regex }];
    }
    if (req.query.storeId && req.query.storeId !== 'all') {
      filter.storeId = cleanString(req.query.storeId);
    }
    const items = await products.find(filter).sort({ createdAt: -1 }).toArray();
    const enriched = await enrichProducts(items);
    return sendSuccess(res, enriched, 'All products retrieved.');
  })
);

/**
 * GET /api/products/:id
 * Single product details.
 */
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const productId = assertValidObjectId(req.params.id, 'product ID');
    const { products } = getCollections();
    const product = await products.findOne({ _id: productId });
    if (!product || product.isActive === false) {
      throw new AppError(404, 'Product not found.');
    }
    const [enriched] = await enrichProducts([product]);
    return sendSuccess(res, enriched, 'Product details retrieved.');
  })
);

/**
 * POST /api/products
 * Active Store Manager: create a product strictly bound to their assigned store.
 */
router.post(
  '/',
  verifyToken,
  verifyActiveStoreManager,
  asyncHandler(async (req, res) => {
    const { products, categories } = getCollections();
    const name = cleanString(req.body?.name);
    const description = cleanString(req.body?.description);
    const categoryIdRaw = cleanString(req.body?.categoryId);
    const unit = cleanString(req.body?.unit) || 'pcs';
    const price = toPositiveNumber(req.body?.price);
    const stockQuantity = Math.floor(toPositiveNumber(req.body?.stockQuantity, -1));
    const lowStockThreshold = Math.max(
      1,
      Math.floor(toPositiveNumber(req.body?.lowStockThreshold, 10))
    );

    if (name.length < 2) throw new AppError(400, 'Product name is required.');
    if (!description) throw new AppError(400, 'Product description is required.');
    if (price === null || price <= 0) throw new AppError(400, 'A valid positive price is required.');
    if (stockQuantity < 0) throw new AppError(400, 'Stock quantity must be 0 or greater.');

    const catObjId = assertValidObjectId(categoryIdRaw, 'categoryId');
    const category = await categories.findOne({ _id: catObjId });
    if (!category) throw new AppError(404, 'Selected category does not exist.');

    let discountedPrice = null;
    if (
      req.body?.discountedPrice !== undefined &&
      req.body?.discountedPrice !== null &&
      req.body?.discountedPrice !== ''
    ) {
      const parsedDiscount = toPositiveNumber(req.body.discountedPrice);
      if (parsedDiscount === null || parsedDiscount >= price) {
        throw new AppError(400, 'Discounted price must be greater than 0 and less than the regular price.');
      }
      discountedPrice = parsedDiscount > 0 ? roundCurrency(parsedDiscount) : null;
    }

    const image = cleanString(req.body?.image || (Array.isArray(req.body?.images) ? req.body.images[0] : ''));
    const images = Array.isArray(req.body?.images)
      ? req.body.images.map((i) => cleanString(i)).filter(Boolean)
      : image
        ? [image]
        : [];

    const now = new Date();
    const doc = {
      name,
      description,
      image: images[0] || '',
      images,
      price: roundCurrency(price),
      discountedPrice,
      unit,
      stockQuantity,
      lowStockThreshold,
      categoryId: category._id.toString(),
      categoryName: category.name,
      storeId: req.store._id.toString(),
      storeName: req.store.name,
      managerId: req.user._id.toString(),
      isFeatured: Boolean(req.body?.isFeatured),
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };

    const result = await products.insertOne(doc);
    const [enriched] = await enrichProducts([{ ...doc, _id: result.insertedId }]);
    return sendSuccess(res, enriched, 'Product created successfully.', 201);
  })
);

/**
 * PATCH /api/products/:id
 * Active Store Manager: update a product belonging strictly to their assigned store.
 */
router.patch(
  '/:id',
  verifyToken,
  verifyActiveStoreManager,
  asyncHandler(async (req, res) => {
    const productId = assertValidObjectId(req.params.id, 'product ID');
    const { products, categories } = getCollections();

    const existing = await products.findOne({ _id: productId });
    if (!existing) throw new AppError(404, 'Product not found.');

    if (String(existing.storeId) !== req.store._id.toString()) {
      throw new AppError(403, 'Forbidden: you can only edit products belonging to your assigned store.');
    }

    const updates = { updatedAt: new Date() };

    if (req.body?.name !== undefined) {
      const name = cleanString(req.body.name);
      if (name.length < 2) throw new AppError(400, 'Product name must be at least 2 characters.');
      updates.name = name;
    }
    if (req.body?.description !== undefined) {
      updates.description = cleanString(req.body.description);
    }
    if (req.body?.unit !== undefined) {
      updates.unit = cleanString(req.body.unit) || existing.unit;
    }
    if (req.body?.image !== undefined || req.body?.images !== undefined) {
      const img = cleanString(req.body.image || (Array.isArray(req.body.images) ? req.body.images[0] : ''));
      const imgs = Array.isArray(req.body.images)
        ? req.body.images.map((i) => cleanString(i)).filter(Boolean)
        : img
          ? [img]
          : existing.images || [];
      updates.image = imgs[0] || '';
      updates.images = imgs;
    }

    let nextPrice = existing.price;
    if (req.body?.price !== undefined) {
      const p = toPositiveNumber(req.body.price);
      if (p === null || p <= 0) throw new AppError(400, 'Price must be greater than 0.');
      nextPrice = roundCurrency(p);
      updates.price = nextPrice;
    }

    if (req.body?.discountedPrice !== undefined) {
      if (req.body.discountedPrice === null || req.body.discountedPrice === '' || Number(req.body.discountedPrice) === 0) {
        updates.discountedPrice = null;
      } else {
        const dp = toPositiveNumber(req.body.discountedPrice);
        if (dp === null || dp >= nextPrice) {
          throw new AppError(400, 'Discounted price must be less than regular price.');
        }
        updates.discountedPrice = roundCurrency(dp);
      }
    }

    if (req.body?.stockQuantity !== undefined) {
      const qty = Math.floor(toPositiveNumber(req.body.stockQuantity, -1));
      if (qty < 0) throw new AppError(400, 'Stock quantity must be 0 or greater.');
      updates.stockQuantity = qty;
    }

    if (req.body?.lowStockThreshold !== undefined) {
      updates.lowStockThreshold = Math.max(1, Math.floor(toPositiveNumber(req.body.lowStockThreshold, 10)));
    }

    if (req.body?.categoryId !== undefined) {
      const catObjId = assertValidObjectId(req.body.categoryId, 'categoryId');
      const category = await categories.findOne({ _id: catObjId });
      if (!category) throw new AppError(404, 'Selected category not found.');
      updates.categoryId = category._id.toString();
      updates.categoryName = category.name;
    }

    if (typeof req.body?.isFeatured === 'boolean') {
      updates.isFeatured = req.body.isFeatured;
    }

    await products.updateOne({ _id: productId }, { $set: updates });
    const updated = await products.findOne({ _id: productId });
    const [enriched] = await enrichProducts([updated]);
    return sendSuccess(res, enriched, 'Product updated successfully.');
  })
);

/**
 * DELETE /api/products/:id
 * Active Store Manager: soft-delete product so historical orders remain intact.
 */
router.delete(
  '/:id',
  verifyToken,
  verifyActiveStoreManager,
  asyncHandler(async (req, res) => {
    const productId = assertValidObjectId(req.params.id, 'product ID');
    const { products } = getCollections();

    const existing = await products.findOne({ _id: productId });
    if (!existing) throw new AppError(404, 'Product not found.');

    if (String(existing.storeId) !== req.store._id.toString()) {
      throw new AppError(403, 'Forbidden: you can only delete products belonging to your assigned store.');
    }

    await products.updateOne(
      { _id: productId },
      { $set: { isActive: false, deletedAt: new Date(), updatedAt: new Date() } }
    );

    return sendSuccess(res, { id: productId.toString() }, 'Product removed successfully.');
  })
);

export default router;
