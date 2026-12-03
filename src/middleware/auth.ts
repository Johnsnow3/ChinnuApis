import crypto from "crypto";
import { NextFunction, Request, Response } from "express";
import { UnauthorizedError } from "../core/errors";

function safeEquals(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function createApiAuthMiddleware(enabled: boolean, expectedApiKey: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!enabled) {
      next();
      return;
    }

    // /health must always remain public for Railway / load-balancer health probes.
    if (req.path === "/health") {
      next();
      return;
    }

    const headerKey = req.header("x-api-key")?.trim();
    const authHeader = req.header("authorization")?.trim();
    const bearerKey = authHeader?.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : undefined;

    const providedKey = headerKey || bearerKey || "";
    if (!providedKey || !safeEquals(providedKey, expectedApiKey)) {
      next(new UnauthorizedError("Valid API key is required via X-API-Key or Bearer token"));
      return;
    }

    next();
  };
}
