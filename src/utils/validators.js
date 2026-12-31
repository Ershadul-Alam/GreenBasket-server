import { ObjectId } from 'mongodb';
import { AppError } from '../middleware/errorHandler.js';

export function assertValidObjectId(id, label = 'ID') {
  if (typeof id !== 'string' || !ObjectId.isValid(id)) {
    throw new AppError(400, `A valid ${label} is required.`);
  }
  return new ObjectId(id);
}

export function cleanString(val, fallback = '') {
  if (typeof val !== 'string') return fallback;
  return val.trim();
}

export function toPositiveNumber(val, fallback = null) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return num;
}

export function roundCurrency(amount) {
  return Math.round((Number(amount) + Number.EPSILON) * 100) / 100;
}

export function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function getStockStatus(stockQuantity, lowStockThreshold = 10) {
  const qty = Number(stockQuantity) || 0;
  const threshold = Number(lowStockThreshold) || 10;
  if (qty <= 0) return 'out-of-stock';
  if (qty <= threshold) return 'low-stock';
  return 'in-stock';
}

export function getEffectiveUnitPrice(product) {
  const regularPrice = roundCurrency(Number(product.price) || 0);
  const rawDiscount = product.discountedPrice;
  const hasDiscount =
    rawDiscount !== null &&
    rawDiscount !== undefined &&
    rawDiscount !== '' &&
    Number.isFinite(Number(rawDiscount)) &&
    Number(rawDiscount) > 0 &&
    Number(rawDiscount) < regularPrice;

  const discountedPrice = hasDiscount ? roundCurrency(Number(rawDiscount)) : null;
  const unitPrice = hasDiscount ? discountedPrice : regularPrice;
  const discountAmount = hasDiscount ? roundCurrency(regularPrice - discountedPrice) : 0;
  const discountPercent = hasDiscount
    ? Math.round(((regularPrice - discountedPrice) / regularPrice) * 100)
    : 0;

  return {
    regularPrice,
    discountedPrice,
    unitPrice,
    discountAmount,
    discountPercent,
    hasDiscount,
  };
}

export function serializeProduct(product, extra = {}) {
  if (!product) return null;
  const pricing = getEffectiveUnitPrice(product);
  const lowStockThreshold = Number(product.lowStockThreshold) || 10;
  const stockQuantity = Math.max(0, Number(product.stockQuantity) || 0);
  const images = Array.isArray(product.images)
    ? product.images.filter(Boolean)
    : product.image
      ? [product.image]
      : [];

  return {
    ...product,
    _id: product._id?.toString?.() ?? product._id,
    id: product._id?.toString?.() ?? product.id,
    categoryId: product.categoryId?.toString?.() ?? product.categoryId ?? null,
    storeId: product.storeId?.toString?.() ?? product.storeId ?? null,
    managerId: product.managerId?.toString?.() ?? product.managerId ?? null,
    image: images[0] || product.image || '',
    images,
    price: pricing.regularPrice,
    discountedPrice: pricing.discountedPrice,
    effectivePrice: pricing.unitPrice,
    discountPercent: pricing.discountPercent,
    hasDiscount: pricing.hasDiscount,
    stockQuantity,
    lowStockThreshold,
    stockStatus: getStockStatus(stockQuantity, lowStockThreshold),
    availability: getStockStatus(stockQuantity, lowStockThreshold),
    isFeatured: Boolean(product.isFeatured),
    isActive: product.isActive !== false,
    ...extra,
  };
}
