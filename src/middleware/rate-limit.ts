import { NextFunction, Request, Response } from "express";
import { RateLimitExceededError } from "../core/errors";

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  maxTrackedClients?: number;
}

export function createRateLimitMiddleware(options: RateLimiterOptions) {
  const buckets = new Map<string, RateLimitBucket>();
  const maxClients = options.maxTrackedClients ?? 10000;

  const prune = (now: number) => {
    for (const [key, bucket] of buckets.entries()) {
      if (now >= bucket.resetAt) {
        buckets.delete(key);
      }
    }
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path === "/health") {
      next();
      return;
    }

    const now = Date.now();
    const clientKey = req.ip || req.socket.remoteAddress || "unknown";

    if (buckets.size >= maxClients && !buckets.has(clientKey)) {
      prune(now);
      while (buckets.size >= maxClients) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
    }

    let bucket = buckets.get(clientKey);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(clientKey, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, options.maxRequests - bucket.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

    res.setHeader("RateLimit-Limit", String(options.maxRequests));
    res.setHeader("RateLimit-Remaining", String(remaining));
    res.setHeader("RateLimit-Reset", String(retryAfterSeconds));

    if (bucket.count > options.maxRequests) {
      res.setHeader("Retry-After", String(retryAfterSeconds));
      next(new RateLimitExceededError(retryAfterSeconds));
      return;
    }

    next();
  };
}
