export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(400, "VALIDATION_ERROR", message, details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Missing or invalid API key") {
    super(401, "UNAUTHORIZED", message);
  }
}

export class ForbiddenError extends AppError {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(403, code, message, details);
  }
}

export class ForbiddenHostError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(403, "SSRF_BLOCKED", message, details);
  }
}

export class ProviderNotFoundError extends AppError {
  constructor(providerId: string) {
    super(404, "PROVIDER_NOT_FOUND", `Provider '${providerId}' was not found`, {
      provider: providerId,
    });
  }
}

export class ProviderDisabledError extends AppError {
  constructor(providerId: string) {
    super(
      403,
      "PROVIDER_DISABLED",
      `Provider '${providerId}' is currently disabled in manifest.json`,
      { provider: providerId },
    );
  }
}

export class UnsupportedCapabilityError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(501, "UNSUPPORTED_CAPABILITY", message, details);
  }
}

export class RateLimitExceededError extends AppError {
  constructor(retryAfterSeconds: number) {
    super(
      429,
      "RATE_LIMIT_EXCEEDED",
      "Too many requests. Please slow down and try again shortly.",
      { retryAfterSeconds },
    );
  }
}

export class ProviderConcurrencyError extends AppError {
  constructor() {
    super(
      503,
      "SERVICE_BUSY",
      "Provider execution concurrency limit reached. Please retry shortly.",
    );
  }
}

export class ProviderTimeoutError extends AppError {
  constructor(providerId: string, operation: string, timeoutMs: number) {
    super(
      504,
      "PROVIDER_TIMEOUT",
      `Provider '${providerId}' timed out during ${operation} after ${timeoutMs}ms`,
      { provider: providerId, operation, timeoutMs },
    );
  }
}

export class UpstreamProviderError extends AppError {
  constructor(
    providerId: string,
    operation: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(
      502,
      "UPSTREAM_ERROR",
      `Provider '${providerId}' failed during ${operation}: ${message}`,
      { provider: providerId, operation, ...details },
    );
  }
}
