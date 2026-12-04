import dotenv from 'dotenv';
import path from 'path';

// Load environment variables from backend-nodejs/.env
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const embeddingProvider = (process.env.EMBEDDING_PROVIDER || 'local').toLowerCase();

export const config = {
  port: parseInt(process.env.PORT || '5000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  apiPrefix: process.env.API_PREFIX || '/nodejs-wtc-api/v1',
  mongoUri: process.env.MONGO_URI || 'mongodb://localhost:27017/wealthtech_crm',
  jwtSecret: process.env.JWT_SECRET || 'wealthtech_crm_super_secret_jwt_key_dev_2026',
  jwtExpiry: process.env.JWT_EXPIRY || '15m',
  refreshTokenExpiry: process.env.REFRESH_TOKEN_EXPIRY || '7d',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  uploadDir: process.env.UPLOAD_DIR || 'uploads',
  aws: {
    region: process.env.AWS_REGION || 'us-east-1',
    endpoint: process.env.AWS_ENDPOINT || 'http://localhost:4566',
    s3Bucket: process.env.S3_BUCKET_NAME || 'wealthtech-crm-documents',
    accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'test',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'test',
    forcePathStyle: process.env.AWS_FORCE_PATH_STYLE !== 'false',
  },
  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    apiBaseUrl: process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/models',
    embeddingModel: process.env.GEMINI_EMBEDDING_MODEL || 'text-embedding-004',
    generationModel: process.env.GEMINI_GENERATION_MODEL || 'gemini-2.0-flash',
    fallbackModels: (process.env.GEMINI_FALLBACK_MODELS || 'gemini-3.5-flash,gemini-flash-latest')
      .split(',')
      .map((m) => m.trim())
      .filter((m) => m.length > 0),
    generationTemperature: parseFloat(process.env.GEMINI_GENERATION_TEMPERATURE || '0.1'),
    connectTimeoutMs: parseInt(process.env.GEMINI_CONNECT_TIMEOUT_MS || '15000', 10),
    requestTimeoutMs: parseInt(process.env.GEMINI_REQUEST_TIMEOUT_MS || '30000', 10),
    maxRetries: parseInt(process.env.GEMINI_MAX_RETRIES || '3', 10),
    baseDelayMs: parseInt(process.env.GEMINI_BASE_DELAY_MS || '500', 10),
    // Gemini Free Tier (gemini-embedding-001) enforces a 30,000 tokens/min quota and returns a ~39-50s
    // RetryInfo delay on HTTP 429; 55s default lets the 1-minute sliding window reset cleanly.
    embeddingRateLimitDelayMs: parseInt(process.env.GEMINI_EMBEDDING_RATE_LIMIT_DELAY_MS || '55000', 10),
    embeddingProvider,
    localEmbeddingModel: process.env.LOCAL_EMBEDDING_MODEL || 'Xenova/bge-base-en-v1.5',
  },
  rag: {
    topK: parseInt(process.env.RAG_TOP_K || '5', 10),
    similarityThreshold: parseFloat(
      process.env.RAG_SIMILARITY_THRESHOLD || (embeddingProvider === 'local' ? '0.45' : '0.65')
    ),
    maxHistoryTurns: parseInt(process.env.RAG_MAX_HISTORY_TURNS || '3', 10),
    sourcesPath: process.env.RAG_SOURCES_PATH || '../assets/rag-sources',
  },
};
