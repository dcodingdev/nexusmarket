import { Request, Response } from "express";
import { Order } from "./order.model.js";
import { mongoose } from "@repo/database";
import { createInternalServiceHeaders } from "@repo/common";
import { UserRole } from "@repo/types";
import axios from "axios";
import logger from "@repo/logger";

const getStockServiceUrl = () =>
  (process.env.STOCK_SERVICE_URL || "http://product-service:4002/api/stock").replace(/\/+$/, "");

const getProductServiceUrl = () => {
  if (process.env.PRODUCT_SERVICE_URL) {
    const raw = process.env.PRODUCT_SERVICE_URL.trim().replace(/\/+$/, "");
    if (raw.endsWith("/api/products")) return raw;
    const withScheme = raw.startsWith("http://") || raw.startsWith("https://") ? raw : `https://${raw}`;
    return `${withScheme}/api/products`;
  }
  return getStockServiceUrl().replace(/\/api\/stock$/, "/api/products");
};

export const createOrder = async (req: Request, res: Response) => {
  // Track successful reservations to roll back if a later item fails
  const reservedItems: Array<{ productId: string; amount: number }> = [];

  try {
    const { items } = req.body;
    const userId = req.user?._id;

    if (!userId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: "Order must have items" });
    }

    // Aggregate quantities per unique product ID
    const quantityByProduct = new Map<string, number>();
    for (const item of items) {
      const productId = String(item.product);
      const qty = Number(item.quantity);
      if (!mongoose.Types.ObjectId.isValid(productId) || !Number.isInteger(qty) || qty < 1) {
        return res.status(400).json({ success: false, message: "Invalid product ID or quantity" });
      }
      quantityByProduct.set(productId, (quantityByProduct.get(productId) || 0) + qty);
    }

    // 1. Fetch authoritative product prices and vendor IDs from product-service (never trust client prices)
    const productUrl = getProductServiceUrl();
    const authoritativeItems: Array<{
      product: string;
      vendor: string;
      quantity: number;
      priceAtPurchase: number;
    }> = [];

    try {
      const entries = Array.from(quantityByProduct.entries());
      const responses = await Promise.all(
        entries.map(([productId]) => axios.get(`${productUrl}/${encodeURIComponent(productId)}`))
      );

      for (let i = 0; i < entries.length; i++) {
        const [productId, quantity] = entries[i];
        const productData = responses[i]?.data?.data;

        if (!productData || productData.isDraft || productData.isAvailable === false) {
          return res.status(400).json({
            success: false,
            message: `Product ${productId} is unavailable`,
          });
        }

        const unitPrice = Number(productData.price);
        const vendorId = String(productData.vendor?.id || productData.vendor?._id || productData.vendor || "");

        if (!Number.isFinite(unitPrice) || unitPrice <= 0 || !mongoose.Types.ObjectId.isValid(vendorId)) {
          return res.status(400).json({
            success: false,
            message: `Invalid pricing or vendor metadata for product ${productId}`,
          });
        }

        authoritativeItems.push({
          product: productId,
          vendor: vendorId,
          quantity,
          priceAtPurchase: unitPrice,
        });
      }
    } catch (productError: any) {
      if (productError.response?.status === 404) {
        return res.status(404).json({ success: false, message: "One or more products were not found" });
      }
      logger.error({ err: productError.message }, "Failed to fetch product pricing from product-service");
      return res.status(503).json({
        success: false,
        message: "Unable to verify product pricing. Please try again.",
      });
    }

    // 2. Calculate Total strictly from database prices
    const totalAmount =
      Math.round(
        authoritativeItems.reduce((acc, item) => acc + item.priceAtPurchase * item.quantity, 0) * 100
      ) / 100;

    // 3. Create Order
    const order = await Order.create({
      customer: userId,
      items: authoritativeItems,
      totalAmount,
      orderStatus: "PENDING",
    });

    // 4. Try to Reserve Stock using authenticated internal Batch Endpoint
    const internalHeaders = createInternalServiceHeaders("order-service");
    try {
      const batchItems = authoritativeItems.map((item) => ({
        productId: item.product,
        amount: item.quantity,
      }));

      await axios.post(
        `${getStockServiceUrl()}/batch/reserve`,
        { items: batchItems },
        { headers: internalHeaders }
      );
      batchItems.forEach((item) => reservedItems.push(item));
    } catch (stockError: any) {
      // ROLLBACK LOGIC: Release reserved items using Batch Endpoint
      if (reservedItems.length > 0) {
        await axios
          .post(
            `${getStockServiceUrl()}/batch/release`,
            { items: reservedItems },
            { headers: internalHeaders }
          )
          .catch(() => logger.error("Failed to rollback stock for batch"));
      }

      // Update order status to CANCELLED
      order.orderStatus = "CANCELLED";
      await order.save();

      return res.status(400).json({
        success: false,
        message: "Stock reservation failed. Order cancelled.",
        error: stockError.response?.data?.message || stockError.message,
      });
    }

    res.status(201).json({ success: true, data: order });
  } catch (error: any) {
    logger.error({ err: error }, "Order creation failed");
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get My Orders
 * Updated to use 'customer' field from schema
 */
export const getMyOrders = async (req: Request, res: Response) => {
  try {
    const userId = req.user?._id;
    const { page = 1, limit = 10 } = req.query;

    // Using aggregatePaginate as defined in your model
    const query: any = {};
    if (userId) {
      query.customer = mongoose.Types.ObjectId.isValid(userId)
        ? new mongoose.Types.ObjectId(userId)
        : userId;
    }
    const aggregate = Order.aggregate([{ $match: query }, { $sort: { createdAt: -1 } }]);

    const result = await (Order as any).aggregatePaginate(aggregate, {
      page: Number(page),
      limit: Number(limit),
    });

    res.status(200).json({ success: true, ...result });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get Order Details
 */
export const getOrderById = async (req: Request, res: Response) => {
  try {
    const orderId = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({ success: false, message: "Invalid order ID" });
    }

    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: "Order not found" });

    const userId = req.user?._id?.toString();
    const isAdmin = req.user?.role === UserRole.ADMIN;
    const isOwner = !!userId && order.customer.toString() === userId;

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ success: false, message: "Forbidden: You do not have access to this order" });
    }

    res.status(200).json({ success: true, data: order });
  } catch (error: any) {
    logger.error({ err: error }, "Failed to fetch order details");
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get Vendor Orders
 * Fetches orders that contain at least one item belonging to the vendor.
 */
export const getVendorOrders = async (req: Request, res: Response) => {
  try {
    const vendorId = req.user?._id;
    const { page = 1, limit = 10 } = req.query;

    // Filter: at least one item has vendor matching vendorId
    const query: any = {};
    if (vendorId) {
      query["items.vendor"] = mongoose.Types.ObjectId.isValid(vendorId)
        ? new mongoose.Types.ObjectId(vendorId)
        : vendorId;
    }
    
    const aggregate = Order.aggregate([
      { $match: query },
      { $sort: { createdAt: -1 } }
    ]);

    const result = await (Order as any).aggregatePaginate(aggregate, {
      page: Number(page),
      limit: Number(limit),
    });

    res.status(200).json({ success: true, ...result });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Update Order Item Status
 * Allows vendors to transition the status of their specific items.
 */
export const updateItemStatus = async (req: Request, res: Response) => {
  try {
    const { orderId, productId } = req.params;
    const { status } = req.body;
    const vendorId = req.user?._id;

    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized: Vendor ID missing" });
    }

    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: "Order not found" });

    const item = order.items.find(
      (i: any) => i.product.toString() === productId && i.vendor.toString() === vendorId.toString()
    );

    if (!item) {
      return res.status(403).json({ success: false, message: "Unauthorized: You do not own this item in this order" });
    }

    item.status = status;

    // Logic: If all items are DELIVERED, set global status to COMPLETED
    const allDelivered = order.items.every(i => i.status === "DELIVERED");
    if (allDelivered) {
      order.orderStatus = "COMPLETED";
    }

    await order.save();

    res.status(200).json({ success: true, data: order });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Admin: Get All Orders
 */
export const getAllOrders = async (req: Request, res: Response) => {
  try {
    const { page = 1, limit = 10 } = req.query;
    
    const aggregate = Order.aggregate([
      { $sort: { createdAt: -1 } }
    ]);

    const result = await (Order as any).aggregatePaginate(aggregate, {
      page: Number(page),
      limit: Number(limit),
    });

    res.status(200).json({ success: true, ...result });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Verify Purchase
 * Checks if a user has a COMPLETED order containing a specific product.
 */
export const verifyPurchase = async (req: Request, res: Response) => {
  try {
    const userId = req.user?._id;
    const { productId } = req.params;

    const order = await Order.findOne({
      customer: userId,
      "items.product": productId,
      $or: [
        { orderStatus: "COMPLETED" },
        { "items.status": "DELIVERED" } // Fallback for item-level status
      ]
    });

    res.status(200).json({ success: true, verified: !!order });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};