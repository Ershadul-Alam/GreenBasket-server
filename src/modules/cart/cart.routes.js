import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getCollections } from '../../config/db.js';
import { verifyToken } from '../../middleware/auth.js';
import { AppError, asyncHandler, sendSuccess } from '../../middleware/errorHandler.js';
import { assertValidObjectId, getEffectiveUnitPrice, roundCurrency } from '../../utils/validators.js';
import { calculateCartPricing } from '../../utils/pricing.js';

const router = Router();

export async function loadHydratedCart(userIdStr) {
  const { carts, products } = getCollections();
  const cart = await carts.findOne({ userId: userIdStr });
  if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) {
    return {
      items: [],
      summary: calculateCartPricing([]),
    };
  }

  const productIds = cart.items
    .map((item) => item.productId)
    .filter((id) => typeof id === 'string' && ObjectId.isValid(id))
    .map((id) => new ObjectId(id));

  const productDocs = await products
    .find({ _id: { $in: productIds }, isActive: { $ne: false } })
    .toArray();
  const productMap = new Map(productDocs.map((p) => [p._id.toString(), p]));

  const hydratedItems = [];
  const validRawItems = [];

  for (const item of cart.items) {
    const product = productMap.get(String(item.productId));
    if (!product) continue;

    const pricing = getEffectiveUnitPrice(product);
    const maxQty = Math.max(0, Number(product.stockQuantity) || 0);
    const quantity = Math.max(1, Number(item.quantity) || 1);

    hydratedItems.push({
      productId: product._id.toString(),
      storeId: product.storeId?.toString?.() ?? String(item.storeId || ''),
      storeName: product.storeName || 'GreenBasket Store',
      name: product.name,
      image: product.image || (Array.isArray(product.images) ? product.images[0] : ''),
      unit: product.unit || 'pcs',
      regularPrice: pricing.regularPrice,
      discountedPrice: pricing.discountedPrice,
      unitPrice: pricing.unitPrice,
      hasDiscount: pricing.hasDiscount,
      discountPercent: pricing.discountPercent,
      stockQuantity: maxQty,
      inStock: maxQty > 0,
      hasSufficientStock: quantity <= maxQty,
      quantity,
      lineTotal: roundCurrency(pricing.unitPrice * quantity),
      product,
    });

    validRawItems.push({
      productId: product._id.toString(),
      storeId: product.storeId?.toString?.() ?? String(item.storeId || ''),
      quantity,
    });
  }

  if (validRawItems.length !== cart.items.length) {
    await carts.updateOne(
      { userId: userIdStr },
      { $set: { items: validRawItems, updatedAt: new Date() } }
    );
  }

  const summary = calculateCartPricing(hydratedItems);
  const publicItems = hydratedItems.map(({ product: _p, ...rest }) => rest);

  return { items: publicItems, summary };
}

/**
 * GET /api/cart
 */
router.get(
  '/',
  verifyToken,
  asyncHandler(async (req, res) => {
    const data = await loadHydratedCart(req.user._id.toString());
    return sendSuccess(res, data, 'Cart retrieved successfully.');
  })
);

/**
 * POST /api/cart/items
 * Add a product to the authenticated user's cart (or increment quantity).
 */
router.post(
  '/items',
  verifyToken,
  asyncHandler(async (req, res) => {
    const productObjId = assertValidObjectId(req.body?.productId, 'productId');
    const addQty = Math.max(1, Math.floor(Number(req.body?.quantity) || 1));

    const { carts, products } = getCollections();
    const product = await products.findOne({ _id: productObjId, isActive: { $ne: false } });
    if (!product) throw new AppError(404, 'Product not found or unavailable.');

    const availableStock = Math.max(0, Number(product.stockQuantity) || 0);
    if (availableStock <= 0) {
      throw new AppError(409, 'This product is currently out of stock.');
    }

    const userIdStr = req.user._id.toString();
    const productIdStr = product._id.toString();
    const storeIdStr = String(product.storeId);

    const existingCart = await carts.findOne({ userId: userIdStr });
    const items = Array.isArray(existingCart?.items) ? [...existingCart.items] : [];
    const idx = items.findIndex((i) => String(i.productId) === productIdStr);

    const nextQty = idx >= 0 ? items[idx].quantity + addQty : addQty;
    if (nextQty > availableStock) {
      throw new AppError(
        409,
        `Only ${availableStock} ${product.unit || 'unit(s)'} available in stock.`
      );
    }

    if (idx >= 0) {
      items[idx] = { productId: productIdStr, storeId: storeIdStr, quantity: nextQty };
    } else {
      items.push({ productId: productIdStr, storeId: storeIdStr, quantity: nextQty });
    }

    await carts.updateOne(
      { userId: userIdStr },
      {
        $set: { items, updatedAt: new Date() },
        $setOnInsert: { userId: userIdStr, createdAt: new Date() },
      },
      { upsert: true }
    );

    const data = await loadHydratedCart(userIdStr);
    return sendSuccess(res, data, `${product.name} added to your cart.`, 200);
  })
);

/**
 * PATCH /api/cart/items/:productId
 * Update quantity of a specific cart item (respecting stock).
 */
router.patch(
  '/items/:productId',
  verifyToken,
  asyncHandler(async (req, res) => {
    const productObjId = assertValidObjectId(req.params.productId, 'productId');
    const quantity = Math.floor(Number(req.body?.quantity));
    if (!Number.isFinite(quantity)) {
      throw new AppError(400, 'A valid numeric quantity is required.');
    }

    const { carts, products } = getCollections();
    const userIdStr = req.user._id.toString();
    const productIdStr = productObjId.toString();

    const cart = await carts.findOne({ userId: userIdStr });
    if (!cart || !Array.isArray(cart.items)) {
      throw new AppError(404, 'Cart not found.');
    }

    if (quantity <= 0) {
      const nextItems = cart.items.filter((i) => String(i.productId) !== productIdStr);
      await carts.updateOne(
        { userId: userIdStr },
        { $set: { items: nextItems, updatedAt: new Date() } }
      );
      const data = await loadHydratedCart(userIdStr);
      return sendSuccess(res, data, 'Item removed from cart.');
    }

    const product = await products.findOne({ _id: productObjId, isActive: { $ne: false } });
    if (!product) throw new AppError(404, 'Product is no longer available.');

    const availableStock = Math.max(0, Number(product.stockQuantity) || 0);
    if (quantity > availableStock) {
      throw new AppError(
        409,
        `Only ${availableStock} ${product.unit || 'unit(s)'} available in stock.`
      );
    }

    const nextItems = cart.items.map((i) =>
      String(i.productId) === productIdStr ? { ...i, quantity } : i
    );

    await carts.updateOne(
      { userId: userIdStr },
      { $set: { items: nextItems, updatedAt: new Date() } }
    );

    const data = await loadHydratedCart(userIdStr);
    return sendSuccess(res, data, 'Cart quantity updated.');
  })
);

/**
 * DELETE /api/cart/items/:productId
 */
router.delete(
  '/items/:productId',
  verifyToken,
  asyncHandler(async (req, res) => {
    const productIdStr = req.params.productId;
    const { carts } = getCollections();
    const userIdStr = req.user._id.toString();

    await carts.updateOne(
      { userId: userIdStr },
      {
        $pull: { items: { productId: productIdStr } },
        $set: { updatedAt: new Date() },
      }
    );

    const data = await loadHydratedCart(userIdStr);
    return sendSuccess(res, data, 'Item removed from cart.');
  })
);

/**
 * DELETE /api/cart
 */
router.delete(
  '/',
  verifyToken,
  asyncHandler(async (req, res) => {
    const { carts } = getCollections();
    const userIdStr = req.user._id.toString();
    await carts.updateOne(
      { userId: userIdStr },
      { $set: { items: [], updatedAt: new Date() } },
      { upsert: true }
    );
    return sendSuccess(res, { items: [], summary: calculateCartPricing([]) }, 'Cart cleared.');
  })
);

export default router;
