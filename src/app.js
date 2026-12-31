import express from 'express';
import cors from 'cors';
import { env } from './config/env.js';
import { connectDatabase, getDb } from './config/db.js';
import { apiRateLimit } from './middleware/rateLimit.js';
import { errorHandler, notFoundHandler, sendSuccess } from './middleware/errorHandler.js';

import authRoutes from './modules/auth/auth.routes.js';
import userRoutes from './modules/users/users.routes.js';
import storeRoutes from './modules/stores/stores.routes.js';
import categoryRoutes from './modules/categories/categories.routes.js';
import productRoutes from './modules/products/products.routes.js';
import cartRoutes from './modules/cart/cart.routes.js';
import orderRoutes from './modules/orders/orders.routes.js';
import paymentRoutes from './modules/payments/payments.routes.js';
import dashboardRoutes from './modules/dashboard/dashboard.routes.js';
import aiAssistantRoutes from './modules/aiAssistant/aiAssistant.routes.js';

const app = express();

app.set('trust proxy', 1);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const normalized = origin.replace(/\/+$/, '');
      if (env.allowedOrigins.includes(normalized) || env.allowedOrigins.includes('*')) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

app.use(express.json({ limit: '1mb' }));
app.use(apiRateLimit);

// Health check endpoints
const healthHandler = async (_req, res) => {
  let dbStatus = 'disconnected';
  try {
    await connectDatabase();
    const db = getDb();
    await db.command({ ping: 1 });
    dbStatus = 'connected';
  } catch (err) {
    console.error('[health] Database ping failed:', err?.message || err);
    dbStatus = 'error';
  }

  return sendSuccess(res, {
    service: 'GreenBasket API',
    status: dbStatus === 'connected' ? 'healthy' : 'degraded',
    database: dbStatus,
    stripeConfigured: Boolean(env.stripeSecretKey),
    geminiConfigured: Boolean(env.geminiApiKey),
    environment: env.nodeEnv,
    timestamp: new Date().toISOString(),
  });
};

app.get('/', healthHandler);
app.get('/health', healthHandler);
app.get('/api/health', healthHandler);

// Ensure MongoDB is connected before handling API routes (serverless-safe)
app.use(async (req, _res, next) => {
  if (req.method === 'OPTIONS') return next();
  if (req.path === '/' || req.path === '/health' || req.path === '/api/health') {
    return next();
  }
  await connectDatabase();
  next();
});

// Modular API routes (No Stripe webhook route by design)
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/stores', storeRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/products', productRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/ai', aiAssistantRoutes);

// 404 & centralized error handling
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
