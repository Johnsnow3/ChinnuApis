import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError } from "../core/errors";
import { Logger, redactStringSecrets } from "../services/logger";

export function createErrorHandler(logger?: Logger) {
  return (
    err: unknown,
    req: Request,
    res: Response,
    _next: NextFunction,
  ): void => {
    const requestId = req.requestId || "unknown";
    const timestamp = new Date().toISOString();

    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        success: false,
        service: "ChinnuApis",
        error: {
          code: err.code,
          message: redactStringSecrets(err.message),
          statusCode: err.statusCode,
          ...(err.details ? { details: err.details } : {}),
        },
        requestId,
        timestamp,
      });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        success: false,
        service: "ChinnuApis",
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request parameters",
          statusCode: 400,
          details: {
            issues: err.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
            })),
          },
        },
        requestId,
        timestamp,
      });
      return;
    }

    if (
      err instanceof SyntaxError &&
      "status" in err &&
      (err as any).status === 400
    ) {
      res.status(400).json({
        success: false,
        service: "ChinnuApis",
        error: {
          code: "INVALID_JSON",
          message: "Malformed JSON request payload",
          statusCode: 400,
        },
        requestId,
        timestamp,
      });
      return;
    }

    const rawMessage = err instanceof Error ? err.message : "Internal server error";
    logger?.error("Unhandled API error", {
      requestId,
      path: req.path,
      error: rawMessage,
    });

    res.status(500).json({
      success: false,
      service: "ChinnuApis",
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected internal error occurred in ChinnuApis",
        statusCode: 500,
      },
      requestId,
      timestamp,
    });
  };
}
