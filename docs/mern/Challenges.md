# RAG Chatbot: Challenges & Bugs Resolved

## 1. Empty Vector Store & One-Time Ingestion Script
- **Symptom:** The RAG chatbot refused every fund query with *"no verified document chunks met the required quality relevance threshold"*.
- **Root Cause:** `eligiblefunds` was seeded on server startup (`15` funds), but `fund_document_embeddings` in MongoDB had `0` documents. Corpus ingestion was only exposed via an HTTP `POST` endpoint (`POST /portfolio-reviews/rag/ingest`) rather than a repeatable CLI script.
- **Resolution:**
  - Added a standalone one-time ingestion script ([ingestRagCorpus.ts](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/scripts/ingestRagCorpus.ts)) wired to `yarn rag:ingest` in [package.json](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/package.json), with optional subfolder filtering (e.g., `expenses`, `riskometer`).
  - Documented the one-time setup in [README.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/README.md) and [Rag_Pipeline.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/Rag_Pipeline.md).

---

## 2. Compressed PDF Streams Parsed as Binary Garbage
- **Symptom:** Ingestion produced `1,155` chunks for a single factsheet and `161` chunks for a 2-page riskometer PDF. Gemini reported that the retrieved sources *"consist entirely of unparsed binary stream code"*.
- **Root Cause:** [pdfDocumentParserService.ts](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/pdfDocumentParserService.ts) scanned raw PDF bytes with a `/BT[\s\S]*?ET/g` regex without decompressing `FlateDecode` streams, falling back to stripping control characters from raw binary bytes.
- **Resolution:** Replaced the raw binary fallback with `pdftotext` (`execFileSync`) for `%PDF-` inputs while keeping plain-text handling for non-PDF buffers. This reduced the entire 20-PDF corpus (`43 MB`) to **`1,919` clean text chunks** (`1,495` stored in `fund_document_embeddings` after idempotent replacement) and dropped ingestion time from hours to ~23 minutes on CPU.

---

## 3. Embedding Rate Limits vs. Local CPU/RAM Constraints
- **Symptom:** Using `gemini-embedding-001` on Gemini Free Tier hit `HTTP 429 RESOURCE_EXHAUSTED` after `30,000` tokens/minute (`retryDelay: ~39s`). Short exponential backoff (`0.5s–2s`) caused `GeminiEmbeddingService` to fall back to deterministic SHA-256 hash vectors, breaking semantic retrieval.
- **Constraints:** Target dev machine is CPU-only (Intel i5-7200U, 2 cores / 4 threads, `7.7 GiB` RAM with `~1.6 GiB` available), making heavy local model servers like Ollama impractical.
- **Resolution:**
  - Added `RetryInfo.retryDelay` parsing and configurable `GEMINI_EMBEDDING_RATE_LIMIT_DELAY_MS` (`55000` ms default) in [environment.ts](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/config/environment.ts) and [geminiEmbeddingService.ts](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/common/services/geminiEmbeddingService.ts).
  - Added an in-process **768-dim** local ONNX embedding provider (`EMBEDDING_PROVIDER=local`, `Xenova/bge-base-en-v1.5` quantized `q8` via `@huggingface/transformers`, 512-token context window fitting 1,200-char chunks cleanly) with `RAG_SIMILARITY_THRESHOLD` calibrated to `0.45` for local mode.
  - Kept live generation on Gemini (`gemini-3.8-flash` → `gemini-3.5-flash` fallback cascade on `503`/timeouts).

---

## 4. ISIN Mismatch & Filename Metadata Ordering
- **Symptom:** Even with embeddings present, `retrieveEvidence()` failed to match `Parag Parikh Flexi Cap Fund` chunks during candidate pre-filtering, and multiple schemes overwrote each other's chunks.
- **Root Cause:**
  1. [eligibleFundSeeder.ts](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/seeders/eligibleFundSeeder.ts) seeded Parag Parikh Flexi Cap Fund with `INF879O01018`, whereas [fundDocumentIngestionService.ts](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/fundDocumentIngestionService.ts), agent tools, and `backend-java` used `INF879O01019`.
  2. In `inferMetadataFromFilename()`, `base.includes('PPFAS')` was evaluated before `HYBRID`, `ELSS`, `LIQUID`, `ARBITRAGE`, and `DYNAMIC`, causing all `ppfas_*` filenames to map to `INF879O01019` and overwrite each other during `deleteMany({ isin, documentType })`.
- **Resolution:**
  - Fixed the seeded ISIN to `INF879O01019` in [eligibleFundSeeder.ts](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/seeders/eligibleFundSeeder.ts) and MongoDB `eligiblefunds`.
  - Reordered `inferMetadataFromFilename()` in [fundDocumentIngestionService.ts](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/fundDocumentIngestionService.ts) to match specific scheme keywords before the generic `PPFAS`/`FLEXI` fallback.

---

## 5. Frontend `clientId` Coercion & Unformatted Markdown Responses
- **Symptom:**
  1. Client-scoped RAG queries sent `clientId: null` to `backend-nodejs`.
  2. Synthesized answers rendered as a single collapsed paragraph showing raw `###`, `**`, and `*` characters.
- **Root Cause:**
  1. [ragApi.ts](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/services/api/ragApi.ts#L66) coerced `clientId` with `Number(body.clientId)`, turning MongoDB ObjectId strings into `NaN` (`null`).
  2. [RagChatWidget.tsx](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/components/rag-chat/RagChatWidget.tsx) rendered `{message.text}` as a plain React text node without a Markdown renderer or `white-space: pre-wrap`.
- **Resolution:**
  - Updated [ragApi.ts](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/services/api/ragApi.ts#L66) to only cast `clientId` to `Number` when `backend-java` is active.
  - Added pure-React Markdown rendering (`renderFormattedMessage` / `renderInlineMarkdown`) in [RagChatWidget.tsx](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/components/rag-chat/RagChatWidget.tsx) and `.rag-chat-drawer__md*` styles in [RagChatWidget.scss](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/components/rag-chat/RagChatWidget.scss) for headings, bullet lists, bold/italic text, and dividers.
