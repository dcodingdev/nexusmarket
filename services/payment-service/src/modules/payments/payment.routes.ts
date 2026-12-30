import { Router } from "express";
import * as paymentController from "./payment.controller.js";
// ✅ Clean import from shared common package
import { authenticate, validateRequest } from "@repo/common";
import { CreatePaymentSessionSchema } from "@repo/api-contracts";

import { pppMiddleware } from "../../middleware/ppp.middleware.js";

const router: Router = Router();

/**
 * @route   POST /api/v1/payments/process
 * @desc    Process a transaction (requires valid JWT)
 * @access  Private (All authenticated users)
 */
router.route("/process")
  .post(
    authenticate,
    pppMiddleware,
    validateRequest({ body: CreatePaymentSessionSchema }),
    paymentController.createPaymentSession
  );

if (process.env.NODE_ENV !== "production") {
  router.route("/mock-confirm")
    .post(
      authenticate,
      paymentController.confirmMockPayment
    );
}

router.route("/verify-session")
  .post(
    authenticate,
    paymentController.verifyStripeSession
  );

// Stripe Webhook (rawBody captured in server.ts for /webhook/stripe)
router.route("/webhook/stripe").post(paymentController.handleStripeWebhook);

export default router;