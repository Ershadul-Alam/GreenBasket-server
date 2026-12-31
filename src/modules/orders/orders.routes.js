import { Router } from 'express';
import { ObjectId } from 'mongodb';
import Stripe from 'stripe';
import { env } from '../../config/env.js';
import { getCollections } from '../../config/db.js';
import {
  verifyToken,
  verifyAdmin,
  verifyActiveStoreManager,
  normalizeRole,
} from '../../middleware/auth.js';
import { checkoutRateLimit } from '../../middleware/rateLimit.js';
import { AppError, asyncHandler, sendSuccess } from '../../middleware/errorHandler.js';
import { assertValidObjectId, cleanString, roundCurrency } from '../../utils/validators.js';
import {
  ALLOWED_ORDER_STATUSES,
  ORDER_STATUS_TRANSITIONS,
  generateCheckoutGroupId,
  generateCodTransactionId,
  generateOrderNumber,
} from '../../utils/pricing.js';
import { loadHydratedCart } from '../cart/cart.routes.js';

const router = Router();

function serializeOrder(order) {
  if (!order) return null;
  return {
    ...order,
    _id: order._id?.toString?.() ?? order._id,
    id: order._id?.toString?.() ?? order.id,
    customerId: order.customerId?.toString?.() ?? order.customerId,
    storeId: order.storeId?.toString?.() ?? order.storeId,
  };
}

/**
 * Safely deduct stock for a list of order items, rolling back if any item lacks stock.
 */
export async function reserveStockForItems(items) {
  const { products } = getCollections();
  const deducted = [];

  for (const item of items) {
    const productObjId = new ObjectId(item.productId);
    const result = await products.updateOne(
      {
        _id: productObjId,
        isActive: { $ne: false },
        stockQuantity: { $gte: item.quantity },
      },
      {
        $inc: { stockQuantity: -item.quantity },
        $set: { updatedAt: new Date() },
      }
    );

    if (result.modifiedCount === 0) {
      // Rollback any already-deducted items
      for (const prev of deducted) {
        await products.updateOne(
          { _id: prev.productObjId },
          { $inc: { stockQuantity: prev.quantity } }
        );
      }
      throw new AppError(
        409,
        `Insufficient stock for "${item.name}". Please update your cart and try again.`
      );
    }
    deducted.push({ productObjId, quantity: item.quantity });
  }
}

export async function restoreStockForItems(items) {
  const { products } = getCollections();
  for (const item of items) {
    if (!ObjectId.isValid(item.productId)) continue;
    await products.updateOne(
      { _id: new ObjectId(item.productId) },
      { $inc: { stockQuantity: Number(item.quantity) || 0 }, $set: { updatedAt: new Date() } }
    );
  }
}

/**
 * POST /api/orders/checkout-summary
 * Returns backend-calculated pricing breakdown from MongoDB cart.
 */
router.post(
  '/checkout-summary',
  verifyToken,
  asyncHandler(async (req, res) => {
    const cart = await loadHydratedCart(req.user._id.toString());
    if (cart.items.length === 0) {
      throw new AppError(400, 'Your cart is empty.');
    }
    return sendSuccess(res, cart, 'Checkout summary calculated.');
  })
);

/**
 * POST /api/orders/checkout
 * Creates per-store orders using authoritative backend pricing.
 * Supports paymentMethod: "cod" | "stripe" (Stripe uses Checkout Session without webhooks).
 */
router.post(
  '/checkout',
  verifyToken,
  checkoutRateLimit,
  asyncHandler(async (req, res) => {
    const userIdStr = req.user._id.toString();
    const paymentMethod = cleanString(req.body?.paymentMethod).toLowerCase();

    if (!['cod', 'stripe'].includes(paymentMethod)) {
      throw new AppError(400, 'Payment method must be "cod" or "stripe".');
    }

    const customerName = cleanString(req.body?.deliveryInfo?.customerName || req.body?.customerName);
    const contactNumber = cleanString(req.body?.deliveryInfo?.contactNumber || req.body?.contactNumber);
    const deliveryAddress = cleanString(req.body?.deliveryInfo?.deliveryAddress || req.body?.deliveryAddress);

    if (customerName.length < 2) {
      throw new AppError(400, 'Customer name is required for delivery.');
    }
    if (contactNumber.length < 7) {
      throw new AppError(400, 'A valid contact number is required for delivery.');
    }
    if (deliveryAddress.length < 8) {
      throw new AppError(400, 'A complete delivery address is required.');
    }

    if (paymentMethod === 'stripe' && !env.stripeSecretKey) {
      throw new AppError(500, 'Stripe payment gateway is not configured on the server.');
    }

    const cart = await loadHydratedCart(userIdStr);
    if (cart.items.length === 0) {
      throw new AppError(400, 'Your cart is empty. Add products before checking out.');
    }

    // Verify stock for every item
    for (const item of cart.items) {
      if (!item.inStock || !item.hasSufficientStock) {
        throw new AppError(
          409,
          `"${item.name}" has only ${item.stockQuantity} ${item.unit} available in stock.`
        );
      }
    }

    const { orders, payments, carts } = getCollections();
    const checkoutGroupId = generateCheckoutGroupId();
    const now = new Date();

    // Group items by storeId so each Store Manager receives only their own store's orders
    const itemsByStore = new Map();
    for (const item of cart.items) {
      const key = item.storeId || 'default';
      if (!itemsByStore.has(key)) {
        itemsByStore.set(key, {
          storeId: item.storeId,
          storeName: item.storeName,
          items: [],
        });
      }
      itemsByStore.get(key).items.push(item);
    }

    const storeGroups = [...itemsByStore.values()];
    const totalDeliveryCharge = cart.summary.deliveryCharge;
    const deliveryPerOrder =
      storeGroups.length > 0 ? roundCurrency(totalDeliveryCharge / storeGroups.length) : 0;

    // For COD, reserve stock immediately
    if (paymentMethod === 'cod') {
      await reserveStockForItems(cart.items);
    }

    const createdOrders = [];
    let remainingDelivery = totalDeliveryCharge;

    try {
      for (let i = 0; i < storeGroups.length; i++) {
        const group = storeGroups[i];
        const grossSubtotal = roundCurrency(
          group.items.reduce((sum, it) => sum + it.regularPrice * it.quantity, 0)
        );
        const subtotal = roundCurrency(group.items.reduce((sum, it) => sum + it.lineTotal, 0));
        const discount = roundCurrency(grossSubtotal - subtotal);
        const deliveryCharge =
          i === storeGroups.length - 1 ? roundCurrency(remainingDelivery) : deliveryPerOrder;
        remainingDelivery = roundCurrency(remainingDelivery - deliveryCharge);
        const totalAmount = roundCurrency(subtotal + deliveryCharge);
        const orderNumber = generateOrderNumber();

        const orderDoc = {
          orderNumber,
          checkoutGroupId,
          customerId: userIdStr,
          customerName: req.user.name || customerName,
          customerEmail: req.user.email || '',
          storeId: group.storeId,
          storeName: group.storeName,
          items: group.items.map((it) => ({
            productId: it.productId,
            name: it.name,
            image: it.image,
            unit: it.unit,
            regularPrice: it.regularPrice,
            unitPrice: it.unitPrice,
            quantity: it.quantity,
            lineTotal: it.lineTotal,
          })),
          grossSubtotal,
          subtotal,
          discount,
          deliveryCharge,
          totalAmount,
          currency: env.currency,
          deliveryInfo: { customerName, contactNumber, deliveryAddress },
          paymentMethod,
          orderStatus: 'pending',
          paymentStatus: 'unpaid',
          stripeSessionId: null,
          stockReserved: paymentMethod === 'cod',
          createdAt: now,
          updatedAt: now,
        };

        const insertRes = await orders.insertOne(orderDoc);
        createdOrders.push({ ...orderDoc, _id: insertRes.insertedId });
      }
    } catch (err) {
      if (paymentMethod === 'cod') {
        await restoreStockForItems(cart.items);
      }
      throw err;
    }

    const orderIds = createdOrders.map((o) => o._id.toString());
    const orderNumbers = createdOrders.map((o) => o.orderNumber);
    const grandTotal = roundCurrency(createdOrders.reduce((s, o) => s + o.totalAmount, 0));

    // Cash on Delivery Flow
    if (paymentMethod === 'cod') {
      const paymentDoc = {
        orderId: orderIds[0],
        orderIds,
        checkoutGroupId,
        orderNumber: orderNumbers.join(', '),
        customerId: userIdStr,
        customerName: req.user.name || customerName,
        customerEmail: req.user.email || '',
        storeId: createdOrders.length === 1 ? createdOrders[0].storeId : 'multi-store',
        transactionId: generateCodTransactionId(createdOrders[0].orderNumber),
        amount: grandTotal,
        currency: env.currency,
        method: 'cod',
        status: 'pending',
        paidAt: null,
        gatewayResponse: { note: 'Cash on Delivery - payment collected upon delivery.' },
        createdAt: now,
        updatedAt: now,
      };
      await payments.insertOne(paymentDoc);

      // Clear customer cart immediately after confirmed COD order placement
      await carts.updateOne({ userId: userIdStr }, { $set: { items: [], updatedAt: now } });

      return sendSuccess(
        res,
        {
          paymentMethod: 'cod',
          checkoutGroupId,
          orders: createdOrders.map(serializeOrder),
          totalAmount: grandTotal,
        },
        'Order placed successfully with Cash on Delivery!',
        201
      );
    }

    // Stripe Checkout Session Flow (NO webhooks)
    const stripe = new Stripe(env.stripeSecretKey);
    const lineItems = cart.items.map((item) => ({
      price_data: {
        currency: env.currency,
        product_data: {
          name: `${item.name} (${item.unit})`,
          description: `Sold by ${item.storeName}`,
          ...(item.image && /^https?:\/\//i.test(item.image) ? { images: [item.image] } : {}),
        },
        unit_amount: Math.round(item.unitPrice * 100),
      },
      quantity: item.quantity,
    }));

    if (totalDeliveryCharge > 0) {
      lineItems.push({
        price_data: {
          currency: env.currency,
          product_data: {
            name: 'Delivery Charge',
            description: `Free delivery on orders over $${env.freeDeliveryThreshold}`,
          },
          unit_amount: Math.round(totalDeliveryCharge * 100),
        },
        quantity: 1,
      });
    }

    const origin = env.baseUri;
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer_email: req.user.email || undefined,
      client_reference_id: checkoutGroupId,
      line_items: lineItems,
      metadata: {
        checkoutGroupId,
        orderIds: orderIds.join(','),
        orderId: orderIds[0],
        orderNumber: orderNumbers.join(','),
        customerId: userIdStr,
        storeId: createdOrders[0].storeId || '',
        customerEmail: req.user.email || '',
        amount: String(grandTotal),
        currency: env.currency,
      },
      success_url: `${origin}/success?session_id={CHECKOUT_SESSION_ID}&checkoutGroupId=${encodeURIComponent(checkoutGroupId)}`,
      cancel_url: `${origin}/cancel?checkoutGroupId=${encodeURIComponent(checkoutGroupId)}`,
    });

    await orders.updateMany(
      { checkoutGroupId },
      { $set: { stripeSessionId: session.id, updatedAt: new Date() } }
    );

    await payments.insertOne({
      orderId: orderIds[0],
      orderIds,
      checkoutGroupId,
      orderNumber: orderNumbers.join(', '),
      customerId: userIdStr,
      customerName: req.user.name || customerName,
      customerEmail: req.user.email || '',
      storeId: createdOrders.length === 1 ? createdOrders[0].storeId : 'multi-store',
      stripeSessionId: session.id,
      transactionId: `STRIPE-PENDING-${session.id}`,
      amount: grandTotal,
      currency: env.currency,
      method: 'stripe',
      status: 'pending',
      paidAt: null,
      gatewayResponse: { sessionId: session.id, status: session.status },
      createdAt: now,
      updatedAt: now,
    });

    // Note: Do NOT clear the cart yet for Stripe — cart is cleared only after verified payment success!
    return sendSuccess(
      res,
      {
        paymentMethod: 'stripe',
        checkoutGroupId,
        sessionId: session.id,
        url: session.url,
        orders: createdOrders.map(serializeOrder),
        totalAmount: grandTotal,
      },
      'Stripe checkout session created.',
      201
    );
  })
);

/**
 * GET /api/orders/my-orders
 * Customer: list own orders.
 */
router.get(
  '/my-orders',
  verifyToken,
  asyncHandler(async (req, res) => {
    const { orders } = getCollections();
    const list = await orders
      .find({ customerId: req.user._id.toString() })
      .sort({ createdAt: -1 })
      .toArray();
    return sendSuccess(res, list.map(serializeOrder), 'Orders retrieved successfully.');
  })
);

/**
 * GET /api/orders/manager/store-orders
 * Active Store Manager: strictly scoped to their assigned store's orders.
 */
router.get(
  '/manager/store-orders',
  verifyToken,
  verifyActiveStoreManager,
  asyncHandler(async (req, res) => {
    const { orders } = getCollections();
    const filter = { storeId: req.store._id.toString() };
    const statusParam = cleanString(req.query.status).toLowerCase();
    if (statusParam && statusParam !== 'all' && ALLOWED_ORDER_STATUSES.includes(statusParam)) {
      filter.orderStatus = statusParam;
    }

    const list = await orders.find(filter).sort({ createdAt: -1 }).toArray();
    return sendSuccess(res, list.map(serializeOrder), 'Store orders retrieved.');
  })
);

/**
 * GET /api/orders/admin/all
 * Admin: monitor all orders platform-wide.
 */
router.get(
  '/admin/all',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const { orders } = getCollections();
    const filter = {};
    const statusParam = cleanString(req.query.status).toLowerCase();
    if (statusParam && statusParam !== 'all') filter.orderStatus = statusParam;
    const payStatus = cleanString(req.query.paymentStatus).toLowerCase();
    if (payStatus && payStatus !== 'all') filter.paymentStatus = payStatus;
    if (req.query.storeId && req.query.storeId !== 'all') {
      filter.storeId = cleanString(req.query.storeId);
    }

    const list = await orders.find(filter).sort({ createdAt: -1 }).toArray();
    return sendSuccess(res, list.map(serializeOrder), 'All orders retrieved.');
  })
);

/**
 * GET /api/orders/:id
 * Owner customer, assigned Store Manager, or Admin.
 */
router.get(
  '/:id',
  verifyToken,
  asyncHandler(async (req, res) => {
    const orderId = assertValidObjectId(req.params.id, 'order ID');
    const { orders, payments } = getCollections();
    const order = await orders.findOne({ _id: orderId });
    if (!order) throw new AppError(404, 'Order not found.');

    const role = normalizeRole(req.user.role);
    const userIdStr = req.user._id.toString();

    if (role === 'customer' && String(order.customerId) !== userIdStr) {
      throw new AppError(403, 'Forbidden: you can only view your own orders.');
    }
    if (role === 'storeManager' && String(order.storeId) !== String(req.user.storeId)) {
      throw new AppError(403, 'Forbidden: this order belongs to another store.');
    }

    const payment = await payments.findOne({
      $or: [{ checkoutGroupId: order.checkoutGroupId }, { orderId: order._id.toString() }],
    });

    return sendSuccess(
      res,
      {
        order: serializeOrder(order),
        payment: payment
          ? {
              ...payment,
              _id: payment._id.toString(),
              id: payment._id.toString(),
            }
          : null,
      },
      'Order details retrieved.'
    );
  })
);

/**
 * PATCH /api/orders/:id/cancel
 * Customer: cancel an eligible order (pending / confirmed before dispatch) and restore stock.
 */
router.patch(
  '/:id/cancel',
  verifyToken,
  asyncHandler(async (req, res) => {
    const orderId = assertValidObjectId(req.params.id, 'order ID');
    const { orders } = getCollections();
    const order = await orders.findOne({ _id: orderId });
    if (!order) throw new AppError(404, 'Order not found.');

    if (String(order.customerId) !== req.user._id.toString()) {
      throw new AppError(403, 'Forbidden: you can only cancel your own orders.');
    }

    if (!['pending', 'confirmed'].includes(order.orderStatus)) {
      throw new AppError(
        409,
        `Orders with status "${order.orderStatus}" can no longer be cancelled.`
      );
    }

    const result = await orders.updateOne(
      { _id: orderId, orderStatus: { $in: ['pending', 'confirmed'] } },
      { $set: { orderStatus: 'cancelled', cancelledAt: new Date(), updatedAt: new Date() } }
    );

    if (result.modifiedCount > 0 && order.stockReserved) {
      await restoreStockForItems(order.items || []);
      await orders.updateOne({ _id: orderId }, { $set: { stockReserved: false } });
    }

    const updated = await orders.findOne({ _id: orderId });
    return sendSuccess(res, serializeOrder(updated), 'Order cancelled successfully.');
  })
);

/**
 * PATCH /api/orders/:id/status
 * Active Store Manager: update order status for their assigned store using valid transitions.
 */
router.patch(
  '/:id/status',
  verifyToken,
  verifyActiveStoreManager,
  asyncHandler(async (req, res) => {
    const orderId = assertValidObjectId(req.params.id, 'order ID');
    const nextStatus = cleanString(req.body?.orderStatus || req.body?.status).toLowerCase();

    if (!ALLOWED_ORDER_STATUSES.includes(nextStatus)) {
      throw new AppError(400, `Invalid order status: "${nextStatus}".`);
    }

    const { orders, payments } = getCollections();
    const order = await orders.findOne({ _id: orderId });
    if (!order) throw new AppError(404, 'Order not found.');

    if (String(order.storeId) !== req.store._id.toString()) {
      throw new AppError(403, 'Forbidden: you can only manage orders for your assigned store.');
    }

    if (order.orderStatus === nextStatus) {
      return sendSuccess(res, serializeOrder(order), 'Order status unchanged.');
    }

    const allowedNext = ORDER_STATUS_TRANSITIONS[order.orderStatus] || [];
    if (!allowedNext.includes(nextStatus)) {
      throw new AppError(
        409,
        `Cannot transition order from "${order.orderStatus}" to "${nextStatus}".`
      );
    }

    const updates = { orderStatus: nextStatus, updatedAt: new Date() };
    if (nextStatus === 'delivered' && order.paymentMethod === 'cod' && order.paymentStatus !== 'paid') {
      updates.paymentStatus = 'paid';
      updates.paidAt = new Date();
      await payments.updateOne(
        { checkoutGroupId: order.checkoutGroupId, method: 'cod' },
        { $set: { status: 'paid', paidAt: new Date(), updatedAt: new Date() } }
      );
    }

    await orders.updateOne({ _id: orderId }, { $set: updates });

    if (nextStatus === 'cancelled' && order.stockReserved) {
      await restoreStockForItems(order.items || []);
      await orders.updateOne({ _id: orderId }, { $set: { stockReserved: false } });
    }

    const updated = await orders.findOne({ _id: orderId });
    return sendSuccess(res, serializeOrder(updated), `Order status updated to "${nextStatus}".`);
  })
);

export default router;
