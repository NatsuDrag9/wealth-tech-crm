# Java Backend — eCAS Parsing, Sample PDF & Advisory Proposals

## Before vs. After Flow Diff (eCAS Upload)

### Before
```mermaid
flowchart LR
    UI[HoldingsTab: clientId + PDF] -->|POST /ecas/upload| C[PortfolioReviewController: bound client_id only -> null]
    C --> S3[S3Service.uploadFile]
    S3 --> R[Return EcasUploadResponse without portfolioReviewId]
```

### After
```mermaid
flowchart LR
    UI[HoldingsTab: clientId + PDF] -->|POST /ecas/upload| C[PortfolioReviewController: binds clientId]
    C --> S3[S3Service.uploadFile]
    C --> DB1[PortfolioReviewService.initiateEcasReview: PROCESSING]
    DB1 -->|202 Accepted + portfolioReviewId| UI
    DB1 -->|@Async| P[EcasParserService: PDFBox 3.0.3 -> ISINs, Units, NAV, CAGR]
    P --> DB2[Save COMPLETED / FAILED PortfolioReview + PortfolioEntry rows]
```

## Endpoints & Services
- **`POST /java-wtc-api/v1/portfolio-reviews/ecas/upload`**:
  - Accepts `file` (`MultipartFile`) and `clientId` (`Long`, optional). Validates `.pdf` extension/MIME type.
  - Persists a `PortfolioReview` in `ReviewStatus.PROCESSING`, triggers `@Async processEcasAsync(reviewId, fileBytes)`, and returns `HTTP 202 Accepted` with `portfolioReviewId`.
- **`POST /java-wtc-api/v1/portfolio-reviews/ecas/generate-sample`**:
  - Uses `EcasSamplePdfService` (**OpenPDF**) to generate a randomized 4–6 fund eCAS PDF (`application/pdf`, `Content-Disposition: attachment`).
- **`EcasParserService`**:
  - Extracts text via `PdfDocumentParserService.extractPages(byte[], String)` (Apache PDFBox 3.0.3), parses CAMS/KFintech/NSDL ISIN blocks (`IN[EF][A-Z0-9]{9}`), computes invested/current values, gain, return %, CAGR, and assigns `HOLD`/`SELL` actions.
- **Advisory Proposal Editing (`PortfolioRecommendation`)**:
  - `AdvisoryTab.tsx` / `RecommendationDiffModal.tsx` re-opens the proposal builder with `stagedRecommendation` and submits via `POST /java-wtc-api/v1/portfolio-recommendations`.
  - `PortfolioRecommendation` retains `generatedDocumentUrl` and `documentS3Key` for `ProposalDetailDrawer` PDF downloads.
