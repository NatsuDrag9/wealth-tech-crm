# Java Backend — Hybrid RAG Pipeline & Local ONNX Embeddings

## Architecture Overview (Generated via Structurizr MCP)

The component architecture below is generated from [workspace.dsl](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/java/architecture/workspace.dsl) using `structurizr-mcp` (`export-mermaid`):

```mermaid
graph LR
  linkStyle default fill:#ffffff

  subgraph diagram ["Component View: WealthTech CRM - Java Backend API"]
    style diagram fill:#ffffff,stroke:#ffffff

    3["Google Gemini API<br/>[Software System]"]
    4["AWS S3 / LocalStack<br/>[Software System]"]

    subgraph 5 ["WealthTech CRM"]
      subgraph 7 ["Java Backend API"]
        8["PortfolioReviewController<br/>[Spring WebMVC]"]
        9["EcasParserService<br/>[Apache PDFBox 3]"]
        10["EcasSamplePdfService<br/>[OpenPDF]"]
        11["PortfolioReviewService<br/>[Spring @Async]"]
        12["RagRetrievalService<br/>[Spring Data JPA]"]
        13["RagSynthesisService<br/>[Spring Service]"]
        14["PiiProtectionGateway<br/>[Security Component]"]
        15["GeminiEmbeddingService<br/>[DJL ONNX Runtime]"]
        16["GeminiGenerationService<br/>[Java HttpClient]"]
        17["Agent Strategies & Tools<br/>[Spring / MCP SDK]"]
      end
      18["PostgreSQL + pgvector<br/>[PostgreSQL 16 + pgvector]"]
      6["React Frontend<br/>[React / TypeScript]"]
    end

    6-. "REST API (eCAS, Reviews, Recommendations)" .->8
    6-. "Queries RAG Copilot" .->13
    6-. "Runs Agentic AI workflows" .->17
    8-. "Initiates async eCAS review" .->11
    8-. "Generates sample eCAS PDF" .->10
    8-. "Uploads raw eCAS PDF" .->4
    11-. "Parses eCAS bytes (@Async)" .->9
    11-. "Persists PortfolioReview & entries" .->18
    13-. "Retrieves candidate-constrained chunks" .->12
    13-. "Tokenizes queries & portfolio context" .->14
    13-. "Generates grounded citations" .->16
    13-. "Reads latest PortfolioReview & turns" .->18
    12-. "Embeds query (768-dim)" .->15
    12-. "Queries pgvector + held ISINs" .->18
    17-. "Calls research_funds_rag" .->13
    17-. "Stages recommendations" .->11
    17-. "Invokes tool-calling cascade" .->16
    16-. "Calls generateContent (with cascade)" .->3
    15-. "Optional Gemini embedContent" .->3
  end
```

---

## Before vs. After Flow Diff (RAG Query & Embeddings)

### Before
```mermaid
flowchart LR
    Q[User Query + clientId] --> E[GeminiEmbeddingService: Gemini API or SHA-256]
    E --> R[RagRetrievalService: RiskAssessment ISINs only]
    R --> G{Quality Gate}
    G -->|Fail| D[Defensive Degradation]
    G -->|Pass| S[RagSynthesisService: PDF chunks only]
```

### After
```mermaid
flowchart LR
    Q[User Query + clientId] --> E[GeminiEmbeddingService: Local ONNX bge-base-en-v1.5 / Gemini / SHA-256]
    E --> R[RagRetrievalService: Held eCAS ISINs + RiskAssessment ISINs]
    R --> P[RagSynthesisService: Prepend PII-safe CLIENT_PORTFOLIO chunk via PiiProtectionGateway]
    P --> G{PDF Evidence OR Portfolio Chunk?}
    G -->|Neither| D[Defensive Degradation]
    G -->|Present| S[Grounded Synthesis + Rehydration]
```

---

## Key Implementation Details

1. **Local 768-dim ONNX Embeddings (`GeminiEmbeddingService.java`)**:
   - Controlled via `gemini.embedding-provider` (`EMBEDDING_PROVIDER`, default `local`) and `gemini.local-embedding-model` (`LOCAL_EMBEDDING_MODEL`, default `BAAI/bge-base-en-v1.5`).
   - Uses **Deep Java Library (DJL)** (`ai.djl.onnxruntime:onnxruntime-engine` + `ai.djl.huggingface:tokenizers`) with L2 normalization to match Node.js `Xenova/bge-base-en-v1.5` 768-dim vectors in `pgvector`.
   - Falls back gracefully to deterministic SHA-256 normalized 768-dim vectors when offline or if the model cannot be downloaded.
2. **One-Time Corpus Ingestion (`RagCorpusIngestRunner.java`)**:
   - Activated via `--spring.profiles.active=ingest`; ingests `assets/rag-sources` via `FundDocumentIngestionService` (using Apache PDFBox 3.0.3) and exits with code `0`/`1`.
3. **Held ISINs + PII-Safe Portfolio Context (`RagRetrievalService.java` & `RagSynthesisService.java`)**:
   - `RagRetrievalService.resolveCandidateIsins` merges held ISINs from the client's latest non-empty `PortfolioReview` with risk-matched `EligibleFund` ISINs.
   - `RagSynthesisService.buildPiiSafePortfolioChunk` formats the latest `PortfolioReview` summary + holdings, tokenizes it through `PiiProtectionGateway` before LLM ingestion, and prepends it as `[Source 1]` (`documentType = CLIENT_PORTFOLIO`).
