import crypto from "node:crypto";
import { Request, Response, NextFunction } from "express";
import { getPppMultiplier } from "../utils/pppData.js";

// Extend the Request interface
declare global {
  namespace Express {
    interface Request {
      pppData?: {
        country: string;
        multiplier: number;
        discount: number;
      };
    }
  }
}

export const pppMiddleware = (req: Request, _res: Response, next: NextFunction) => {
  try {
    // Only trust country headers stamped by a verified gateway/edge secret.
    // Arbitrary caller-supplied headers (x-vercel-ip-country, cf-ipcountry, x-country-code) are ignored.
    const expectedSecret = (process.env.GATEWAY_COUNTRY_SECRET || process.env.INTERNAL_SERVICE_SECRET || "").trim();
    const providedSecret = typeof req.headers["x-gateway-secret"] === "string" ? req.headers["x-gateway-secret"].trim() : "";

    let country = "US";
    if (
      expectedSecret &&
      providedSecret &&
      expectedSecret.length === providedSecret.length &&
      crypto.timingSafeEqual(Buffer.from(expectedSecret), Buffer.from(providedSecret))
    ) {
      const trustedCountry = req.headers["x-country-code"];
      if (typeof trustedCountry === "string" && /^[a-zA-Z]{2}$/.test(trustedCountry.trim())) {
        country = trustedCountry.trim().toUpperCase();
      }
    }

    const multiplier = getPppMultiplier(country);

    // Calculate a display-friendly discount percentage (e.g., 0.6 multiplier = 40% discount)
    const discount = Math.round((1 - multiplier) * 100);

    // Attach to request
    req.pppData = {
      country,
      multiplier,
      discount,
    };

    next();
  } catch (error) {
    // If anything fails, fail open (no discount)
    req.pppData = {
      country: "US",
      multiplier: 1.0,
      discount: 0,
    };
    next();
  }
};
