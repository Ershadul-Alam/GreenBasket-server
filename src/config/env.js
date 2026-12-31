import 'dotenv/config';

const parseOrigins = (raw) => {
  if (!raw) return ['http://localhost:3000'];
  return raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
};

export const env = {
  port: Number(process.env.PORT) || 8000,
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  baseUri: (process.env.BASE_URI || 'http://localhost:3000').split(',')[0].trim().replace(/\/+$/, ''),
  allowedOrigins: parseOrigins(process.env.CORS_ORIGINS || process.env.BASE_URI),
  mongoUri: process.env.MONGODB_URI,
  mongoDbName: process.env.MONGODB_DB_NAME || 'greenbasket',
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
  geminiApiKey: process.env.GEMINI_API_KEY || process.env.Gemini_API_Key || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
  deliveryCharge: Number.isFinite(Number(process.env.DELIVERY_CHARGE))
    ? Number(process.env.DELIVERY_CHARGE)
    : 5,
  freeDeliveryThreshold: Number.isFinite(Number(process.env.FREE_DELIVERY_THRESHOLD))
    ? Number(process.env.FREE_DELIVERY_THRESHOLD)
    : 50,
  currency: (process.env.CURRENCY || 'usd').toLowerCase(),
};

if (!env.mongoUri) {
  console.warn('[config] Warning: MONGODB_URI is not set in environment variables.');
}
