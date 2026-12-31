import { Router } from 'express';
import { getCollections } from '../../config/db.js';
import { verifyToken, sanitizeUser, normalizeRole } from '../../middleware/auth.js';
import { AppError, asyncHandler, sendSuccess } from '../../middleware/errorHandler.js';
import { cleanString } from '../../utils/validators.js';

const router = Router();

/**
 * GET /api/auth/me
 * Returns the authenticated user's profile and assigned store (if Store Manager).
 */
router.get(
  '/me',
  verifyToken,
  asyncHandler(async (req, res) => {
    const { stores } = getCollections();
    const user = sanitizeUser(req.user);
    let store = null;

    if (user.role === 'storeManager') {
      const { ObjectId } = await import('mongodb');
      if (user.storeId && ObjectId.isValid(user.storeId)) {
        store = await stores.findOne({ _id: new ObjectId(user.storeId) });
      }
      if (!store) {
        store = await stores.findOne({
          $or: [{ managerId: req.user._id }, { managerId: user.id }],
        });
      }
      if (store) {
        store = {
          ...store,
          _id: store._id.toString(),
          id: store._id.toString(),
          managerId: store.managerId?.toString?.() ?? store.managerId,
        };
      }
    }

    return sendSuccess(res, { user, store }, 'Authenticated user profile retrieved.');
  })
);

/**
 * POST /api/auth/setup-role
 * Called immediately after registration to safely finalize role selection
 * (customer or storeManager ONLY — never admin).
 * If storeManager is selected, creates their assigned store safely.
 */
router.post(
  '/setup-role',
  verifyToken,
  asyncHandler(async (req, res) => {
    const { users, stores } = getCollections();
    const requestedRole = cleanString(req.body?.role).toLowerCase();

    if (requestedRole === 'admin') {
      throw new AppError(403, 'Cannot self-assign the admin role.');
    }

    const currentRole = normalizeRole(req.user.role);
    if (currentRole === 'admin') {
      return sendSuccess(res, { user: sanitizeUser(req.user) }, 'Admin role preserved.');
    }

    const isManager =
      requestedRole === 'storemanager' ||
      requestedRole === 'store_manager' ||
      requestedRole === 'manager';

    if (!isManager) {
      await users.updateOne(
        { _id: req.user._id },
        {
          $set: {
            role: 'customer',
            isActive: true,
            updatedAt: new Date(),
          },
        }
      );
      const updated = await users.findOne({ _id: req.user._id });
      return sendSuccess(res, { user: sanitizeUser(updated), store: null }, 'Customer account initialized.');
    }

    // Store Manager setup: check if store already exists for this manager
    const userIdStr = req.user._id.toString();
    let store = await stores.findOne({
      $or: [{ managerId: req.user._id }, { managerId: userIdStr }],
    });

    if (!store) {
      const storeName =
        cleanString(req.body?.storeName) || `${req.user.name || 'GreenBasket'}'s Market`;
      const now = new Date();
      const storeDoc = {
        name: storeName,
        description:
          cleanString(req.body?.storeDescription) ||
          'Fresh local groceries, pantry essentials, and daily farm produce.',
        logo: cleanString(req.body?.storeLogo) || '',
        address: cleanString(req.body?.storeAddress) || cleanString(req.body?.address) || 'Address pending update',
        contactNumber: cleanString(req.body?.storeContact) || cleanString(req.body?.phone) || '',
        managerId: userIdStr,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      };
      const result = await stores.insertOne(storeDoc);
      store = { ...storeDoc, _id: result.insertedId };
    }

    await users.updateOne(
      { _id: req.user._id },
      {
        $set: {
          role: 'storeManager',
          storeId: store._id.toString(),
          isActive: req.user.isActive !== false,
          updatedAt: new Date(),
        },
      }
    );

    const updatedUser = await users.findOne({ _id: req.user._id });
    return sendSuccess(
      res,
      {
        user: sanitizeUser(updatedUser),
        store: { ...store, _id: store._id.toString(), id: store._id.toString() },
      },
      'Store Manager account initialized.',
      201
    );
  })
);

/**
 * POST /api/auth/request-password-reset
 * Provides a clear, safe password reset request response.
 */
router.post(
  '/request-password-reset',
  asyncHandler(async (req, res) => {
    const email = cleanString(req.body?.email).toLowerCase();
    if (!email || !email.includes('@')) {
      throw new AppError(400, 'Please provide a valid email address.');
    }

    return sendSuccess(
      res,
      { email },
      'If an account exists for that email, a password reset link has been prepared.'
    );
  })
);

export default router;
