import { Router } from 'express';
import { getCollections } from '../../config/db.js';
import {
  verifyToken,
  verifyAdmin,
  verifyActiveStoreManager,
} from '../../middleware/auth.js';
import { asyncHandler, sendSuccess } from '../../middleware/errorHandler.js';

const router = Router();

/**
 * GET /api/dashboard/admin
 * MongoDB Aggregation Pipelines for platform-wide Admin analytics.
 */
router.get(
  '/admin',
  verifyToken,
  verifyAdmin,
  asyncHandler(async (_req, res) => {
    const { users, stores, products, orders, payments } = getCollections();

    const [
      userCounts,
      totalStores,
      totalProducts,
      orderStats,
      revenueStats,
      monthlyTrends,
      statusDistribution,
      categoryPerformance,
      storePerformance,
      recentOrders,
    ] = await Promise.all([
      users
        .aggregate([
          {
            $group: {
              _id: {
                $cond: [
                  { $eq: ['$role', 'storeManager'] },
                  'storeManager',
                  { $cond: [{ $eq: ['$role', 'admin'] }, 'admin', 'customer'] },
                ],
              },
              count: { $sum: 1 },
            },
          },
        ])
        .toArray(),
      stores.countDocuments({}),
      products.countDocuments({ isActive: { $ne: false } }),
      orders
        .aggregate([
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              pendingOrders: {
                $sum: { $cond: [{ $eq: ['$orderStatus', 'pending'] }, 1, 0] },
              },
              deliveredOrders: {
                $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] },
              },
              cancelledOrders: {
                $sum: { $cond: [{ $eq: ['$orderStatus', 'cancelled'] }, 1, 0] },
              },
            },
          },
        ])
        .toArray(),
      payments
        .aggregate([
          { $match: { status: 'paid' } },
          {
            $group: {
              _id: null,
              totalRevenue: { $sum: '$amount' },
              paidTransactions: { $sum: 1 },
            },
          },
        ])
        .toArray(),
      orders
        .aggregate([
          {
            $group: {
              _id: {
                year: { $year: '$createdAt' },
                month: { $month: '$createdAt' },
              },
              orders: { $sum: 1 },
              revenue: {
                $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalAmount', 0] },
              },
            },
          },
          { $sort: { '_id.year': 1, '_id.month': 1 } },
          { $limit: 12 },
          {
            $project: {
              _id: 0,
              month: {
                $concat: [
                  { $toString: '$_id.year' },
                  '-',
                  {
                    $cond: [
                      { $lt: ['$_id.month', 10] },
                      { $concat: ['0', { $toString: '$_id.month' }] },
                      { $toString: '$_id.month' },
                    ],
                  },
                ],
              },
              orders: 1,
              revenue: { $round: ['$revenue', 2] },
            },
          },
        ])
        .toArray(),
      orders
        .aggregate([
          { $group: { _id: '$orderStatus', count: { $sum: 1 } } },
          { $project: { _id: 0, status: '$_id', count: 1 } },
          { $sort: { count: -1 } },
        ])
        .toArray(),
      products
        .aggregate([
          { $match: { isActive: { $ne: false } } },
          {
            $group: {
              _id: '$categoryName',
              productCount: { $sum: 1 },
              totalStock: { $sum: '$stockQuantity' },
            },
          },
          { $project: { _id: 0, category: '$_id', productCount: 1, totalStock: 1 } },
          { $sort: { productCount: -1 } },
          { $limit: 8 },
        ])
        .toArray(),
      orders
        .aggregate([
          {
            $group: {
              _id: '$storeName',
              orders: { $sum: 1 },
              revenue: {
                $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalAmount', 0] },
              },
            },
          },
          { $project: { _id: 0, store: '$_id', orders: 1, revenue: { $round: ['$revenue', 2] } } },
          { $sort: { revenue: -1, orders: -1 } },
          { $limit: 6 },
        ])
        .toArray(),
      orders.find({}).sort({ createdAt: -1 }).limit(6).toArray(),
    ]);

    const userMap = new Map(userCounts.map((u) => [u._id, u.count]));
    const os = orderStats[0] || {
      totalOrders: 0,
      pendingOrders: 0,
      deliveredOrders: 0,
      cancelledOrders: 0,
    };
    const rev = revenueStats[0] || { totalRevenue: 0, paidTransactions: 0 };

    return sendSuccess(res, {
      metrics: {
        totalCustomers: userMap.get('customer') || 0,
        totalStoreManagers: userMap.get('storeManager') || 0,
        totalStores,
        totalProducts,
        totalOrders: os.totalOrders,
        pendingOrders: os.pendingOrders,
        deliveredOrders: os.deliveredOrders,
        cancelledOrders: os.cancelledOrders,
        totalRevenue: Math.round((rev.totalRevenue || 0) * 100) / 100,
        paidTransactions: rev.paidTransactions || 0,
      },
      monthlyTrends,
      statusDistribution,
      categoryPerformance,
      storePerformance,
      recentOrders: recentOrders.map((o) => ({ ...o, _id: o._id.toString(), id: o._id.toString() })),
    });
  })
);

/**
 * GET /api/dashboard/manager
 * MongoDB Aggregation Pipelines strictly scoped to the Store Manager's assigned store.
 */
router.get(
  '/manager',
  verifyToken,
  verifyActiveStoreManager,
  asyncHandler(async (req, res) => {
    const { products, orders } = getCollections();
    const storeIdStr = req.store._id.toString();

    const [productStats, orderStats, monthlySales, statusDistribution, recentOrders] =
      await Promise.all([
        products
          .aggregate([
            { $match: { storeId: storeIdStr, isActive: { $ne: false } } },
            {
              $group: {
                _id: null,
                totalProducts: { $sum: 1 },
                availableProducts: {
                  $sum: { $cond: [{ $gt: ['$stockQuantity', 10] }, 1, 0] },
                },
                lowStockProducts: {
                  $sum: {
                    $cond: [
                      { $and: [{ $gt: ['$stockQuantity', 0] }, { $lte: ['$stockQuantity', 10] }] },
                      1,
                      0,
                    ],
                  },
                },
                outOfStockProducts: {
                  $sum: { $cond: [{ $lte: ['$stockQuantity', 0] }, 1, 0] },
                },
              },
            },
          ])
          .toArray(),
        orders
          .aggregate([
            { $match: { storeId: storeIdStr } },
            {
              $group: {
                _id: null,
                totalOrders: { $sum: 1 },
                pendingOrders: {
                  $sum: { $cond: [{ $eq: ['$orderStatus', 'pending'] }, 1, 0] },
                },
                completedOrders: {
                  $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] },
                },
                cancelledOrders: {
                  $sum: { $cond: [{ $eq: ['$orderStatus', 'cancelled'] }, 1, 0] },
                },
                totalSales: {
                  $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalAmount', 0] },
                },
              },
            },
          ])
          .toArray(),
        orders
          .aggregate([
            { $match: { storeId: storeIdStr } },
            {
              $group: {
                _id: {
                  year: { $year: '$createdAt' },
                  month: { $month: '$createdAt' },
                },
                orders: { $sum: 1 },
                sales: {
                  $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalAmount', 0] },
                },
              },
            },
            { $sort: { '_id.year': 1, '_id.month': 1 } },
            { $limit: 12 },
            {
              $project: {
                _id: 0,
                month: {
                  $concat: [
                    { $toString: '$_id.year' },
                    '-',
                    {
                      $cond: [
                        { $lt: ['$_id.month', 10] },
                        { $concat: ['0', { $toString: '$_id.month' }] },
                        { $toString: '$_id.month' },
                      ],
                    },
                  ],
                },
                orders: 1,
                sales: { $round: ['$sales', 2] },
              },
            },
          ])
          .toArray(),
        orders
          .aggregate([
            { $match: { storeId: storeIdStr } },
            { $group: { _id: '$orderStatus', count: { $sum: 1 } } },
            { $project: { _id: 0, status: '$_id', count: 1 } },
          ])
          .toArray(),
        orders.find({ storeId: storeIdStr }).sort({ createdAt: -1 }).limit(6).toArray(),
      ]);

    const ps = productStats[0] || {
      totalProducts: 0,
      availableProducts: 0,
      lowStockProducts: 0,
      outOfStockProducts: 0,
    };
    const os = orderStats[0] || {
      totalOrders: 0,
      pendingOrders: 0,
      completedOrders: 0,
      cancelledOrders: 0,
      totalSales: 0,
    };

    return sendSuccess(res, {
      store: {
        _id: req.store._id.toString(),
        name: req.store.name,
        address: req.store.address,
        isActive: req.store.isActive !== false,
      },
      metrics: {
        ...ps,
        totalOrders: os.totalOrders,
        pendingOrders: os.pendingOrders,
        completedOrders: os.completedOrders,
        cancelledOrders: os.cancelledOrders,
        totalSales: Math.round((os.totalSales || 0) * 100) / 100,
      },
      monthlySales,
      statusDistribution,
      recentOrders: recentOrders.map((o) => ({ ...o, _id: o._id.toString(), id: o._id.toString() })),
    });
  })
);

/**
 * GET /api/dashboard/customer
 * MongoDB Aggregation Pipelines for the authenticated Customer's analytics.
 */
router.get(
  '/customer',
  verifyToken,
  asyncHandler(async (req, res) => {
    const { orders } = getCollections();
    const userIdStr = req.user._id.toString();

    const [stats, statusDistribution, monthlySpending, recentOrders] = await Promise.all([
      orders
        .aggregate([
          { $match: { customerId: userIdStr } },
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              pendingOrders: {
                $sum: {
                  $cond: [
                    {
                      $in: [
                        '$orderStatus',
                        ['pending', 'confirmed', 'processing', 'ready-for-delivery', 'out-for-delivery'],
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              completedOrders: {
                $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] },
              },
              cancelledOrders: {
                $sum: { $cond: [{ $eq: ['$orderStatus', 'cancelled'] }, 1, 0] },
              },
              totalSpent: {
                $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalAmount', 0] },
              },
            },
          },
        ])
        .toArray(),
      orders
        .aggregate([
          { $match: { customerId: userIdStr } },
          { $group: { _id: '$orderStatus', count: { $sum: 1 } } },
          { $project: { _id: 0, status: '$_id', count: 1 } },
        ])
        .toArray(),
      orders
        .aggregate([
          { $match: { customerId: userIdStr } },
          {
            $group: {
              _id: {
                year: { $year: '$createdAt' },
                month: { $month: '$createdAt' },
              },
              orders: { $sum: 1 },
              spent: { $sum: '$totalAmount' },
            },
          },
          { $sort: { '_id.year': 1, '_id.month': 1 } },
          { $limit: 6 },
          {
            $project: {
              _id: 0,
              month: {
                $concat: [
                  { $toString: '$_id.year' },
                  '-',
                  {
                    $cond: [
                      { $lt: ['$_id.month', 10] },
                      { $concat: ['0', { $toString: '$_id.month' }] },
                      { $toString: '$_id.month' },
                    ],
                  },
                ],
              },
              orders: 1,
              spent: { $round: ['$spent', 2] },
            },
          },
        ])
        .toArray(),
      orders.find({ customerId: userIdStr }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);

    const s = stats[0] || {
      totalOrders: 0,
      pendingOrders: 0,
      completedOrders: 0,
      cancelledOrders: 0,
      totalSpent: 0,
    };

    return sendSuccess(res, {
      metrics: {
        ...s,
        totalSpent: Math.round((s.totalSpent || 0) * 100) / 100,
      },
      statusDistribution,
      monthlySpending,
      recentOrders: recentOrders.map((o) => ({ ...o, _id: o._id.toString(), id: o._id.toString() })),
    });
  })
);

export default router;
