import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';
import { idempotencyMiddleware } from '../../src/common/middleware/idempotencyMiddleware';
import { IdempotencyKey, IdempotencyStatus } from '../../src/common/models/IdempotencyKey';
import { AppError } from '../../src/common/utils/AppError';

describe('Level 1 Idempotency Middleware', () => {
  let mockReq: any;
  let mockRes: any;
  let mockNext: any;

  beforeEach(() => {
    vi.restoreAllMocks();

    mockReq = {
      headers: {},
      body: { amount: 50000, flowType: 'NEW_PORTFOLIO' },
      method: 'POST',
      originalUrl: '/api/portfolio-recommendations',
    };

    mockRes = {
      statusCode: 200,
      headers: {},
      setHeader: vi.fn(function (name: string, val: string) {
        mockRes.headers[name] = val;
      }),
      status: vi.fn(function (code: number) {
        mockRes.statusCode = code;
        return mockRes;
      }),
      json: vi.fn(function (body: any) {
        mockRes.body = body;
        return mockRes;
      }),
    };

    mockNext = vi.fn();
  });

  it('should pass through to next() when no Idempotency-Key header is present and not required', async () => {
    const middleware = idempotencyMiddleware();

    await middleware(mockReq, mockRes, mockNext);

    expect(mockNext).toHaveBeenCalledWith();
    expect(mockRes.status).not.toHaveBeenCalled();
  });

  it('should throw 400 if Idempotency-Key header is required but missing', async () => {
    const middleware = idempotencyMiddleware({ required: true });

    await expect(middleware(mockReq, mockRes, mockNext)).rejects.toThrow(
      new AppError('Missing required Idempotency-Key header', 400)
    );
  });

  it('should execute controller on first request (cache MISS) and save resolved state', async () => {
    const key = 'test-idempotency-uuid-1';
    mockReq.headers['idempotency-key'] = key;

    vi.spyOn(IdempotencyKey, 'findOne').mockResolvedValue(null);
    const mockRecord = { _id: 'rec_123', key };
    vi.spyOn(IdempotencyKey, 'create').mockResolvedValue(mockRecord as any);
    const updateSpy = vi.spyOn(IdempotencyKey, 'updateOne').mockResolvedValue({} as any);

    const middleware = idempotencyMiddleware();
    await middleware(mockReq, mockRes, mockNext);

    expect(mockNext).toHaveBeenCalled();
    expect(IdempotencyKey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        key,
        status: IdempotencyStatus.PENDING,
        method: 'POST',
      })
    );

    // Simulate controller responding
    mockRes.status(201).json({ id: 'prop_123', status: 'SAVED' });

    expect(mockRes.headers['X-Cache-Lookup']).toBe('MISS');
    expect(mockRes.headers['X-Idempotency-Key']).toBe(key);
    expect(updateSpy).toHaveBeenCalledWith(
      { _id: 'rec_123' },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: IdempotencyStatus.RESOLVED,
          statusCode: 201,
          responseBody: { id: 'prop_123', status: 'SAVED' },
        }),
      })
    );
  });

  it('should replay cached response on retry (cache HIT) without invoking downstream controller', async () => {
    const key = 'test-idempotency-uuid-2';
    mockReq.headers['idempotency-key'] = key;

    const requestHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(mockReq.body))
      .digest('hex');

    const cachedRecord = {
      key,
      status: IdempotencyStatus.RESOLVED,
      method: 'POST',
      requestHash,
      statusCode: 201,
      responseBody: { id: 'prop_999', cached: true },
    };

    vi.spyOn(IdempotencyKey, 'findOne').mockResolvedValue(cachedRecord as any);

    const middleware = idempotencyMiddleware();
    await middleware(mockReq, mockRes, mockNext);

    // Controller must NOT be called
    expect(mockNext).not.toHaveBeenCalled();
    // Cache HIT header set
    expect(mockRes.headers['X-Cache-Lookup']).toBe('HIT');
    expect(mockRes.headers['X-Idempotency-Key']).toBe(key);
    // Cached status and body replayed
    expect(mockRes.status).toHaveBeenCalledWith(201);
    expect(mockRes.json).toHaveBeenCalledWith({ id: 'prop_999', cached: true });
  });

  it('should return 409 Conflict if duplicate request arrives while original is still PENDING', async () => {
    const key = 'test-idempotency-uuid-3';
    mockReq.headers['idempotency-key'] = key;

    const requestHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(mockReq.body))
      .digest('hex');

    const pendingRecord = {
      key,
      status: IdempotencyStatus.PENDING,
      method: 'POST',
      requestHash,
    };

    vi.spyOn(IdempotencyKey, 'findOne').mockResolvedValue(pendingRecord as any);

    const middleware = idempotencyMiddleware();
    await middleware(mockReq, mockRes, mockNext);

    expect(mockNext).not.toHaveBeenCalled();
    expect(mockRes.status).toHaveBeenCalledWith(409);
    expect(mockRes.body.message).toMatch(/currently being processed/);
  });

  it('should return 422 Unprocessable Entity if same key is reused with a different request payload', async () => {
    const key = 'test-idempotency-uuid-4';
    mockReq.headers['idempotency-key'] = key;

    const differentHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ different: 'payload' }))
      .digest('hex');

    const mismatchedRecord = {
      key,
      status: IdempotencyStatus.RESOLVED,
      method: 'POST',
      requestHash: differentHash, // Different from mockReq.body!
    };

    vi.spyOn(IdempotencyKey, 'findOne').mockResolvedValue(mismatchedRecord as any);

    const middleware = idempotencyMiddleware();
    await middleware(mockReq, mockRes, mockNext);

    expect(mockNext).not.toHaveBeenCalled();
    expect(mockRes.status).toHaveBeenCalledWith(422);
    expect(mockRes.body.message).toMatch(/different request payload/);
  });
});
