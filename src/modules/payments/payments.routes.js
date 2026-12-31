import { Router } from 'express';
import Stripe from 'stripe';
import { env } from '../../config/env.js';
import { getCollections } from '../../config/db.js';
import { verifyToken, verifyAdmin } from '../../middleware/auth.js';
import { AppError, asyncHandler, sendSuccess } from '../../middleware/errorHandler.js';
import { cleanString, roundCurrency } from '../../utils/validators.js';
import { reserveStockForItems } from '../orders/orders.routes.js';

const router = Router();

function getStripeClient() {
  if (!env.stripeSecretKey) {
    throw new AppError(500, 'Stripe is not configured on the server.');
  }
  return new Stripe(env.stripeSecretKey);
}

/**
 * Shared server-side Stripe Checkout Session verification logic (NO webhooks).
 */
async function verifyAndSyncStripeSession(sessionId, userIdStr, expectedCheckoutGroupId = '') {
  const stripe = getStripeClient();
  const { orders, payments, carts } = getCollections();

  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch (err) {
    if (err?.statusCode === 404 || err?.code === 'resource_missing') {
      throw new AppError(404, 'Stripe checkout session was not found.');
    }
    throw new AppError(502, 'Unable to verify payment with Stripe right now. Please try again.');
  }

  if (!session) {
    throw new AppError(404, 'Stripe checkout session not found.');
  }

  const meta = session.metadata || {};
  const checkoutGroupId = meta.checkoutGroupId || session.client_reference_id || expectedCheckoutGroupId;

  if (!checkoutGroupId) {
    throw new AppError(400, 'Checkout session is missing order metadata.');
  }

  if (expectedCheckoutGroupId && checkoutGroupId !== expectedCheckoutGroupId) {
    throw new AppError(400, 'Checkout session does not match the expected order.');
  }

  if (meta.customerId && String(meta.customerId) !== userIdStr) {
    throw new AppError(403, 'Forbidden: this payment session belongs to another account.');
  }

  const groupOrders = await orders.find({ checkoutGroupId }).toArray();
  if (!groupOrders.length) {
    throw new AppError(404, 'Associated order(s) not found.');
  }

  for (const ord of groupOrders) {
    if (String(ord.customerId) !== userIdStr) {
      throw new AppError(403, 'Forbidden: you do not own this order.');
    }
  }

  const expectedAmount = roundCurrency(groupOrders.reduce((s, o) => s + Number(o.totalAmount || 0), 0));
  const expectedCents = Math.round(expectedAmount * 100);
  const expectedCurrency = (groupOrders[0].currency || env.currency).toLowerCase();

  // Handle already-paid idempotently
  const allAlreadyPaid = groupOrders.every((o) => o.paymentStatus === 'paid');
  if (allAlreadyPaid) {
    const existingPayment = await payments.findOne({ checkoutGroupId });
    return {
      status: 'paid',
      alreadyProcessed: true,
      checkoutGroupId,
      transactionId: existingPayment?.transactionId || session.payment_intent || session.id,
      amount: expectedAmount,
      currency: expectedCurrency,
      orders: groupOrders.map((o) => ({ ...o, _id: o._id.toString(), id: o._id.toString() })),
    };
  }

  // Handle expired / incomplete / unpaid sessions
  if (session.payment_status !== 'paid') {
    const nextPaymentStatus = session.status === 'expired' ? 'failed' : 'pending';
    if (nextPaymentStatus === 'failed') {
      await payments.updateOne(
        { checkoutGroupId, status: { $ne: 'paid' } },
        {
          $set: {
            status: 'failed',
            gatewayResponse: { sessionId: session.id, status: session.status, paymentStatus: session.payment_status },
            updatedAt: new Date(),
          },
        }
      );
      await orders.updateMany(
        { checkoutGroupId, paymentStatus: { $ne: 'paid' } },
        { $set: { paymentStatus: 'failed', updatedAt: new Date() } }
      );
    }

    return {
      status: nextPaymentStatus,
      stripeStatus: session.status,
      stripePaymentStatus: session.payment_status,
      checkoutGroupId,
      amount: expectedAmount,
      currency: expectedCurrency,
      orders: groupOrders.map((o) => ({ ...o, _id: o._id.toString(), id: o._id.toString() })),
    };
  }

  // Strict amount & currency verification
  if (
    typeof session.amount_total === 'number' &&
    Math.abs(session.amount_total - expectedCents) > 1
  ) {
    throw new AppError(400, 'Payment verification failed: amount mismatch detected.');
  }

  if (session.currency && session.currency.toLowerCase() !== expectedCurrency) {
    throw new AppError(400, 'Payment verification failed: currency mismatch detected.');
  }

  const transactionId =
    typeof session.payment_intent === 'string' && session.payment_intent
      ? session.payment_intent
      : session.id;
  const paidAt = new Date();

  // Atomically update payment record (idempotent guard: status != 'paid')
  const paymentUpdate = await payments.updateOne(
    { checkoutGroupId, status: { $ne: 'paid' } },
    {
      $set: {
        transactionId,
        stripeSessionId: session.id,
        status: 'paid',
        paidAt,
        amount: expectedAmount,
        currency: expectedCurrency,
        gatewayResponse: {
          sessionId: session.id,
          paymentIntentId: session.payment_intent || null,
          paymentStatus: session.payment_status,
          amountTotal: session.amount_total,
          currency: session.currency,
        },
        updatedAt: paidAt,
      },
    }
  );

  // Deduct stock if not yet reserved (only on first transition to paid)
  if (paymentUpdate.modifiedCount > 0) {
    const allItems = groupOrders.flatMap((o) => (o.stockReserved ? [] : o.items || []));
    if (allItems.length > 0) {
      try {
        await reserveStockForItems(allItems);
      } catch (stockErr) {
        console.warn('[payments] Stock deduction warning after verified payment:', stockErr.message);
      }
    }
  }

  await orders.updateMany(
    { checkoutGroupId, paymentStatus: { $ne: 'paid' } },
    {
      $set: {
        paymentStatus: 'paid',
        orderStatus: 'confirmed',
        stripeSessionId: session.id,
        transactionId,
        paidAt,
        stockReserved: true,
        updatedAt: paidAt,
      },
    }
  );

  // Clear customer's cart after verified payment success
  await carts.updateOne({ userId: userIdStr }, { $set: { items: [], updatedAt: paidAt } });

  const updatedOrders = await orders.find({ checkoutGroupId }).toArray();
  return {
    status: 'paid',
    alreadyProcessed: paymentUpdate.modifiedCount === 0,
    checkoutGroupId,
    transactionId,
    paidAt,
    amount: expectedAmount,
    currency: expectedCurrency,
    orders: updatedOrders.map((o) => ({ ...o, _id: o._id.toString(), id: o._id.toString() })),
  };
}

/**
 * POST /api/payments/verify-stripe
 * Called by /success page with session_id (and optional checkoutGroupId).
 */
router.post(
  '/verify-stripe',
  verifyToken,
  asyncHandler(async (req, res) => {
    const sessionId = cleanString(req.body?.sessionId || req.body?.session_id);
    const checkoutGroupId = cleanString(req.body?.checkoutGroupId);

    if (!sessionId) {
      throw new AppError(400, 'Stripe sessionId is required for verification.');
    }

    const result = await verifyAndSyncStripeSession(
      sessionId,
      req.user._id.toString(),
      checkoutGroupId
    );

    return sendSuccess(
      res,
      result,
      result.status === 'paid'
        ? 'Payment verified successfully!'
        : `Payment status is currently "${result.status}".`
    );
  })
);

/**
 * GET /api/payments/status/:checkoutGroupId
 * Safely checks and synchronizes a pending Stripe payment status.
 */
router.get(
  '/status/:checkoutGroupId',
  verifyToken,
  asyncHandler(async (req, res) => {
    const checkoutGroupId = cleanString(req.params.checkoutGroupId);
    const { orders, payments } = getCollections();

    const groupOrders = await orders.find({ checkoutGroupId }).toArray();
    if (!groupOrders.length) throw new AppError(404, 'Order group not found.');

    const userIdStr = req.user._id.toString();
    if (groupOrders.some((o) => String(o.customerId) !== userIdStr) && req.userRole !== 'admin') {
      throw new AppError(403, 'Forbidden: you do not have access to this payment status.');
    }

    const payment = await payments.findOne({ checkoutGroupId });
    if (
      payment &&
      payment.method === 'stripe' &&
      payment.status !== 'paid' &&
      payment.stripeSessionId &&
      env.stripeSecretKey
    ) {
      const synced = await verifyAndSyncStripeSession(
        payment.stripeSessionId,
        String(groupOrders[0].customerId),
        checkoutGroupId
      );
      return sendSuccess(res, synced, 'Payment status synchronized.');
    }

    return sendSuccess(res, {
      status: payment?.status || groupOrders[0].paymentStatus,
      checkoutGroupId,
      transactionId: payment?.transactionId || null,
      amount: payment?.amount || roundCurrency(groupOrders.reduce((s, o) => s + o.totalAmount, 0)),
      currency: payment?.currency || env.currency,
      paidAt: payment?.paidAt || null,
      orders: groupOrders.map((o) => ({ ...o, _id: o._id.toString(), id: o._id.toString() })),
    });
  })
);

/**
 * POST /api/payments/retry/:checkoutGroupId
 * Allows retrying an eligible unpaid/failed Stripe order without creating duplicates.
 */
router.post(
  '/retry/:checkoutGroupId',
  verifyToken,
  asyncHandler(async (req, res) => {
    const checkoutGroupId = cleanString(req.params.checkoutGroupId);
    const { orders, payments } = getCollections();
    const userIdStr = req.user._id.toString();

    const groupOrders = await orders.find({ checkoutGroupId, customerId: userIdStr }).toArray();
    if (!groupOrders.length) throw new AppError(404, 'Order not found.');

    if (groupOrders.every((o) => o.paymentStatus === 'paid')) {
      throw new AppError(409, 'This order has already been paid.');
    }
    if (groupOrders.every((o) => o.orderStatus === 'cancelled')) {
      throw new AppError(409, 'Cancelled orders cannot be paid.');
    }

    const stripe = getStripeClient();
    const allItems = groupOrders.flatMap((o) => o.items || []);
    const totalDelivery = roundCurrency(groupOrders.reduce((s, o) => s + (o.deliveryCharge || 0), 0));
    const grandTotal = roundCurrency(groupOrders.reduce((s, o) => s + (o.totalAmount || 0), 0));

    const lineItems = allItems.map((it) => ({
      price_data: {
        currency: env.currency,
        product_data: { name: `${it.name} (${it.unit})` },
        unit_amount: Math.round(it.unitPrice * 100),
      },
      quantity: it.quantity,
    }));
    if (totalDelivery > 0) {
      lineItems.push({
        price_data: {
          currency: env.currency,
          product_data: { name: 'Delivery Charge' },
          unit_amount: Math.round(totalDelivery * 100),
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
        orderIds: groupOrders.map((o) => o._id.toString()).join(','),
        orderId: groupOrders[0]._id.toString(),
        orderNumber: groupOrders.map((o) => o.orderNumber).join(','),
        customerId: userIdStr,
        storeId: groupOrders[0].storeId || '',
        customerEmail: req.user.email || '',
        amount: String(grandTotal),
        currency: env.currency,
      },
      success_url: `${origin}/success?session_id={CHECKOUT_SESSION_ID}&checkoutGroupId=${encodeURIComponent(checkoutGroupId)}`,
      cancel_url: `${origin}/cancel?checkoutGroupId=${encodeURIComponent(checkoutGroupId)}`,
    });

    await orders.updateMany(
      { checkoutGroupId },
      { $set: { stripeSessionId: session.id, paymentStatus: 'unpaid', updatedAt: new Date() } }
    );
    await payments.updateOne(
      { checkoutGroupId },
      { $set: { stripeSessionId: session.id, status: 'pending', updatedAt: new Date() } }
    );

    return sendSuccess(res, { url: session.url, sessionId: session.id }, 'Retry checkout session created.');
  })
);

/**
 * POST /api/payments/mark-cancelled
 * Safe handler for /cancel page — never deletes cart or logs user out.
 */
router.post(
  '/mark-cancelled',
  verifyToken,
  asyncHandler(async (req, res) => {
    const checkoutGroupId = cleanString(req.body?.checkoutGroupId);
    if (!checkoutGroupId) {
      return sendSuccess(res, { cancelled: true }, 'Checkout cancelled.');
    }

    const { orders, payments } = getCollections();
    const userIdStr = req.user._id.toString();

    await payments.updateOne(
      { checkoutGroupId, customerId: userIdStr, status: { $ne: 'paid' } },
      { $set: { status: 'failed', lastCancelAt: new Date(), updatedAt: new Date() } }
    );
    await orders.updateMany(
      { checkoutGroupId, customerId: userIdStr, paymentStatus: { $ne: 'paid' } },
      { $set: { paymentStatus: 'unpaid', updatedAt: new Date() } }
    );

    return sendSuccess(
      res,
      { checkoutGroupId, cartPreserved: true },
      'Payment cancelled. Your cart has been kept intact.'
    );
  })
);

/**
 * GET /api/payments/admin/transactions
 * Admin: view all payment transactions with optional status filter.
 */
router.get(
  '/admin/transactions',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (req, res) => {
    const { payments } = getCollections();
    const filter = {};
    const statusParam = cleanString(req.query.status).toLowerCase();
    if (statusParam && statusParam !== 'all') {
      filter.status = statusParam;
    }
    const methodParam = cleanString(req.query.method).toLowerCase();
    if (methodParam && methodParam !== 'all') {
      filter.method = methodParam;
    }

    const list = await payments.find(filter).sort({ createdAt: -1 }).toArray();
    const serialized = list.map((t) => ({
      ...t,
      _id: t._id.toString(),
      id: t._id.toString(),
    }));

    return sendSuccess(res, serialized, 'Transactions retrieved successfully.');
  })
);

export default router;
