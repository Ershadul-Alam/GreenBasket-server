import { env } from './config/env.js';
import { connectDatabase, closeDatabase } from './config/db.js';
import app from './app.js';

async function startServer() {
  try {
    await connectDatabase();
    const server = app.listen(env.port, () => {
      console.log(`[server] GreenBasket API running on port ${env.port} (${env.nodeEnv})`);
      console.log(`[server] Allowed origins: ${env.allowedOrigins.join(', ')}`);
      console.log(`[server] Stripe configured: ${Boolean(env.stripeSecretKey)}`);
      console.log(`[server] Gemini AI configured: ${Boolean(env.geminiApiKey)}`);
    });

    const shutdown = async (signal) => {
      console.log(`\n[server] Received ${signal}. Shutting down gracefully...`);
      server.close(async () => {
        await closeDatabase();
        process.exit(0);
      });
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (err) {
    console.error('[server] Failed to start server:', err);
    process.exit(1);
  }
}

startServer();
