import { Payment } from "./payment.model.js";
import { Request, Response } from "express";
import { mongoose } from "@repo/database";
import * as paymentService from "./payment.service.js";
import { stripe } from "../../config/gateway.js";

const getOrderServiceUrl = () => {
  const raw = (process.env.ORDER_SERVICE_URL || "http://order-service:4003/api/orders").trim().replace(/\/+$/, "");
  if (raw.endsWith("/api/orders")) return raw;
  const withScheme = raw.startsWith("http://") || raw.startsWith("https://") ? raw : `https://${raw}`;
  return `${withScheme}/api/orders`;
};

export const createPaymentSession = async (req: Request, res: Response) => {
  const { orderId, gateway, currency = "USD" } = req.body;
  const userId = req.user?._id?.toString();

  if (!userId) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  if (gateway === "MOCK" && process.env.NODE_ENV === "production") {
    return res.status(403).json({
      success: false,
      message: "Mock payment gateway is disabled in production",
    });
  }

  try {
    // 1. Fetch authoritative order total and verify ownership via order-service
    const authHeader = req.headers.authorization;
    const orderRes = await fetch(`${getOrderServiceUrl()}/${encodeURIComponent(orderId)}`, {
      headers: {
        ...(authHeader ? { Authorization: authHeader } : {}),
      },
    });

    if (orderRes.status === 404) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    if (orderRes.status === 401 || orderRes.status === 403) {
      return res.status(403).json({ success: false, message: "Forbidden: You do not own this order" });
    }
    if (!orderRes.ok) {
      return res.status(502).json({ success: false, message: "Failed to verify order details" });
    }

    const orderPayload: any = await orderRes.json();
    const order = orderPayload?.data;
    if (!order || !Number.isFinite(Number(order.totalAmount)) || Number(order.totalAmount) <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order total" });
    }

    if (order.orderStatus !== "PENDING") {
      return res.status(400).json({
        success: false,
        message: `Order is already ${order.orderStatus}`,
      });
    }

    // 2. Apply PPP discount to the server-authoritative order total (ignore req.body.amount)
    const baseAmount = Number(order.totalAmount);
    let finalAmount = baseAmount;
    let appliedMultiplier = 1.0;

    if (req.pppData && req.pppData.multiplier < 1.0) {
      appliedMultiplier = req.pppData.multiplier;
      finalAmount = Math.round(baseAmount * appliedMultiplier * 100) / 100;
    }

    let gatewayResponse;
    if (gateway === "STRIPE") {
      gatewayResponse = await paymentService.createStripeSession(finalAmount, currency, orderId, userId);
    } else if (gateway === "MOCK") {
      gatewayResponse = { id: `mock_txn_${Date.now()}`, url: "http://mock.gateway/pay" };
    } else {
      throw new Error(`Gateway ${gateway} is not implemented`);
    }

    const payment = await Payment.create({
      orderId: new mongoose.Types.ObjectId(orderId),
      customerId: new mongoose.Types.ObjectId(userId),
      amount: finalAmount,
      gateway,
      transactionId: gatewayResponse.id,
      status: "PENDING",
    });

    res.status(200).json({ success: true, gatewayData: gatewayResponse, paymentId: payment._id });
  } catch (error: any) {
    console.error("PAYMENT ERROR:", error);
    res.status(500).json({
      success: false,
      message: error?.error?.description || error?.message || "Gateway Authentication Failed",
    });
  }
};

// STRIPE WEBHOOK
export const handleStripeWebhook = async (req: Request, res: Response) => {
  const sig = req.headers["stripe-signature"] as string;
  let event;

  try {
    // USE req.rawBody HERE!
    event = stripe.webhooks.constructEvent(
      (req as any).rawBody,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET!
    );
  } catch (err: any) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as any;
    await paymentService.finalizePayment(session.id);
  }

  res.json({ received: true });
};

// CONFIRM MOCK PAYMENT (non-production only, mock transactions only)
export const confirmMockPayment = async (req: Request, res: Response) => {
  if (process.env.NODE_ENV === "production") {
    return res.status(403).json({ success: false, message: "Mock payment confirmation is disabled in production" });
  }

  const { transactionId } = req.body;
  if (!transactionId || typeof transactionId !== "string") {
    return res.status(400).json({ success: false, message: "transactionId is required" });
  }

  try {
    const payment = await Payment.findOne({ transactionId });
    if (!payment) {
      return res.status(404).json({ success: false, message: "Payment not found" });
    }
    if (payment.customerId.toString() !== req.user?._id?.toString()) {
      return res.status(403).json({ success: false, message: "Forbidden" });
    }
    const isMockTx =
      payment.gateway === "MOCK" ||
      transactionId.startsWith("session_mock_") ||
      transactionId.startsWith("mock_txn_");
    if (!isMockTx) {
      return res.status(403).json({ success: false, message: "Cannot mock-confirm a real gateway transaction" });
    }

    await paymentService.finalizePayment(transactionId);
    res.status(200).json({ success: true, message: "Mock payment confirmed" });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// VERIFY STRIPE CHECKOUT SESSION (fallback/immediate confirmation alongside webhook)
export const verifyStripeSession = async (req: Request, res: Response) => {
  const { sessionId } = req.body;
  if (!sessionId || typeof sessionId !== "string") {
    return res.status(400).json({ success: false, message: "sessionId is required" });
  }

  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.metadata?.customerId && session.metadata.customerId !== req.user?._id?.toString()) {
      return res.status(403).json({ success: false, message: "Forbidden" });
    }
    if (session.payment_status === "paid") {
      await paymentService.finalizePayment(session.id);
      return res.status(200).json({ success: true, paid: true });
    }
    return res.status(200).json({ success: true, paid: false, status: session.payment_status });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};