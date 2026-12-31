import { Router } from 'express';
import { env } from '../../config/env.js';
import { getCollections } from '../../config/db.js';
import { aiChatRateLimit } from '../../middleware/rateLimit.js';
import { AppError, asyncHandler, sendSuccess } from '../../middleware/errorHandler.js';
import { cleanString, getEffectiveUnitPrice, getStockStatus } from '../../utils/validators.js';

const router = Router();

/**
 * Builds a concise, safe, public-only snapshot of the live MongoDB catalogue
 * to ground Gemini responses and prevent hallucinated products/prices.
 */
async function buildCatalogueContext() {
  const { products, categories, stores } = getCollections();
  const [rawProducts, rawCategories, rawStores] = await Promise.all([
    products
      .find(
        { isActive: { $ne: false } },
        {
          projection: {
            name: 1,
            categoryName: 1,
            storeName: 1,
            price: 1,
            discountedPrice: 1,
            unit: 1,
            stockQuantity: 1,
            lowStockThreshold: 1,
            description: 1,
          },
        }
      )
      .limit(80)
      .toArray(),
    categories.find({ isActive: { $ne: false } }, { projection: { name: 1 } }).toArray(),
    stores.find({ isActive: { $ne: false } }, { projection: { name: 1, address: 1 } }).toArray(),
  ]);

  const productLines = rawProducts.map((p) => {
    const pricing = getEffectiveUnitPrice(p);
    const status = getStockStatus(p.stockQuantity, p.lowStockThreshold);
    const priceLabel = pricing.hasDiscount
      ? `$${pricing.unitPrice} (was $${pricing.regularPrice}, ${pricing.discountPercent}% off)`
      : `$${pricing.regularPrice}`;
    return `- ${p.name} | ID: ${p._id} | Category: ${p.categoryName || 'General'} | Store: ${p.storeName || 'Partner Store'} | Unit: ${p.unit || 'pcs'} | Price: ${priceLabel} | Stock: ${status} (${p.stockQuantity || 0} left)`;
  });

  return {
    catalogueText: [
      `Active Categories: ${rawCategories.map((c) => c.name).join(', ') || 'None'}`,
      `Partner Stores: ${rawStores.map((s) => `${s.name}${s.address ? ` (${s.address})` : ''}`).join(', ') || 'None'}`,
      `Delivery Policy: Standard delivery is $${env.deliveryCharge}, FREE on orders of $${env.freeDeliveryThreshold} or more. Payments accepted: Cash on Delivery (COD) and Stripe card checkout.`,
      `Live Product Catalogue (${rawProducts.length} items):`,
      ...productLines,
    ].join('\n'),
    products: rawProducts.map((p) => {
      const pricing = getEffectiveUnitPrice(p);
      return {
        id: p._id.toString(),
        name: p.name,
        categoryName: p.categoryName,
        storeName: p.storeName,
        unit: p.unit,
        price: pricing.regularPrice,
        effectivePrice: pricing.unitPrice,
        hasDiscount: pricing.hasDiscount,
        stockStatus: getStockStatus(p.stockQuantity, p.lowStockThreshold),
      };
    }),
  };
}

/**
 * POST /api/ai/chat
 * GreenBasket Assistant powered by Google Gemini API grounded in MongoDB catalogue.
 */
router.post(
  '/chat',
  aiChatRateLimit,
  asyncHandler(async (req, res) => {
    const message = cleanString(req.body?.message);
    if (!message) {
      throw new AppError(400, 'Please enter a message for GreenBasket Assistant.');
    }
    if (message.length > 1000) {
      throw new AppError(400, 'Message is too long. Please keep it under 1000 characters.');
    }

    const history = Array.isArray(req.body?.history) ? req.body.history.slice(-6) : [];
    const { catalogueText, products } = await buildCatalogueContext();

    if (!env.geminiApiKey) {
      throw new AppError(
        503,
        'GreenBasket Assistant requires GEMINI_API_KEY to be configured on the backend server.'
      );
    }

    const systemInstruction = `You are "GreenBasket Assistant", a friendly, concise, helpful AI grocery shopping assistant for the GreenBasket marketplace.

CRITICAL RULES:
1. NEVER invent products, prices, discounts, stores, or stock availability. ONLY recommend items that appear in the LIVE CATALOGUE below.
2. If a user asks for a product that is out of stock or not in the catalogue, clearly state that and suggest relevant in-stock alternatives from the catalogue.
3. Help with weekly shopping lists, meal-based grocery suggestions, product units/quantities, active offers, delivery fees, Cash on Delivery, and Stripe checkout questions.
4. Keep responses clear, structured (short bullets when listing items), and concise. Always mention the exact unit and current price from the catalogue when recommending an item.

LIVE CATALOGUE:
${catalogueText}`;

    const contents = [
      ...history
        .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string')
        .map((h) => ({
          role: h.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: h.content.slice(0, 800) }],
        })),
      { role: 'user', parts: [{ text: message }] },
    ];

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      env.geminiModel
    )}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;

    let apiRes;
    try {
      apiRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents,
          generationConfig: {
            temperature: 0.4,
            maxOutputTokens: 1024,
          },
        }),
      });
    } catch (_err) {
      throw new AppError(502, 'Could not reach the AI assistant right now. Please try again shortly.');
    }

    if (apiRes.status === 429) {
      throw new AppError(429, 'GreenBasket Assistant is temporarily busy due to usage limits. Please try again in a minute.');
    }
    if (!apiRes.ok) {
      const errBody = await apiRes.text().catch(() => '');
      console.error('[aiAssistant] Gemini API error:', apiRes.status, errBody.slice(0, 300));
      throw new AppError(502, 'GreenBasket Assistant encountered an error while generating a reply.');
    }

    const data = await apiRes.json();
    const reply =
      data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text)
        .filter(Boolean)
        .join('\n')
        .trim() || "I'm sorry, I couldn't generate a helpful response. Please try rephrasing your question.";

    // Match mentioned real products for clickable cards in the UI
    const lowerReply = reply.toLowerCase();
    const suggestedProducts = products
      .filter((p) => lowerReply.includes(p.name.toLowerCase()))
      .slice(0, 4);

    return sendSuccess(res, { reply, suggestedProducts }, 'Assistant reply generated.');
  })
);

export default router;
