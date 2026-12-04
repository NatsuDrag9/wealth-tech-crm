import mongoose from 'mongoose';
import { connectDatabase } from '../config/db';
import { fundDocumentIngestionService } from '../modules/portfolioreview/services/fundDocumentIngestionService';
import { logger } from '../common/utils/logger';

const runIngestion = async (): Promise<void> => {
  try {
    await connectDatabase();
    const summary = await fundDocumentIngestionService.ingestAllSources();
    logger.info({ summary }, 'One-time RAG corpus ingestion finished');
    await mongoose.disconnect();
    process.exit(summary.failedDocuments > 0 ? 1 : 0);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.fatal({ error: errorMessage }, 'RAG corpus ingestion script failed');
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
  }
};

runIngestion();
