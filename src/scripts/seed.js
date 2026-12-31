import 'dotenv/config';
import { connectDatabase, closeDatabase, getCollections } from '../config/db.js';

const CATEGORIES = [
  {
    name: 'Fresh Produce',
    description: 'Crisp farm-fresh vegetables, leafy greens, and seasonal fruits picked daily.',
    image: 'https://images.unsplash.com/photo-1542838132-92c53300491e?w=800&q=80',
  },
  {
    name: 'Dairy & Eggs',
    description: 'Pasture-raised eggs, organic milk, Greek yogurt, and artisan cheeses.',
    image: 'https://images.unsplash.com/photo-1628088062854-d1870b4553da?w=800&q=80',
  },
  {
    name: 'Bakery & Bread',
    description: 'Warm sourdough loaves, whole-grain buns, and morning pastries.',
    image: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?w=800&q=80',
  },
  {
    name: 'Pantry Staples',
    description: 'Rice, grains, cold-pressed olive oil, pasta, sauces, and everyday essentials.',
    image: 'https://images.unsplash.com/photo-1586201375761-83865001e31c?w=800&q=80',
  },
  {
    name: 'Beverages',
    description: 'Cold-pressed juices, herbal teas, sparkling water, and specialty coffee.',
    image: 'https://images.unsplash.com/photo-1600271886742-f049cd451bba?w=800&q=80',
  },
  {
    name: 'Organic Snacks',
    description: 'Roasted nuts, dark chocolate, trail mixes, and wholesome bite-sized snacks.',
    image: 'https://images.unsplash.com/photo-1599599810769-bcde5a160d32?w=800&q=80',
  },
];

const STORES = [
  {
    key: 'freshharvest',
    name: 'FreshHarvest Market',
    description: 'Neighborhood grocery partner specializing in local farm produce, dairy, and bakery staples.',
    logo: 'https://images.unsplash.com/photo-1578916171728-46686eac8d58?w=400&q=80',
    address: '214 Meadow Lane, Greenfield District',
    contactNumber: '+1-555-0142',
  },
  {
    key: 'greenleaf',
    name: 'GreenLeaf Organics',
    description: 'Curated organic pantry essentials, specialty beverages, and wholesome snacks.',
    logo: 'https://images.unsplash.com/photo-1542838132-92c53300491e?w=400&q=80',
    address: '88 Orchard Avenue, Westside',
    contactNumber: '+1-555-0198',
  },
];

const PRODUCTS = [
  {
    name: 'Organic Honeycrisp Apples',
    category: 'Fresh Produce',
    storeKey: 'freshharvest',
    description: 'Sweet, snappy Honeycrisp apples grown without synthetic pesticides. Ideal for snacking, salads, or baking.',
    image: 'https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?w=800&q=80',
    price: 6.99,
    discountedPrice: 5.49,
    unit: 'kg',
    stockQuantity: 42,
    isFeatured: true,
  },
  {
    name: 'Baby Spinach Leaves',
    category: 'Fresh Produce',
    storeKey: 'freshharvest',
    description: 'Triple-washed tender organic baby spinach ready for smoothies, sautés, and fresh lunch bowls.',
    image: 'https://images.unsplash.com/photo-1576045057995-568f588f82fb?w=800&q=80',
    price: 4.5,
    discountedPrice: null,
    unit: 'pack',
    stockQuantity: 28,
    isFeatured: true,
  },
  {
    name: 'Heirloom Vine Tomatoes',
    category: 'Fresh Produce',
    storeKey: 'freshharvest',
    description: 'Sun-ripened heirloom tomatoes bursting with rich sweetness, perfect for bruschetta and sauces.',
    image: 'https://images.unsplash.com/photo-1546094096-0df4bcaaa337?w=800&q=80',
    price: 5.25,
    discountedPrice: 4.2,
    unit: 'kg',
    stockQuantity: 8,
    isFeatured: false,
  },
  {
    name: 'Hass Avocados',
    category: 'Fresh Produce',
    storeKey: 'greenleaf',
    description: 'Creamy, rich Hass avocados hand-selected for ideal ripeness. Great for toast, salads, and guacamole.',
    image: 'https://images.unsplash.com/photo-1523049673857-eb18f1d7b578?w=800&q=80',
    price: 7.5,
    discountedPrice: 5.99,
    unit: 'pack',
    stockQuantity: 35,
    isFeatured: true,
  },
  {
    name: 'Fresh Blueberries',
    category: 'Fresh Produce',
    storeKey: 'greenleaf',
    description: 'Plump, antioxidant-rich blueberries harvested at peak sweetness.',
    image: 'https://images.unsplash.com/photo-1498557850523-fd3d118b962e?w=800&q=80',
    price: 5.99,
    discountedPrice: null,
    unit: 'pack',
    stockQuantity: 0,
    isFeatured: false,
  },
  {
    name: 'Free-Range Brown Eggs',
    category: 'Dairy & Eggs',
    storeKey: 'freshharvest',
    description: 'Farm-fresh pasture-raised Grade A large brown eggs with rich golden yolks.',
    image: 'https://images.unsplash.com/photo-1582722872445-44dc5f7e3c8f?w=800&q=80',
    price: 5.49,
    discountedPrice: null,
    unit: 'dozen',
    stockQuantity: 30,
    isFeatured: true,
  },
  {
    name: 'Organic Whole Milk',
    category: 'Dairy & Eggs',
    storeKey: 'freshharvest',
    description: 'Creamy grass-fed organic whole milk gently pasteurized for everyday freshness.',
    image: 'https://images.unsplash.com/photo-1550583724-b2692b85b150?w=800&q=80',
    price: 4.99,
    discountedPrice: 4.29,
    unit: 'litre',
    stockQuantity: 22,
    isFeatured: false,
  },
  {
    name: 'Plain Greek Yogurt',
    category: 'Dairy & Eggs',
    storeKey: 'greenleaf',
    description: 'Thick, strained high-protein Greek yogurt with live active cultures and zero added sugar.',
    image: 'https://images.unsplash.com/photo-1488477181946-6428a0291777?w=800&q=80',
    price: 6.25,
    discountedPrice: null,
    unit: 'g',
    stockQuantity: 6,
    isFeatured: true,
  },
  {
    name: 'Artisan Country Sourdough',
    category: 'Bakery & Bread',
    storeKey: 'freshharvest',
    description: 'Slow-fermented 24-hour sourdough boule with a golden caramelized crust and tender crumb.',
    image: 'https://images.unsplash.com/photo-1585478259715-876acc5be8eb?w=800&q=80',
    price: 6.0,
    discountedPrice: 4.99,
    unit: 'pcs',
    stockQuantity: 15,
    isFeatured: true,
  },
  {
    name: 'Multigrain Seeded Loaf',
    category: 'Bakery & Bread',
    storeKey: 'freshharvest',
    description: 'Wholesome whole-wheat bread rolled in flax, pumpkin, and sunflower seeds.',
    image: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?w=800&q=80',
    price: 4.75,
    discountedPrice: null,
    unit: 'pcs',
    stockQuantity: 18,
    isFeatured: false,
  },
  {
    name: 'Extra Virgin Olive Oil',
    category: 'Pantry Staples',
    storeKey: 'greenleaf',
    description: 'First cold-pressed Mediterranean extra virgin olive oil with bright herbaceous notes.',
    image: 'https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?w=800&q=80',
    price: 16.99,
    discountedPrice: 13.99,
    unit: 'litre',
    stockQuantity: 25,
    isFeatured: true,
  },
  {
    name: 'Aged Basmati Rice',
    category: 'Pantry Staples',
    storeKey: 'greenleaf',
    description: 'Long-grain aromatic Himalayan basmati rice that cooks up fluffy and separate every time.',
    image: 'https://images.unsplash.com/photo-1586201375761-83865001e31c?w=800&q=80',
    price: 9.99,
    discountedPrice: null,
    unit: 'kg',
    stockQuantity: 50,
    isFeatured: false,
  },
  {
    name: 'Organic Rolled Oats',
    category: 'Pantry Staples',
    storeKey: 'freshharvest',
    description: 'Hearty whole-grain rolled oats ideal for warm breakfasts, overnight jars, and homemade granola.',
    image: 'https://images.unsplash.com/photo-1517673132405-a56a62b18caf?w=800&q=80',
    price: 5.25,
    discountedPrice: 4.49,
    unit: 'kg',
    stockQuantity: 32,
    isFeatured: false,
  },
  {
    name: 'Cold-Pressed Orange Juice',
    category: 'Beverages',
    storeKey: 'freshharvest',
    description: '100% pure Valencia oranges cold-pressed daily with no added sugar or preservatives.',
    image: 'https://images.unsplash.com/photo-1600271886742-f049cd451bba?w=800&q=80',
    price: 5.99,
    discountedPrice: 4.79,
    unit: 'litre',
    stockQuantity: 19,
    isFeatured: true,
  },
  {
    name: 'Matcha Green Tea Tin',
    category: 'Beverages',
    storeKey: 'greenleaf',
    description: 'Ceremonial-grade stone-ground green tea powder sourced from shade-grown leaves.',
    image: 'https://images.unsplash.com/photo-1515823064-d6e0c04616a7?w=800&q=80',
    price: 18.5,
    discountedPrice: 14.99,
    unit: 'g',
    stockQuantity: 9,
    isFeatured: false,
  },
  {
    name: 'Roasted Sea Salt Almonds',
    category: 'Organic Snacks',
    storeKey: 'greenleaf',
    description: 'Small-batch dry-roasted California almonds lightly dusted with flaky sea salt.',
    image: 'https://images.unsplash.com/photo-1508061253366-f7da158b6d46?w=800&q=80',
    price: 8.99,
    discountedPrice: 6.99,
    unit: 'pack',
    stockQuantity: 27,
    isFeatured: false,
  },
  {
    name: '70% Dark Chocolate Bark',
    category: 'Organic Snacks',
    storeKey: 'greenleaf',
    description: 'Single-origin organic dark chocolate bark studded with cacao nibs and toasted hazelnuts.',
    image: 'https://images.unsplash.com/photo-1511381939415-e44015466834?w=800&q=80',
    price: 6.49,
    discountedPrice: null,
    unit: 'pack',
    stockQuantity: 14,
    isFeatured: false,
  },
  {
    name: 'Fresh Strawberries',
    category: 'Fresh Produce',
    storeKey: 'freshharvest',
    description: 'Juicy ruby-red strawberries harvested fresh from local partner farms.',
    image: 'https://images.unsplash.com/photo-1464965911861-746a04b4bca6?w=800&q=80',
    price: 5.79,
    discountedPrice: 4.49,
    unit: 'pack',
    stockQuantity: 24,
    isFeatured: false,
  },
];

async function runSeed() {
  await connectDatabase();
  const { categories, stores, products, users } = getCollections();
  const now = new Date();

  console.log('[seed] Seeding categories...');
  const categoryMap = new Map();
  for (const cat of CATEGORIES) {
    const existing = await categories.findOne({ name: cat.name });
    if (existing) {
      categoryMap.set(cat.name, existing);
    } else {
      const doc = { ...cat, isActive: true, createdAt: now };
      const res = await categories.insertOne(doc);
      categoryMap.set(cat.name, { ...doc, _id: res.insertedId });
    }
  }

  console.log('[seed] Seeding stores...');
  const storeMap = new Map();
  for (const st of STORES) {
    const { key, ...rest } = st;
    const existing = await stores.findOne({ name: rest.name });
    if (existing) {
      storeMap.set(key, existing);
    } else {
      const doc = { ...rest, managerId: null, isActive: true, createdAt: now, updatedAt: now };
      const res = await stores.insertOne(doc);
      storeMap.set(key, { ...doc, _id: res.insertedId });
    }
  }

  console.log('[seed] Seeding products...');
  let insertedCount = 0;
  for (const prod of PRODUCTS) {
    const existing = await products.findOne({ name: prod.name });
    if (existing) continue;

    const category = categoryMap.get(prod.category);
    const store = storeMap.get(prod.storeKey);
    if (!category || !store) continue;

    await products.insertOne({
      name: prod.name,
      description: prod.description,
      image: prod.image,
      images: [prod.image],
      price: prod.price,
      discountedPrice: prod.discountedPrice,
      unit: prod.unit,
      stockQuantity: prod.stockQuantity,
      lowStockThreshold: 10,
      categoryId: category._id.toString(),
      categoryName: category.name,
      storeId: store._id.toString(),
      storeName: store.name,
      managerId: store.managerId || null,
      isFeatured: prod.isFeatured,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    insertedCount++;
  }

  // Optionally elevate existing dev accounts if emails match SEED_* env vars
  const adminEmail = process.env.SEED_ADMIN_EMAIL?.toLowerCase();
  if (adminEmail) {
    await users.updateOne(
      { email: adminEmail },
      { $set: { role: 'admin', isActive: true, updatedAt: now } }
    );
  }
  const managerEmail = process.env.SEED_MANAGER_EMAIL?.toLowerCase();
  const primaryStore = storeMap.get('freshharvest');
  if (managerEmail && primaryStore) {
    const mgr = await users.findOne({ email: managerEmail });
    if (mgr) {
      await users.updateOne(
        { _id: mgr._id },
        { $set: { role: 'storeManager', storeId: primaryStore._id.toString(), isActive: true, updatedAt: now } }
      );
      await stores.updateOne(
        { _id: primaryStore._id },
        { $set: { managerId: mgr._id.toString(), updatedAt: now } }
      );
      await products.updateMany(
        { storeId: primaryStore._id.toString() },
        { $set: { managerId: mgr._id.toString() } }
      );
    }
  }

  console.log(`[seed] Done! Categories: ${categoryMap.size}, Stores: ${storeMap.size}, New products inserted: ${insertedCount}`);
  await closeDatabase();
}

runSeed().catch((err) => {
  console.error('[seed] Failed:', err);
  process.exit(1);
});
