import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

export const checkoutRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?._id?.toString() || ipKeyGenerator(req.ip || '127.0.0.1'),
  handler: (_req, res) => {
    return res.status(429).json({
      success: false,
      message: 'Too many checkout attempts. Please try again in a few minutes.',
    });
  },
});

export const aiChatRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?._id?.toString() || ipKeyGenerator(req.ip || '127.0.0.1'),
  handler: (_req, res) => {
    return res.status(429).json({
      success: false,
      message: 'Too many assistant requests. Please wait a moment and try again.',
    });
  },
});

export const apiRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, res) => {
    return res.status(429).json({
      success: false,
      message: 'Rate limit exceeded. Please slow down and try again.',
    });
  },
});
