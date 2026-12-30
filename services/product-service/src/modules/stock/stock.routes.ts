import { Router } from "express";
import * as stockController from "./stock.controller.js";
import { authenticate, authorize, authenticateInternalService, validateRequest } from "@repo/common";
import { UpdateStockSchema, ReserveStockSchema } from "@repo/api-contracts";
import { UserRole } from "@repo/types";

const router = Router();

// Vendor endpoints
router.patch(
  "/:productId/inventory",
  authenticate,
  authorize([UserRole.VENDOR, UserRole.ADMIN]),
  validateRequest({ body: UpdateStockSchema }),
  stockController.updatePhysicalStock
);

// Batch endpoints for atomic operations (internal service-to-service only)
router.post("/batch/reserve", authenticateInternalService, stockController.batchReserveStock);
router.post("/batch/confirm", authenticateInternalService, stockController.batchConfirmSale);
router.post("/batch/release", authenticateInternalService, stockController.batchReleaseReservation);

// Transactional endpoints (internal service-to-service only)
router.post(
  "/:productId/reserve",
  authenticateInternalService,
  validateRequest({ body: ReserveStockSchema }),
  stockController.reserveStock
);
router.post("/:productId/confirm", authenticateInternalService, stockController.confirmSale);
router.post("/:productId/release", authenticateInternalService, stockController.releaseReservation);


export default router;