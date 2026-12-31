// Remove leading comment mismatch? No, keep JS clean!
import { MongoClient } from 'mongodb';
import { env } from './env.js';

let client;
let db;
let collections = {};

export async function connectDatabase() {
  if (db) return { client, db, collections };

  if (!env.mongoUri) {
    throw new Error('MONGODB_URI environment variable is required to connect to MongoDB.');
  }

  client = new MongoClient(env.mongoUri);
  await client.connect();
  db = env.mongoDbName ? client.db(env.mongoDbName) : client.db();

  collections = {
    users: db.collection('user'),
    sessions: db.collection('session'),
    accounts: db.collection('account'),
    verifications: db.collection('verification'),
    stores: db.collection('stores'),
    categories: db.collection('categories'),
    products: db.collection('products'),
    carts: db.collection('carts'),
    orders: db.collection('orders'),
    payments: db.collection('payments'),
  };

  await ensureIndexes(collections);
  console.log(`[db] Connected to MongoDB database: "${db.databaseName}"`);
  return { client, db, collections };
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
}
