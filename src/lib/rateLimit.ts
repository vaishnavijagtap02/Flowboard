// src/lib/rateLimit.ts
// Bounded in-memory rate limiter for API route protection.
// Prevents LLM quota exhaustion, header-rotation bypasses, and unbounded memory growth.

interface RateLimitConfig {
  maxRequests?: number; // Maximum requests allowed within window (default: 30)
  windowMs?: number;    // Window duration in milliseconds (default: 60_000, 1 min)
}

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number; // Unix timestamp in ms when window resets
}

interface ClientRecord {
  count: number;
  resetTime: number;
}

const MAX_STORE_ENTRIES = 5000;
const CLEANUP_INTERVAL = 5 * 60 * 1000;

// In-memory store: Key -> ClientRecord
const ipStore = new Map<string, ClientRecord>();
let lastCleanup = Date.now();

function purgeExpiredRecords(now: number = Date.now()) {
  if (now - lastCleanup < CLEANUP_INTERVAL && ipStore.size < MAX_STORE_ENTRIES) return;
  lastCleanup = now;

  for (const [key, record] of ipStore.entries()) {
    if (now >= record.resetTime) {
      ipStore.delete(key);
    }
  }

  // Enforce hard upper bound to prevent memory exhaustion under key-rotation floods
  while (ipStore.size >= MAX_STORE_ENTRIES) {
    const oldestKey = ipStore.keys().next().value;
    if (!oldestKey) break;
    ipStore.delete(oldestKey);
  }
}

/**
 * Extracts the client IP from proxy and CDN request headers.
 */
export function getClientIp(req: Request): string {
  const vercelIp = req.headers.get("x-vercel-forwarded-for");
  if (vercelIp) {
    const firstIp = vercelIp.split(",")[0].trim();
    if (firstIp) return firstIp;
  }

  const cfIp = req.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();

  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();

  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const firstIp = forwarded.split(",")[0].trim();
    if (firstIp) return firstIp;
  }

  return "127.0.0.1";
}

function getRouteScope(req: Request): string {
  try {
    return new URL(req.url).pathname || "/";
  } catch {
    return "/";
  }
}

function incrementBucket(key: string, maxRequests: number, windowMs: number, now: number): RateLimitResult {
  const record = ipStore.get(key);

  if (!record || now >= record.resetTime) {
    const newRecord: ClientRecord = {
      count: 1,
      resetTime: now + windowMs,
    };
    ipStore.set(key, newRecord);
    return {
      success: true,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - 1),
      reset: newRecord.resetTime,
    };
  }

  // Refresh LRU order on active key
  ipStore.delete(key);
  ipStore.set(key, record);

  if (record.count >= maxRequests) {
    return {
      success: false,
      limit: maxRequests,
      remaining: 0,
      reset: record.resetTime,
    };
  }

  record.count += 1;
  return {
    success: true,
    limit: maxRequests,
    remaining: Math.max(0, maxRequests - record.count),
    reset: record.resetTime,
  };
}

/**
 * Checks if the incoming request is within rate limits.
 * BUG-12 fix: Prevents bypass via X-Forwarded-For rotation by enforcing a shared
 * untrusted-origin bucket whenever no trusted proxy IP header is present, and bounds store size.
 */
export function checkRateLimit(req: Request, config: RateLimitConfig = {}): RateLimitResult {
  const now = Date.now();
  purgeExpiredRecords(now);

  const maxRequests = config.maxRequests ?? 30;
  const windowMs = config.windowMs ?? 60_000;
  const routeScope = getRouteScope(req);
  const ip = getClientIp(req);

  const hasTrustedEdgeHeader = Boolean(
    req.headers.get("x-vercel-forwarded-for") ||
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-real-ip")
  );

  const perIpResult = incrementBucket(`${routeScope}:ip:${ip}`, maxRequests, windowMs, now);
  if (!perIpResult.success) {
    return perIpResult;
  }

  // When only spoofable X-Forwarded-For (or no IP header) is present,
  // also gate on a shared unverified-origin bucket per route so rotating X-Forwarded-For cannot bypass limits.
  if (!hasTrustedEdgeHeader) {
    const untrustedResult = incrementBucket(`${routeScope}:unverified`, maxRequests, windowMs, now);
    if (!untrustedResult.success) {
      return untrustedResult;
    }
    return {
      success: true,
      limit: maxRequests,
      remaining: Math.min(perIpResult.remaining, untrustedResult.remaining),
      reset: Math.min(perIpResult.reset, untrustedResult.reset),
    };
  }

  return perIpResult;
}

/**
 * Creates a standardized 429 Too Many Requests response with standard RateLimit headers.
 */
export function createRateLimitResponse(result: RateLimitResult): Response {
  const retryAfterSeconds = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));

  return Response.json(
    {
      error: "Too many requests. Please slow down and try again shortly.",
      code: "RATE_LIMITED",
      retryAfter: retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        "Retry-After": retryAfterSeconds.toString(),
        "X-RateLimit-Limit": result.limit.toString(),
        "X-RateLimit-Remaining": result.remaining.toString(),
        "X-RateLimit-Reset": result.reset.toString(),
      },
    }
  );
}
