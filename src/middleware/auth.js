import { ObjectId } from 'mongodb';
import { getCollections } from '../config/db.js';
import { AppError } from './errorHandler.js';

export function normalizeRole(role) {
  if (!role) return 'customer';
  const lower = String(role).toLowerCase();
  if (lower === 'admin') return 'admin';
  if (lower === 'storemanager' || lower === 'store_manager' || lower === 'manager') {
    return 'storeManager';
  }
  return 'customer';
}

export function sanitizeUser(user) {
  if (!user) return null;
  const { password, ...safe } = user;
  return {
    ...safe,
    _id: safe._id?.toString?.() ?? safe._id,
    id: safe._id?.toString?.() ?? safe.id,
    role: normalizeRole(safe.role),
    isActive: safe.isActive !== false,
    storeId: safe.storeId ? safe.storeId.toString() : null,
  };
}

function extractBearerToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') return null;
  const [scheme, token] = authHeader.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
  return token.trim();
}

async function resolveUserFromSession(token) {
  const { sessions, users } = getCollections();
  const session = await sessions.findOne({ token });
  if (!session) return null;

  if (session.expiresAt && new Date(session.expiresAt) < new Date()) {
    return null;
  }

  const userId = session.userId;
  const query = ObjectId.isValid(userId)
    ? { $or: [{ _id: new ObjectId(userId) }, { _id: String(userId) }] }
    : { _id: userId };

  const user = await users.findOne(query);
  if (!user) return null;

  return { user, session };
}

/**
 * Verifies the BetterAuth session token stored in MongoDB.
 * Reuses the existing session token verification design.
 */
export async function verifyToken(req, _res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return next(new AppError(401, 'Unauthorized: authentication token is required.'));
    }

    const resolved = await resolveUserFromSession(token);
    if (!resolved) {
      return next(new AppError(401, 'Unauthorized: invalid or expired session token.'));
    }

    req.user = resolved.user;
    req.userRole = normalizeRole(resolved.user.role);
    req.session = resolved.session;
    return next();
  } catch (err) {
    return next(err);
  }
}

export async function optionalAuth(req, _res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) return next();

    const resolved = await resolveUserFromSession(token);
    if (resolved) {
      req.user = resolved.user;
      req.userRole = normalizeRole(resolved.user.role);
      req.session = resolved.session;
    }
    return next();
  } catch (_err) {
    return next();
  }
}

export function verifyRole(...allowedRoles) {
  const normalizedAllowed = allowedRoles.map(normalizeRole);
  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'Unauthorized: authentication required.'));
    }
    const userRole = normalizeRole(req.user.role);
    if (!normalizedAllowed.includes(userRole)) {
      return next(new AppError(403, 'Forbidden: insufficient permissions.'));
    }
    return next();
  };
}

export const verifyAdmin = verifyRole('admin');
export const verifyStoreManager = verifyRole('storeManager');
export const verifyCustomer = verifyRole('customer');

/**
 * Ensures the authenticated user is an ACTIVE Store Manager with an assigned store.
 * Deactivated managers cannot manage stores, products, or orders.
 */
export async function verifyActiveStoreManager(req, _res, next) {
  try {
    if (!req.user) {
      return next(new AppError(401, 'Unauthorized: authentication required.'));
    }
    if (normalizeRole(req.user.role) !== 'storeManager') {
      return next(new AppError(403, 'Forbidden: Store Manager access required.'));
    }
    if (req.user.isActive === false) {
      return next(
        new AppError(
          403,
          'Your Store Manager account is currently deactivated. Please contact an administrator.'
        )
      );
    }

    const { stores, users } = getCollections();
    const userIdStr = req.user._id.toString();

    let store = null;
    if (req.user.storeId && ObjectId.isValid(req.user.storeId)) {
      store = await stores.findOne({ _id: new ObjectId(req.user.storeId) });
    }
    if (!store) {
      store = await stores.findOne({
        $or: [{ managerId: req.user._id }, { managerId: userIdStr }],
      });
      if (store) {
        await users.updateOne(
          { _id: req.user._id },
          { $set: { storeId: store._id.toString(), updatedAt: new Date() } }
        );
        req.user.storeId = store._id.toString();
      }
    }

    if (!store) {
      return next(
        new AppError(403, 'No store is currently assigned to your Store Manager account.')
      );
    }

    req.store = store;
    return next();
  } catch (err) {
    return next(err);
  }
}
