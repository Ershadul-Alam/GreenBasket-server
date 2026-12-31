// Remove leading comment mismatch? No, keep JS clean!
import { MongoClient } from 'mongodb';
import { env } from './env.js';

let client;
let db;
let collections = {};
let connectionPromise = null;

export async function connectDatabase({ runIndexes = !process.env.VERCEL } = {}) {
  if (db) return { client, db, collections };
  if (connectionPromise) return connectionPromise;

  if (!env.mongoUri) {
    const err = new Error('MONGODB_URI environment variable is required to connect to MongoDB.');
    err.statusCode = 503;
    err.code = 'DB_CONFIG_MISSING';
    console.error('[db] Connection failed:', err.message);
    throw err;
  }

  connectionPromise = (async () => {
    const nextClient = new MongoClient(env.mongoUri, {
      maxPoolSize: Number(process.env.MONGODB_MAX_POOL_SIZE) || 10,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });

    try {
      await nextClient.connect();
      const nextDb = nextClient.db(env.mongoDbName || 'greenbasket');

      const nextCollections = {
        users: nextDb.collection('user'),
        sessions: nextDb.collection('session'),
        accounts: nextDb.collection('account'),
        verifications: nextDb.collection('verification'),
        stores: nextDb.collection('stores'),
        categories: nextDb.collection('categories'),
        products: nextDb.collection('products'),
        carts: nextDb.collection('carts'),
        orders: nextDb.collection('orders'),
        payments: nextDb.collection('payments'),
      };

      if (runIndexes) {
        await ensureIndexes(nextCollections);
      }

      client = nextClient;
      db = nextDb;
      collections = nextCollections;
      console.log(`[db] Connected to MongoDB database: "${db.databaseName}"`);
      return { client, db, collections };
    } catch (err) {
      await nextClient.close().catch(() => {});
      client = undefined;
      db = undefined;
      collections = {};
      connectionPromise = null;
      console.error(`[db] MongoDB connection failed (${err.name || 'Error'}): ${err.message}`);
      err.statusCode = err.statusCode || 503;
      throw err;
    }
  })();

  return connectionPromise;
}

async function ensureIndexes(c) {
  try {
    await Promise.all([
      c.stores.createIndex({ managerId: 1 }, { background: true }),
      c.stores.createIndex({ isActive: 1 }, { background: true }),
      c.categories.createIndex({ name: 1 }, { unique: true, background: true }),
      c.categories.createIndex({ isActive: 1 }, { background: true }),
      c.products.createIndex({ storeId: 1, isActive: 1 }, { background: true }),
      c.products.createIndex({ categoryId: 1, isActive: 1 }, { background: true }),
      c.products.createIndex({ isFeatured: 1, isActive: 1 }, { background: true }),
      c.products.createIndex({ name: 'text', description: 'text' }, { background: true }),
      c.carts.createIndex({ userId: 1 }, { unique: true, background: true }),
      c.orders.createIndex({ orderNumber: 1 }, { unique: true, background: true }),
      c.orders.createIndex({ customerId: 1, createdAt: -1 }, { background: true }),
      c.orders.createIndex({ storeId: 1, createdAt: -1 }, { background: true }),
      c.orders.createIndex({ checkoutGroupId: 1 }, { background: true }),
      c.payments.createIndex({ transactionId: 1 }, { unique: true, sparse: true, background: true }),
      c.payments.createIndex({ stripeSessionId: 1 }, { sparse: true, background: true }),
      c.payments.createIndex({ customerId: 1, createdAt: -1 }, { background: true }),
      c.payments.createIndex({ status: 1, createdAt: -1 }, { background: true }),
    ]);
  } catch (err) {
    console.warn('[db] Index creation warning:', err.message);
  }
}

export function getCollections() {
  if (!db) {
    throw new Error('Database not initialized. Call connectDatabase() first.');
  }
  return collections;
}

export function getDb() {
  if (!db) {
    throw new Error('Database not initialized. Call connectDatabase() first.');
  }
  return db;
}

export function getClient() {
  if (!client) {
    throw new Error('MongoClient not initialized. Call connectDatabase() first.');
  }
  return client;
}

export async function closeDatabase() {
  if (client) {
    await client.close();
    client = undefined;
    db = undefined;
    collections = {};
  }
  connectionPromise = null;
}
