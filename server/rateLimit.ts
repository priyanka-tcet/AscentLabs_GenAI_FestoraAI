import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  count: number;
  resetAt: number;
}

const MAX_BUCKETS = 5000;

export function createRateLimiter(options: {
  maxRequests: number;
  windowMs: number;
  keyFn: (req: Request, res: Response) => string;
  message: string;
}) {
  const buckets = new Map<string, Bucket>();

  const cleanup = () => {
    const now = Date.now();
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
    }
    if (buckets.size > MAX_BUCKETS) {
      buckets.clear();
    }
  };

  setInterval(cleanup, 5 * 60 * 1000).unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = options.keyFn(req, res);
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 1, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
      next();
      return;
    }

    bucket.count++;
    if (bucket.count > options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: options.message });
      return;
    }

    next();
  };
}
