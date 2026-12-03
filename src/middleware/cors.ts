import cors from "cors";
import { Request } from "express";
import { ForbiddenError } from "../core/errors";

export function createCorsMiddleware(allowedOrigins: string[]) {
  const allowAll = allowedOrigins.includes("*");
  const normalizedAllowed = new Set(
    allowedOrigins.map((origin) => origin.toLowerCase()),
  );

  return cors((req: Request, callback) => {
    const origin = req.header("origin");
    if (!origin) {
      callback(null, { origin: false });
      return;
    }

    if (allowAll) {
      callback(null, {
        origin: true,
        methods: ["GET", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization", "X-API-Key", "X-Request-Id"],
      });
      return;
    }

    // Allow same-origin browser requests (e.g. Swagger UI at /docs)
    const requestHost = req.get("host");
    try {
      const originHost = new URL(origin).host;
      if (requestHost && originHost.toLowerCase() === requestHost.toLowerCase()) {
        callback(null, {
          origin: true,
          methods: ["GET", "OPTIONS"],
          allowedHeaders: ["Content-Type", "Authorization", "X-API-Key", "X-Request-Id"],
        });
        return;
      }
    } catch {
      callback(new ForbiddenError("CORS_FORBIDDEN", "Invalid Origin header"));
      return;
    }

    if (normalizedAllowed.has(origin.toLowerCase())) {
      callback(null, {
        origin: true,
        methods: ["GET", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization", "X-API-Key", "X-Request-Id"],
      });
      return;
    }

    callback(
      new ForbiddenError(
        "CORS_FORBIDDEN",
        `Origin '${origin}' is not permitted by ChinnuApis CORS policy`,
      ),
    );
  });
}
