import crypto from 'crypto';
import { env } from '../config/env.js';
import { getEffectiveUnitPrice, roundCurrency } from './validators.js';

export const ALLOWED_ORDER_STATUSES = [
  'pending',
  'confirmed',
  'processing',
  'ready-for-delivery',
  'out-for-delivery',
  'delivered',
  'cancelled',
];

export const ORDER_STATUS_TRANSITIONS = {
  pending: ['confirmed', 'processing', 'cancelled'],
  confirmed: ['processing', 'ready-for-delivery', 'cancelled'],
  processing: ['ready-for-delivery', 'out-for-delivery', 'cancelled'],
  'ready-for-delivery': ['out-for-delivery', 'delivered', 'cancelled'],
  'out-for-delivery': ['delivered'],
  delivered: [],
  cancelled: [],
};

export function generateOrderNumber() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `GB-${datePart}-${randomPart}`;
}

export function generateCheckoutGroupId() {
  return `CHK-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export function generateCodTransactionId(orderNumber) {
  return `COD-${orderNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

/**
 * Computes subtotal, product discount, delivery charge, and total on the backend
 * strictly using authoritative product documents loaded from MongoDB.
 */
export function calculateCartPricing(hydratedItems) {
  let grossSubtotal = 0;
  let productDiscount = 0;
  let subtotal = 0;
  let totalQuantity = 0;

  for (const item of hydratedItems) {
    const pricing = getEffectiveUnitPrice(item.product);
    const qty = Number(item.quantity) || 0;
    const regularLine = roundCurrency(pricing.regularPrice * qty);
    const lineTotal = roundCurrency(pricing.unitPrice * qty);
    grossSubtotal += regularLine;
    productDiscount += roundCurrency(regularLine - lineTotal);
    subtotal += lineTotal;
    totalQuantity += qty;
  }

  grossSubtotal = roundCurrency(grossSubtotal);
  productDiscount = roundCurrency(productDiscount);
  subtotal = roundCurrency(subtotal);

  const deliveryCharge =
    subtotal <= 0
      ? 0
      : subtotal >= env.freeDeliveryThreshold
        ? 0
        : roundCurrency(env.deliveryCharge);

  const totalAmount = roundCurrency(Math.max(0, subtotal + deliveryCharge));

  return {
    grossSubtotal,
    subtotal,
    discount: productDiscount,
    deliveryCharge,
    freeDeliveryThreshold: env.freeDeliveryThreshold,
    totalAmount,
    totalQuantity,
    currency: env.currency,
  };
}
