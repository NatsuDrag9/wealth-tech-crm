import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { IdempotencyKey, IdempotencyStatus } from '../models/IdempotencyKey';
import { logger } from '../utils/logger';
import { AppError } from '../utils/AppError';

export interface IdempotencyOptions {
  required?: boolean;
}

/**
 * Level 1 Transport Idempotency Middleware.
 * Intercepts duplicate retries using the Idempotency-Key header.
 * Replays saved responses with 'X-Cache-Lookup: HIT', shielding downstream services and DB.
 */
export function idempotencyMiddleware(options?: IdempotencyOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    // 1. Read header (supports standard Idempotency-Key and X-Idempotency-Key)
    const rawKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];

    if (!rawKey) {
      if (options?.required) {
        throw new AppError('Missing required Idempotency-Key header', 400);
      }
      return next();
    }

    const key = Array.isArray(rawKey) ? rawKey[0].trim() : String(rawKey).trim();
    if (!key) {
      throw new AppError('Invalid Idempotency-Key header', 400);
    }

    // 2. Hash the request payload to detect tampering if key is reused with different data
    const requestHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(req.body || {}))
      .digest('hex');

    try {
      // 3. Check if key already exists
      const existing = await IdempotencyKey.findOne({ key });

      if (existing) {
        // Validation: Ensure the key wasn't reused for a different endpoint or payload
        if (existing.requestHash !== requestHash || existing.method !== req.method.toUpperCase()) {
          logger.warn({ key, endpoint: req.originalUrl }, 'Idempotency key reused with mismatched payload');
          res.status(422).json({
            status: 'fail',
            message: 'Idempotency key reused with different request payload or HTTP method',
          });
          return;
        }

        // Conflict check: Another identical request is still in-flight
        if (existing.status === IdempotencyStatus.PENDING) {
          logger.info({ key }, 'Duplicate request received while idempotency key is still in-flight');
          res.status(409).json({
            status: 'fail',
            message: 'A request with this idempotency key is currently being processed',
          });
          return;
        }

        // Happy Path Replay: Replay previously resolved response
        if (existing.status === IdempotencyStatus.RESOLVED) {
          logger.info({ key, statusCode: existing.statusCode }, 'Replaying cached response from idempotency store');
          res.setHeader('X-Cache-Lookup', 'HIT');
          res.setHeader('X-Idempotency-Key', key);
          res.status(existing.statusCode || 200).json(existing.responseBody);
          return;
        }
      }

      // 4. Reserve key as PENDING
      const userId = (req as any).user?._id || null;
      let record: any;
      try {
        record = await IdempotencyKey.create({
          key,
          userId,
          method: req.method.toUpperCase(),
          endpoint: req.originalUrl || req.baseUrl,
          requestHash,
          status: IdempotencyStatus.PENDING,
        });
      } catch (err: any) {
        // Handle race condition on duplicate key creation
        if (err.code === 11000) {
          logger.info({ key }, 'Concurrent request caught by unique idempotency key index');
          res.status(409).json({
            status: 'fail',
            message: 'A request with this idempotency key is currently being processed',
          });
          return;
        }
        throw err;
      }

      // 5. Intercept res.json to capture response on successful completion
      const originalJson = res.json.bind(res);
      res.json = (body: any) => {
        res.setHeader('X-Cache-Lookup', 'MISS');
        res.setHeader('X-Idempotency-Key', key);

        // Only cache successful (2xx/3xx) outcomes as RESOLVED so failed requests can be retried cleanly
        if (res.statusCode >= 200 && res.statusCode < 400) {
          IdempotencyKey.updateOne(
            { _id: record._id },
            {
              $set: {
                status: IdempotencyStatus.RESOLVED,
                statusCode: res.statusCode,
                responseBody: body,
              },
            }
          ).catch((err) => {
            logger.error({ err, key }, 'Failed to resolve idempotency key in database');
          });
        } else {
          // If request returned an error (4xx/5xx), delete the pending record to allow retries
          IdempotencyKey.deleteOne({ _id: record._id }).catch((err) => {
            logger.error({ err, key }, 'Failed to clear failed idempotency record');
          });
        }

        return originalJson(body);
      };

      next();
    } catch (error) {
      next(error);
    }
  };
}
