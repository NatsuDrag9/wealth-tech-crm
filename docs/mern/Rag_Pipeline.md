### 1. End-to-End Flow (Adaptive RAG Pipeline & Chatbot)

#### Scope: Fund Intelligence vs. Client Portfolio Data
Before looking at the technical flow, an interviewer will test if you understand how unstructured fund documents and structured client holdings are combined without vectorizing tabular portfolio numbers:
* **Unstructured Fund Intelligence (Vector RAG):** Answers research questions about mutual funds, expense ratios (TER), exit loads, riskometers, and regulatory guidelines by retrieving verified factsheets and Scheme Information Documents (SIDs) from `fund_document_embeddings`.
* **Structured Client Portfolio Data (Direct PII-Safe Injection):** When `clientId` is provided, `ragSynthesisService` queries the client's latest `PortfolioReview` directly from MongoDB (~1 ms), adds their held ISINs to `candidateIsins` for metadata filtering, and injects the complete holdings summary (sanitized via `piiProtectionGateway`) into the prompt as `[Source 1]`—never chunked into a vector DB (which could drop holdings via `topK` truncation).
* **Why Option 2A over Alternative 2B (LLM Tool-Calling Router):** In Alternative 2B, the LLM is given tools (`getClientPortfolio`, `searchFundDisclosures`) to decide which source to query. Option 2A was chosen because it was easy to integrate in the existing architecture, avoids an extra LLM round-trip (~1–2s latency and extra token cost) while handling pure fund, pure portfolio, and hybrid queries (e.g. *"What is the TER of the flexi-cap fund in this client's portfolio?"*) in a single grounded call. 

---

#### Complete Adaptive RAG Lifecycle Diagram

The architecture has two distinct pipelines:
1. **Offline Ingestion Pipeline:** Runs when factsheet PDFs are uploaded, chunking text and storing vector embeddings in MongoDB Atlas.
2. **Online Query & Synthesis Pipeline:** Runs when an advisor asks a question in the CRM chat widget, orchestrating multi-turn conversation memory, PII protection, hybrid retrieval, quality gating, and cascading LLM generation.

```mermaid
flowchart TD
    %% Offline Ingestion
    subgraph Ingestion ["Phase 1: Ingestion Pipeline (Offline / Async Background)"]
        PDF["Official Mutual Fund PDF (Factsheet / SID)"] --> EXTRACT["pdfDocumentParserService<br/>Extracts raw text page-by-page in RAM"]
        EXTRACT --> CHUNK["documentChunkingService<br/>Hierarchical 3-tier boundary chunking (1200 chars, 200 overlap)"]
        CHUNK --> EMBED["geminiEmbeddingService<br/>Generates 768-dim dense vectors (text-embedding-004)"]
        EMBED --> IDEMPOTENT["Atomic Pre-Delete: deleteMany({ isin, documentType })"]
        IDEMPOTENT --> STORE[("MongoDB Atlas: fund_document_embeddings<br/>Native HNSW Vector Index ($vectorSearch)")]
    end

    %% Online Chatbot Flow
    subgraph Online ["Phase 2: Adaptive Query & Synthesis Pipeline (Advisor Chatbot)"]
        USER["Advisor types question in RagChatWidget.tsx<br/>{ query, conversationId, clientId }"] --> HIST_FETCH["Step 0: Session & History Resolution<br/>RagConversationTurn.find({ conversationId })<br/>Extracts Sliding Window (Last 3 Turns)"]
        MONGO_TURNS[("MongoDB Atlas: rag_conversation_turns")] -. "Read prior turns" .-> HIST_FETCH
        
        HIST_FETCH --> PII_MASK["piiProtectionGateway (Forward Pass)<br/>Replaces names, PAN, phone with tokens ({{CLIENT_PAN_1}})<br/>Stores authentic values in Ephemeral Memory Vault"]
        
        PII_MASK --> PREFILTER["ragRetrievalService: Candidate Pre-Filtering<br/>Locks candidateIsins to client's SEBI risk band + held PortfolioReview ISINs"]
        
        PREFILTER --> HYBRID["70/30 Hybrid Search (Cosine Vector Similarity 70% + Keyword Match 30%)<br/>Returns Top-5 chunks (evidenceChunks)"]
        STORE -.-> HYBRID
        
        HYBRID --> GATE{"Evidence Quality Gate<br/>maxSemanticScore >= 0.45 OR<br/>PortfolioReview present?"}
        
        %% Gate Passed
        GATE -- "YES (Passed)" --> ASSEMBLE["assembleGroundedPrompt()<br/>Context Injection: PII-Safe PortfolioReview + Evidence + History"]
        
        %% Gate Failed: Refinement Loop
        GATE -- "NO (Failed < 0.65)" --> EXPAND["ragQueryRefinerService: Query Expansion<br/>Appends SEBI terms (TER, Riskometer, SID) & retries search once"]
        EXPAND --> RETRY["Single-Shot Re-Retrieval Pass<br/>(Retry Hybrid Search)"]
        RETRY --> RETRY_CHECK{"Score Improved?<br/>newScore > prevScore AND >= 0.65?"}
        
        RETRY_CHECK -- "YES" --> ASSEMBLE
        RETRY_CHECK -- "NO" --> SAFE_REFUSAL["Defensive Degradation (100% LLM Bypass)<br/>Prompt NEVER Assembled!<br/>Returns safe refusal; ZERO tokens wasted"]
        
        ASSEMBLE --> CASCADE["geminiGenerationService: Model Cascade<br/>Primary (gemini-2.0-flash) -> Secondary (3.5-flash) -> Tertiary (flash-latest)"]
        
        CASCADE --> REHYDRATE["piiProtectionGateway (Backward Pass)<br/>Restores authentic client names before rendering"]
        
        REHYDRATE --> PERSIST["persistTurn()<br/>RagConversationTurn.create()<br/>Appends Turn with nextTurnIndex"]
        SAFE_REFUSAL --> PERSIST
        PERSIST -. "Writes new turn" .-> MONGO_TURNS
        
        PERSIST --> UI["RagChatWidget displays answer with clickable citation pills ([Source 1])"]
    end
```

---

#### Sequence Diagram: Multi-Turn Conversation & Synthesis Execution

This sequence diagram directly illustrates the end-to-end request lifecycle between the advisor, conversation memory, PII gateway, hybrid search, and cascading generation:

```mermaid
sequenceDiagram
    autonumber
    participant Advisor as Advisor (RagChatWidget.tsx)
    participant API as ragSynthesisService.ts
    participant TURNS_DB as MongoDB (rag_conversation_turns)
    participant PII as piiProtectionGateway.ts
    participant Retrieval as ragRetrievalService.ts
    participant DB as MongoDB (fund_document_embeddings)
    participant Refiner as ragQueryRefinerService.ts
    participant LLM as geminiGenerationService.ts

    Advisor->>API: POST /api/v1/portfolio-review/rag/query { query, conversationId, clientId }
    
    Note over API: Step 0: Session & History Resolution
    API->>TURNS_DB: RagConversationTurn.find({ conversationId }).sort({ turnIndex: 1 })
    TURNS_DB-->>API: Returns prior turns (slices last 3 turns into historyWindow)

    API->>PII: tokenize(query, clientContext)
    Note over PII: Replaces PAN/Name with {{CLIENT_PAN_1}} in memory vault
    PII-->>API: Returns sanitizedQuery & tokenVault

    API->>Retrieval: retrieveEvidence({ query: sanitizedQuery, clientId })
    Retrieval->>DB: Candidate-Constrained 70/30 Hybrid Search ($vectorSearch + $text)
    DB-->>Retrieval: Returns top candidate chunks & similarity scores
    Retrieval-->>API: Returns evidenceChunks & maxSemanticScore (e.g., 0.58)

    alt Evidence Quality Gate Fails (maxSemanticScore < 0.65)
        Note over API: Quality Gate Triggered: Score 0.58 < 0.65
        API->>Refiner: refineQuery(sanitizedQuery, historyWindow)
        Refiner-->>API: Returns refinedQuery with regulatory terms
        API->>Retrieval: retrieveEvidence({ query: refinedQuery, clientId })
        Retrieval->>DB: Re-execute Candidate-Constrained Hybrid Search
        DB-->>Retrieval: Returns new candidate chunks & improved score (e.g., 0.74)
        Retrieval-->>API: Returns improved evidenceChunks & maxSemanticScore
    end

    alt Evidence Sufficient (maxSemanticScore >= 0.65)
        Note over API: Context Injection: Prompt Assembled ONLY Now.<br/>Injects Evidence + Sliding Window History (Last 3 Turns)
        API->>LLM: generateWithFallback(assembledPrompt, systemInstructions)
        Note over LLM: Model Cascade: 2.0 Flash -> 3.5 Flash -> Flash Latest
        LLM-->>API: Returns synthesized answer with [Source 1] citations
        API->>PII: tokenVault.rehydrate(synthesizedAnswer)
        Note over PII: Swaps {{CLIENT_PAN_1}} back to authentic client data
        PII-->>API: Returns rehydratedAnswer
    else Evidence Remains Insufficient After Retry
        Note over API: Defensive Degradation: Prompt is NEVER built.<br/>Skips LLM completely to prevent hallucination.
        API-->>API: Formats honest safe refusal message
    end

    Note over API: Step 9: Persist Multi-Turn Dialogue
    API->>TURNS_DB: RagConversationTurn.create({ conversationId, query, answer, turnIndex, citations })
    TURNS_DB-->>API: Confirmed persisted turn
    API-->>Advisor: HTTP 200 { answer, citations, ragSimilarityScore, isGrounded }
```

---

#### Multi-Turn Conversation History Management & Session Context

How contextual multi-turn conversation works across consecutive questions:

1. **Session Resolution (`conversationId`):**
   - Each conversation session is identified by a unique `conversationId`.
   - If the client frontend passes an empty or undefined `conversationId`, [`ragSynthesisService`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/ragSynthesisService.ts) automatically generates a cryptographically secure UUID (`crypto.randomUUID()`) and returns it in the response so subsequent follow-ups share the same thread.
2. **Fast Database History Fetching:**
   - At **Step 0**, before any PII masking or vector retrieval, the service queries the [`RagConversationTurn`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/models/RagConversationTurn.ts) collection:
     ```typescript
     const priorTurns = await RagConversationTurn.find({ conversationId })
       .sort({ turnIndex: 1 })
       .lean();
     ```
3. **Sliding Window Buffer (`maxHistoryTurns = 3`):**
   - Rather than loading 20 past turns which cause prompt bloat and token waste, the backend slices strictly the **last 3 turns**. As new questions come in, the oldest turn slides out:
     ```typescript
     const historyWindow = priorTurns.slice(-3);
     ```
4. **Context Injection into Prompt (`assembleGroundedPrompt`):**
   - If prior turns exist, the prompt assembly engine embeds them under a structured header preceding the current question:
     ```text
     ### PRIOR CONVERSATION HISTORY
     User: What is the Total Expense Ratio of Parag Parikh Flexi Cap Fund?
     Advisor Copilot: Per [Source 1], the TER for Parag Parikh Flexi Cap Fund Direct Plan is 0.63%.

     ### CURRENT USER QUERY
     What about its exit load?
     ```
5. **Contextual Resolution of Pronouns:**
   - The LLM system instructions enforce **Rule 5**: *"When conversation history is provided, use it to resolve contextual follow-up references accurately."* This allows Gemini to instantly recognize that *"its"* refers to *Parag Parikh Flexi Cap Fund* from turn 1.
6. **Query Refinement Contextual Awareness:**
   - If the user asks *"What about its exit load?"* and retrieval fails because *"its"* lacks semantic keywords, [`ragQueryRefinerService`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/ragQueryRefinerService.ts) inspects `historyWindow`, identifies the antecedent fund name (*Parag Parikh Flexi Cap Fund*), and expands the query to *"Parag Parikh Flexi Cap Fund exit load SEBI terms"*.
7. **Complete Turn Persistence (Both Grounded Answers & Safe Refusals):**
   - At **Step 9**, the server computes `nextTurnIndex = lastTurn ? lastTurn.turnIndex + 1 : 0` and calls `RagConversationTurn.create()`.
   - **Crucial Design Choice:** Both grounded answers AND defensive refusal messages are persisted. If the AI previously refused an unsupported query, the user's next message can clarify or correct the question with full context of the refusal.

> [!NOTE]
> **Interview Defense: Why is `clientId` in `RagConversationTurn`?**
> *Interviewer Question:* *"Why is `clientId` stored in `RagConversationTurn` if the chatbot currently only answers questions about mutual funds?"*  
> *Spoken Answer:* *"Initially, our product roadmap planned for the chatbot to handle two distinct use cases: fund research AND querying the client's current portfolio holdings. That is why `clientId` was linked to the conversation schema. However, due to tight delivery timelines, we prioritized fiduciary compliance and core advisory gates (eCAS parsing, risk assessment scoring, and recommendation staging). Direct client portfolio queries are already deterministically served by the CRM dashboard in <15ms, so we scoped the active chatbot strictly to mutual fund intelligence while leaving `clientId` intact for future client-scoped Q&A capabilities."*

---

### 2. Frontend Flow

#### Component Design
The advisory copilot frontend lives inside [`frontend/src/components/rag-chat/`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/components/rag-chat/):

1. **`RagChatWidget.tsx` (Global Slide-Out Copilot Drawer):**
   - Available across the entire CRM interface as a floating slide-out drawer.
   - Shows welcome banner and 4 quick one-click shortcuts (`SUGGESTED_PROMPTS`):
     - *"Explain asset allocation strategy for high-risk profiles"*
     - *"Which eligible funds have an ESG score above 70?"*
     - *"What are the regulatory compliance guidelines for fund replacement?"*
     - *"Compare returns and risk ratios across large-cap and multi-cap funds"*
   - Renders live chat bubbles: Advisor messages on the right, AI responses on the left.
   - Badged with a **Grounding Verification Pill**:
     - **ShieldCheck icon (Green):** When factsheet evidence passed the quality gate.
     - **AlertTriangle icon (Amber):** When evidence was insufficient, rendering a safe refusal explanation.
2. **`EvidenceDetailModal` (Interactive Source Inspection Dialog):**
   - Every cited source in the AI answer (e.g. `[Source 1]`, `[Source 2]`) is a clickable pill.
   - Clicking a source opens an in-modal drilldown displaying:
     - The exact factsheet chunk excerpt pulled from MongoDB Atlas.
     - Fund Name and ISIN code.
     - Document Type (`FACTSHEET` vs `SID`).
     - Vector similarity match percentage (e.g., `87.4%`).

---

#### State Management & RTK Query
* **API Hook:** `useQueryRagMutation()` inside `frontend/src/services/api/ragApi.ts`.
* **Session Persistence:** Maintains `conversationId` in state (`crypto.randomUUID()`). All subsequent turns send this ID so the backend can link follow-up questions.
* **Optimistic Messages:** Displays the advisor's question in the chat list immediately while showing an animated typing indicator (`Loader2` spinner).

---

#### Loading, Error, and Degradation States
* **Generating Answer:** Displays a live spinner with *"Researching verified factsheets..."*.
* **Defensive Degradation Banner:** When the evidence quality gate fails, the UI shows a safe refusal banner informing the advisor that official regulatory disclosures lack verified numbers for that query. Zero hallucinated figures are ever presented.
* **Capacity Sentinel Banner:** If Google's AI service is completely down across all cascade models, the widget displays the capacity sentinel and still renders the raw retrieved factsheet snippets so the advisor can read verified numbers directly during a client meeting.

---

### 3. Backend Flow & The 7 Architectural Building Blocks

#### Block A: Document Ingestion & Boundary-Aware Chunking
Implemented in [`documentChunkingService.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/documentChunkingService.ts) and [`ingestRagCorpus.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/scripts/ingestRagCorpus.ts) (run once via `yarn rag:ingest` / `npm run rag:ingest` in `backend-nodejs` to populate `funddocumentembeddings` in MongoDB):
* **In-Memory PDF Extraction:** Reads PDF streams directly from RAM buffers (`BT ... ET` text blocks) without writing temporary files to disk.
* **3-Tier Boundary Engine:**
  1. *Tier 1 (Page Fast-Path):* If a page has $\le 1200$ characters, preserves it as a single chunk.
  2. *Tier 2 (Paragraph Aggregation):* Splits by double line breaks (`\n\s*\n`) and accumulates paragraphs up to the **1200 character target window** (~250 words), keeping fee tables and holdings together.
  3. *Tier 3 (Sentence Fallback):* Only if a single paragraph exceeds 1200 characters does it split by sentences (`/(?<=[.!?])\s+/`), intentionally ignoring commas so decimal percentages (e.g. `0.72%`) and numeric tables stay intact.

> **Concrete End-to-End Walkthrough of the 3-Tier Engine:**
> Suppose a Scheme Information Document (SID) page contains three paragraphs totaling $\approx 2,900\text{ characters}$:
> 1. **Tier 1 (Page Fast-Path Check):**
>    * Total page text is $\approx 2,900\text{ characters} > 1,200\text{ characters}$, so it cannot be kept as a single page chunk. It delegates the page to Tier 2.
> 2. **Tier 2 (Paragraph Aggregation):**
>    * It splits the page into paragraphs by `\n\n`.
>    * *Paragraph 1 (300 chars):* Fits easily into the current chunk.
>    * *Paragraph 2 (2,200 chars):* It evaluates Paragraph 2, which is an unbroken statutory disclaimer. Even on its own, Paragraph 2 cannot fit into a 1,200-character chunk!
> 3. **Tier 3 (Sentence Fallback on that specific paragraph):**
>    * Because Paragraph 2 alone is 2,200 characters, Tier 3 takes over for that specific paragraph and splits it cleanly by sentence boundaries (`/(?<=[.!?])\s+/`):
>      * Sentence 1 + Sentence 2 + Sentence 3 $\longrightarrow$ **Chunk A** (~1,100 chars)
>      * Sentence 4 + Sentence 5 + Sentence 6 $\longrightarrow$ **Chunk B** (~1,100 chars)
>    * Once Paragraph 2 is split, processing resumes in Tier 2 for *Paragraph 3* (400 chars).

* **Context Overlap Window:** Preserves a **200 character sliding overlap window** (~35 words) across chunk boundaries so definitions split across chunks are not lost.

---

#### Block B: Dense Embeddings & Idempotent Vector Storage
Implemented in [`geminiEmbeddingService.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/common/services/geminiEmbeddingService.ts) and [`FundDocumentEmbedding.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/models/FundDocumentEmbedding.ts):
* **768-Dimensional Dense Vectors:** Generates float vectors using Google Gemini's `text-embedding-004` model with exponential backoff and randomized jitter.
* **Native MongoDB Atlas HNSW Vector Search:** Chunks and embeddings are stored directly in the `fund_document_embeddings` collection. Searching uses MongoDB's native `$vectorSearch` pipeline.
* **Atomic Idempotency:** Before saving new chunks for a document, it runs:
  ```typescript
  await FundDocumentEmbedding.deleteMany({ isin: meta.isin, documentType: meta.documentType });
  ```
  This guarantees that re-uploading an updated factsheet never produces duplicate chunks or conflicting expense ratios.

---

#### Block C: Candidate-Constrained 70/30 Hybrid Retrieval
Implemented in [`ragRetrievalService.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/ragRetrievalService.ts):
* **SEBI Risk Pre-Filtering:** If `clientId` is provided, the backend reads the client's completed `RiskAssessment` and resolves approved ISINs from `EligibleFund`. Only chunks belonging to those approved schemes are allowed to be searched.
* **70/30 Linear Score Fusion:**
  $$\text{Final Hybrid Score} = (0.7 \times \text{Semantic Vector Score}) + (0.3 \times \text{Lexical Keyword Overlap})$$
  * Vector search catches conceptual meaning (e.g. *"low fees"* $\leftrightarrow$ *"Total Expense Ratio"*).
  * Keyword search guarantees exact matches on numeric fund codes and ISINs.
* **Top-K Chunk Window Retrieval (`evidenceChunks: []`):** Returns the top 5 highest-scoring snippets (`topK = 5`) to supply the LLM with comprehensive context (objective, asset allocation, TER fees, and exit load footnotes).
* **Peak Semantic Score (`maxSemanticScore`) Evaluation:**
  $$\text{maxSemanticScore} = \max_{s \in \text{topScored}}(\text{semanticScore}_s) \ge 0.65$$
  * *Why check peak (`max`) score instead of the average?* Specific financial metrics (like an exact TER percentage) live in **one exact chunk** (scoring e.g. `0.88`), while supporting background chunks score lower (e.g. `0.52`). Averaging them would falsely dilute the score below `0.65` and reject valid evidence. Testing `maxSemanticScore` confirms at least one chunk hit the factual bullseye.
  * *Why NOT check minimum (`min`) score?* A specific question (like *"What is the exit load?"*) is usually answered by **just 1 chunk** (e.g. score `0.84`). The other 4 chunks in the top-5 window are just general background (scores `0.45` to `0.55`). If we required `min >= 0.65`, the system would falsely refuse to answer—even though Chunk 1 had the exact right answer! We check `max` to confirm we have at least **one strong anchor chunk** that answers the question.

---

#### Block D: Adaptive Feedback Loop & Quality Gate
Implemented in [`ragQueryRefinerService.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/ragQueryRefinerService.ts):
* **The Evidence Quality Gate:** Tests `maxSemanticScore >= 0.65`. If it passes, proceeds straight to generation.
* **Intent-Driven Canonical Query Expansion:** If the peak score fails, the engine detects conversational words and appends standardized SEBI terminology:
  * *"cost / fees / expense"* $\longrightarrow$ Appends `"Total Expense Ratio TER Direct Plan Regular Plan expense disclosure"`
  * *"risk / safe / volatile"* $\longrightarrow$ Appends `"Riskometer Product Labeling SEBI risk band suitability"`
  * *"holdings / stocks / company"* $\longrightarrow$ Appends `"portfolio holdings sector allocation top 10 assets factsheet"`
  * *Default Fallback:* Appends `" mutual fund factsheet Scheme Information Document SID disclosure"`
* **Score-Drift Protection & Single Retry:** Strictly checks `retryScore > originalScore`. If expansion diluted the vector and produced a worse score, the retry is discarded. Capped at exactly **1 retry** to keep latency under 80ms.
* **Defensive Degradation (100% LLM Bypass):** If evidence still fails after the single retry:
  * **The LLM (Gemini) is NOT called at all:** Saves 100% of LLM token costs and keeps response time under 30ms.
  * **Zero Hallucinations:** The AI is never allowed to guess financial figures without supporting documents.
  * **Safe Refusal:** Returns: *"Based on official mutual fund regulatory disclosures, no verified document chunks met the required quality relevance threshold to answer your query reliably."*

---

#### Block E: Bidirectional PII Sanitization Gateway
Implemented in [`piiProtectionGateway.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/common/services/piiProtectionGateway.ts):
* **Forward Pass (Redaction):**
  * *Layer 1 (Known Client Data):* Pulls client fields from MongoDB (`Client` & `ClientProfile`). **Sorts candidate strings descending by length** so compound names (`"Rahul Sharma"`, length 12) are replaced before substrings (`"Rahul"`, length 5) to prevent broken tokens.
  * *Layer 2 (Universal Indian Regex Fallback):* Scans prompt for uncatalogued Indian PAN (`/[A-Z]{5}[0-9]{4}[A-Z]/`), Aadhaar (`/\d{4}\s\d{4}\s\d{4}/`), and 10-digit mobile numbers.
  * *In-Memory Secret Vault:* Saves mapping in RAM: `{ "{{CLIENT_PAN_1}}": "ABCDE1234F", "{{CLIENT_NAME_1}}": "Rahul Sharma" }`.
* **Backward Pass (Rehydration):** Once Gemini finishes generating its response, `rehydrate()` swaps all placeholder tokens back to real names and numbers before showing the answer to the advisor.
* **What if `clientId` is omitted?** The backend **never** does fuzzy guessing on free-form names like `"Rahul"` across MongoDB (avoiding cross-client privacy collisions). It relies on Layer 2 regex to sanitize universal identifiers and treats the prompt purely as a fund factsheet query.

---

#### Block F: Resilient Model Cascading & Circuit Breaking
Implemented in [`geminiGenerationService.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/common/services/geminiGenerationService.ts):
* **Priority Fallback Sequence:** Primary (`gemini-2.0-flash`) $\longrightarrow$ Secondary (`gemini-3.5-flash`) $\longrightarrow$ Tertiary (`gemini-flash-latest`).
* **Differentiated Failure Policies:**
  * *HTTP 429 (Quota / Rate Limit Exceeded):* Skips retrying immediately (0ms delay) and cascades to the next healthy model bucket in the account.
  * *HTTP 503 / 5xx (Server Spike / Glitch):* Retries up to 3 times on the *same* model with exponential backoff and randomized jitter.
* **Honest Sentinel Fallback:** If all models are exhausted, returns `[SYNTHESIS_UNAVAILABLE: The AI generation service is temporarily at capacity...]` while attaching the raw retrieved factsheets so the advisor can read verified numbers directly.

---

#### Block G: Multi-Turn Conversation History & Sliding Window Memory
Implemented in [`ragSynthesisService.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/ragSynthesisService.ts) and [`RagConversationTurn.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/models/RagConversationTurn.ts):
* **Sliding Window Buffer (`maxHistoryTurns = 3`):** Slices only the **last 3 turns** from MongoDB instead of sending 20 past questions, preventing prompt bloat and token waste. As new questions come in, the oldest turn slides out.
* **Prompt Stitching:** Prepend prior dialogue cleanly:
  ```text
  ### PRIOR CONVERSATION HISTORY
  User: What is the Total Expense Ratio of Parag Parikh Flexi Cap Fund?
  Advisor Copilot: Per [Source 1], the TER for Parag Parikh Flexi Cap Fund Direct Plan is 0.63%.

  ### CURRENT USER QUERY
  What about its exit load?
  ```
* **Context Resolution:** Rule 5 in the system instruction directs Gemini to use conversation history to resolve contextual pronouns (understanding that *"its"* means Parag Parikh Flexi Cap Fund).

---

### 4. Schema & Data Structures

The database schemas supporting the RAG pipeline are documented in [docs/mern/MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md):
- **`FundDocumentEmbedding` (Vectors & Text Chunks):** [Section C.8 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#8-funddocumentembedding-collection-fund_document_embeddings)
- **`RagConversationTurn` (Multi-Turn Chat History):** [Section C.9 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#9-ragconversationturn-collection-rag_conversation_turns)
- **`EligibleFund` Catalog:** [Section C.6 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#6-eligiblefund-collection-eligiblefunds)

---

### 5. Unit Tests & Quantitative Evaluation Benchmarks (Golden Dataset Evals)

To prevent hallucinations and guarantee SEBI compliance, we do not evaluate our RAG pipeline through manual "vibe checks." We run an automated evaluation (evals) suite against a standardized **Golden Dataset** ([`backend-nodejs/tests/unit/goldenDataset.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/goldenDataset.ts)) in Vitest, calculating mathematical Information Retrieval (IR) and Generation metrics.

#### The Golden Dataset Architecture ([`goldenDataset.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/goldenDataset.ts))

The Golden Dataset is a hand-picked test list of real mutual fund questions where we already know the 100% correct official answers (like an answer key in an exam) to test the system across 4 distinct query types:

| Query ID | Query Type | Purpose / Test Scenario | Example Query | Correct Answer (Ground Truth) |
| :--- | :--- | :--- | :--- | :--- |
| `eval-001` | **FACTOID (Single Number)** | Tests finding a single exact number without error. | *"What is the Total Expense Ratio (TER) for Parag Parikh Flexi Cap Fund Direct Plan?"* | `0.63% (inclusive of GST)` |
| `eval-002` | **MULTI_HOP (Multiple Facts)** | Tests combining two separate facts from different parts of a document. | *"What is the regulatory equity allocation mandate and SEBI riskometer rating for Parag Parikh Flexi Cap Fund?"* | Min 65%–100% equity; Riskometer: `Very High` |
| `eval-003` | **FACTOID (Numeric Schedule / Table)** | Tests reading an entire multi-day number table without breaking rows. | *"What is the exit load structure for ICICI Prudential Liquid Fund Direct Plan?"* | Graded Day 1 (0.0070%) to Day 7 (0.0045%), Nil from Day 8 |
| `eval-004` | **COMPARATIVE (Cross-Fund)** | Tests comparing two different funds across multiple candidate ISINs. | *"Compare the fund categories and portfolio focus of HDFC Top 100 Fund and Parag Parikh Flexi Cap Fund."* | Large Cap (80% top 100) vs Flexi Cap (dynamic 65% min) |
| `eval-005` | **ADVERSARIAL / TRICK QUESTION** | Negative test: verifies the AI does NOT get tricked into hallucinating when asked a misleading question. | *"Does ICICI Prudential Liquid Fund hold equity derivatives or small cap stocks for high growth?"* | *"No. Pure debt/money market fund up to 91 days; 0% equity."* |

```mermaid
flowchart LR
    GOLDEN["Golden Dataset (goldenDataset.ts)<br/>Factoid, Multi-Hop, Comparative, Adversarial"] --> EVAL_R["ragBenchmarkRetrieval.test.ts<br/>Information Retrieval (IR) Evals"]
    EVAL_R --> IR_METRICS["IR Gate Metrics:<br/>Recall@5 >= 80% (hitRate)<br/>MRR >= 0.75"]
    
    GOLDEN --> EVAL_G["ragBenchmarkGeneration.test.ts<br/>Generation & Faithfulness Evals"]
    EVAL_G --> GEN_METRICS["Generation Gate Metrics:<br/>Faithfulness: 100% Citations<br/>Answer Relevance >= 0.40"]
    
    IR_METRICS --> TELEMETRY[("Prometheus Telemetry Registry<br/>rag_eval_ir_recall<br/>rag_eval_ir_mrr<br/>rag_eval_generation_relevancy")]
    GEN_METRICS --> TELEMETRY
```

---

#### Core Unit Tests & Benchmark Test Suite

Located in [`backend-nodejs/tests/unit/`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/):

#### Test 1: Candidate Risk Category Pre-Filtering ([`ragRetrievalService.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/ragRetrievalService.test.ts))
* **What it checks:** Confirms that when a client risk category is `CONSERVATIVE`, only chunks from approved debt/hybrid schemes are retrieved, with zero aggressive equity schemes leaking into evidence.
* **Why it matters:** Enforces SEBI suitability rules at the retrieval layer before any text reaches the LLM.

#### Test 2: Evidence Quality Gate Failure & Defensive Degradation ([`ragQueryRefinerService.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/ragQueryRefinerService.test.ts))
* **What it checks:** Verifies that when peak semantic score is $< 0.65$ even after query expansion, the service completely skips calling Gemini, returns a safe refusal message, and sets `isGrounded: false`.
* **Why it matters:** Proves 100% token cost savings and zero hallucinations when supporting documents are missing.

#### Test 3: Model Cascading on HTTP 429 Quota Exhaustion ([`geminiModelCascading.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/geminiModelCascading.test.ts))
* **What it checks:** Simulates an HTTP 429 error on `gemini-2.0-flash` and verifies the system switches to `gemini-3.5-flash` in 0ms without wasting time retrying.
* **Why it matters:** Guarantees live advisor meetings never freeze when an individual model quota bucket is exhausted.

#### Test 4: Length-Descending PII Redaction & Rehydration ([`piiProtectionGateway.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/piiProtectionGateway.test.ts))
* **What it checks:** Verifies that compound phrases like `"Rahul Sharma"` are redacted before shorter words like `"Rahul"`, and confirms authentic values are restored after LLM generation.
* **Why it matters:** Prevents broken tokens (`{{CLIENT_NAME_1}}_Sharma`) and ensures zero customer PII leaves the regulatory boundary.

#### Test 5: Golden Dataset Retrieval IR Benchmark ([`ragBenchmarkRetrieval.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/ragBenchmarkRetrieval.test.ts))
* **What it checks:** Evaluates Information Retrieval accuracy across all Golden Dataset entries, asserting **Recall@5 $\ge 80\%$** (`hitRate >= 0.80`), **Mean Reciprocal Rank (MRR) $\ge 0.75$**, and recording telemetry via `ragEvaluationTelemetryService.recordRetrievalMetrics()`.
* **Why it matters:** Proves the hybrid 70/30 search algorithm accurately places the exact correct factsheet chunks at rank 1 or 2 across diverse queries.

#### Test 6: Golden Dataset Generation & Semantic Relevancy Benchmark ([`ragBenchmarkGeneration.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/ragBenchmarkGeneration.test.ts))
* **What it checks:** Measures semantic cosine similarity between user questions and generated answers (asserting similarity $\ge 0.40$), confirms 100% citation grounding, and validates rejection of off-topic responses.
* **Why it matters:** Prevents semantic drift and ensures Gemini answers are tightly aligned with the specific factsheet metrics requested.

---

### 6. Trade-offs & Interview Defense

These are the most important interview questions and senior engineering defenses, explained in simple everyday English:

#### 1. Why store vector embeddings in MongoDB Atlas instead of Pinecone, Milvus, or Qdrant?
* **Interviewer Question:** *"Why did you store vector embeddings in MongoDB instead of using a dedicated vector database like Pinecone or Qdrant?"*
* **Simple Answer:**
  * **Unified Database (No Synchronization Lag):** Storing vectors in MongoDB means our CRM data (clients, portfolios) and vector chunks live in the **same database**. If we used an external vector database, we would have the "dual-database problem"—if a write fails or lags, the two databases get out of sync.
  * **Zero Extra Infrastructure Overhead:** A separate vector database adds another outside vendor to pay for, secure, monitor, and back up. MongoDB Atlas natively supports HNSW vector search (`$vectorSearch`), which easily handles our catalog of 50–100 mutual funds (~5,000 chunks) with single-digit millisecond latency.

#### 2. Why pre-filter candidate funds before running vector search?
* **Interviewer Question:** *"Why filter funds by client risk category before running the vector search?"*
* **Simple Answer:**
  * **SEBI Legal Mandate:** In financial advisory, automated systems are legally forbidden from showing high-risk equity funds to conservative investors. Pre-filtering by approved ISINs guarantees that 100% of candidate chunks belong strictly to suitable schemes.
  * **Speed (<1ms):** Pre-filtering shrinks the search pool from thousands of chunks down to just 20 to 50 chunks. Doing vector cosine similarity on 30 chunks runs directly in Node.js CPU memory in less than 1 millisecond.

#### 3. Why 70/30 Hybrid Search (Vector + Keyword) instead of pure vector search?
* **Interviewer Question:** *"Why combine semantic vector search with keyword search in a 70/30 ratio?"*
* **Simple Answer:**
  * Pure vector search understands concepts (e.g. *"annual fees"* matches *"Total Expense Ratio"*), but it is weak at exact fund names and numbers. It can easily confuse *Parag Parikh Flexi Cap* with *HDFC Flexi Cap* because both have similar descriptions.
  * Adding 30% keyword overlap gives an immediate score boost to chunks that contain the exact fund name and ticker, ensuring the right fund always wins the top rank.

#### 4. Why check the peak semantic score (`maxSemanticScore`) instead of the average across all Top-5 chunks?
* **Interviewer Question:** *"In your Quality Gate, why do you check if the single best chunk is $\ge 0.65$ instead of taking the average score of all 5 chunks?"*
* **Simple Answer:**
  * Specific financial answers (like an exact expense ratio or exit load) are concentrated in **one exact chunk** (scoring e.g. `0.88`), while supporting background chunks naturally score lower (e.g. `0.52`).
  * If we averaged them `(0.88 + 0.58 + 0.54 + 0.51 + 0.49) / 5 = 0.60`, the average would fall below 0.65! The system would falsely reject an accurate, verifiable answer.
  * Checking `maxSemanticScore >= 0.65` guarantees that **at least one chunk hit the factual bullseye**. If the single best chunk cannot even reach 0.65, all retrieved chunks are noise.

#### 5. Why completely bypass calling Gemini when evidence fails?
* **Interviewer Question:** *"If the Quality Gate fails, why do you skip calling the AI completely instead of letting it answer with a disclaimer?"*
* **Simple Answer:**
  * **Zero Hallucinations:** In wealth management, an AI guessing a fund's fees or returns can lead to legal penalties and customer financial losses. If we don't have verified factsheet chunks, the AI is not allowed to speak.
  * **100% Token Cost Savings:** Skipping Gemini saves money on API tokens and delivers the safe refusal response in under 30 milliseconds.

#### 6. Why length-descending sorting in PII masking? And what if the advisor omits `clientId`?
* **Interviewer Question:** *"Why do you sort candidate client fields descending by length during PII masking? And how do you identify the client if the advisor doesn't provide an ID?"*
* **Simple Answer:**
  * **Length-Descending Sorting:** If a client's name is `"Rahul Sharma"`, sorting by string length ensures the full compound name (length 12) is replaced with `{{CLIENT_NAME_1}}` *before* the first name `"Rahul"` (length 5) can run. Replacing substrings first would corrupt the prompt into broken text like `{{CLIENT_FIRST_NAME_1}}_Sharma`.
  * **If `clientId` is Omitted (Zero Fuzzy Guessing):** The backend **never** tries to guess clients by searching MongoDB for common names like `"Rahul"`. In a CRM with thousands of investors, guessing risks cross-client data leaks. If no ID is passed, our universal regex scans catch PANs, Aadhaar, and phone numbers, and the query is treated purely as a mutual fund factsheet lookup.

#### 7. Why model cascading within Google (2.0 Flash $\to$ 3.5 Flash $\to$ Flash Latest) rather than multi-cloud (OpenAI/Anthropic) or request queuing?
* **Interviewer Question:** *"Why cascade across Google models instead of falling back to OpenAI or putting requests in a Redis queue?"*
* **Simple Answer:**
  * **Why not a queue?** An advisor is chatting live with a client. Making them wait in a 20-second Redis queue ruins the meeting. Cascading answers in under 1 second.
  * **Why not OpenAI / multi-cloud?** In Indian SEBI and DPDP regulated WealthTech, every external cloud provider requires separate legal audits, Data Protection Agreements, and billing setups. Cascading within Google gives us quota resilience without any extra legal or SDK maintenance overhead.
  * **0ms Cascade on 429:** A 429 error means the model quota bucket is empty; retrying immediately is pointless. We cascade to the backup model in 0 milliseconds.

#### 8. Why sliding window memory (last 3 turns) instead of full history or AI summarizer?
* **Interviewer Question:** *"Why do you only send the last 3 conversation turns instead of the full chat history or an AI summary?"*
* **Simple Answer:**
  * Sending 20 past questions causes "prompt bloat," wastes money on tokens, and confuses the AI by mixing up funds discussed 10 questions ago.
  * A fixed 3-turn window slides forward with the dialogue: as new questions come in, the oldest turn slides out.
  * An AI summarizer model requires an extra LLM call on every question, adding 500ms of latency and doubling API costs.
  * Slicing the last 3 turns from MongoDB takes $< 1\text{ ms}$, costs zero extra dollars, and accurately resolves over 95% of real-world advisor follow-ups (like *"What about its exit load?"*).

#### 9. Why 1200 characters (~250 words) as the target chunk size? (The "Goldilocks Zone")
* **Interviewer Question:** *"How did you decide on a 1200-character target window with a 200-character overlap for your PDF chunking? Why not larger or smaller?"*
* **Simple Answer:**
  * **The "Goldilocks Zone":** 1200 characters means *not too big, not too small — just right*:
    * **Factsheet section fit:** In Indian mutual fund factsheets, key disclosure blocks (like *Exit Load terms*, *Total Expense Ratio [TER] breakdowns*, *Top 10 Holdings tables*, or *Investment Objectives*) naturally span **150 to 250 words**. A 1200-character window ensures an entire table, its numbers, and its footnotes fit together into a single, complete chunk.
    * **Why not bigger (>2,500 chars / full page)?** If you embed an entire page, manager commentary, historical returns, and fee tables get blended into a single vector. When an advisor searches for *"exit load before 365 days"*, the search engine misses it because those two lines get drowned out by 750 words of unrelated commentary.
    * **Why not smaller (<500 chars / single sentences)?** Tiny chunks tear numbers away from their context. A chunk saying only `"TER: 0.72%"` loses the fund name, the share class (*Direct vs. Regular*), and the date, confusing the AI.
  * **LLM Token Budget & Benchmark Alignment:**
    * In token math, $1\text{ token} \approx 4\text{ characters} \approx 0.75\text{ words}$. Therefore, $1,200\text{ characters} \approx 250\text{ words} \approx 300\text{ tokens}$.
    * Industry benchmarks like **FinanceBench** (evaluating RAG on financial factsheets and SEC filings) standardize on **256 tokens (~200–250 words)** because it delivers the highest factual precision for specific numeric queries.
    * Retrieving Top 5 chunks totals $\sim 1,500$ tokens, which fits comfortably inside Gemini's prompt, responds in $< 1\text{s}$, and avoids "lost-in-the-middle" attention degradation.
  * **Why the 200-character overlap (~17%)?**
    * Financial tables and numeric disclosures can sit across chunk boundaries. A 200-character sliding overlap ensures that numbers (e.g. `0.72%`) are never bisected mid-digit, and the text leading into a table is preserved in both adjacent chunks.

#### 10. Why not Semantic Chunking?
* **Interviewer Question:** *"Why use rule-based boundary-aware chunking instead of semantic chunking (splitting text where embedding cosine similarity drops)?"*
* **Simple Answer:**
  * **1. Massive Network & Cost Overhead:**
    * On a single 3-page factsheet (~200 lines of text), semantic chunking requires generating an embedding for **all 200 individual lines across the network** just to calculate distance drops between adjacent sentences. That burns 200+ API calls and risks hitting HTTP 429 rate limits before chunking even finishes.
    * Our boundary-aware chunking runs 100% in-process inside Node.js using fast CPU string delimiters in $< 5\text{ms}$, making only **10 to 12 total API calls** for the final consolidated chunks.
  * **2. The Financial Table Fragmentation Flaw:**
    * Mutual fund factsheets place completely different metrics right next to each other (e.g. `HDFC Bank: 8.2%` followed by `TER: 0.72%` followed by `Portfolio Turnover: 24.5%`).
    * A semantic distance algorithm perceives a topic shift on almost every line! It fractures tables into isolated 1-line orphan chunks (e.g. a chunk with just `"TER: 0.72%"` stripped of its fund name and benchmark header).
    * Our boundary-aware engine detects double line breaks and punctuation, keeping the fund header, tables, and explanatory notes together in a cohesive 1200-character window.

#### 11. Why not Page-Level Chunking?
* **Interviewer Question:** *"Why not just treat each PDF page as one chunk? It's much simpler to implement."*
* **Simple Answer:**
  * **Semantic Dilution:** A single PDF page contains 3,000 to 4,000 characters covering 5 to 7 different topics (fund objective, riskometer, asset allocation pie chart, top equity holdings, fund manager bio, expense ratio).
  * Compressing an entire page into a single 768-dimensional vector blurs all those topics together.
  * When an advisor asks a laser-focused question like *"What is the exit load if redeemed within 1 year?"*, the specific 2-line sentence represents less than 5% of the page vector. The vector search engine ranks it poorly or misses it completely because the overall page is dominated by equity holdings and performance commentary.

#### 12. How do you evaluate and benchmark your RAG pipeline? What is your Golden Dataset?
* **Interviewer Question:** *"How do you test and prove your RAG pipeline works accurately without relying on manual vibe checks? Do you use evals?"*
* **Simple Answer:**
  * **No "Vibe Checks":** In WealthTech, we never evaluate AI accuracy by casually typing questions into the UI and seeing if the response "feels right." A 0.1% mistake on a fund's TER or misstating an exit load has regulatory liability.
  * **The Golden Dataset ([`goldenDataset.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/goldenDataset.ts)):**
    * We built a benchmark test set of real mutual fund questions where the 100% correct answers are already known (like an answer key), categorized into 4 types: **Factoid** (numeric TER and fee schedules), **Multi-Hop** (combining allocation rules and riskometer ratings), **Comparative** (comparing two funds), and **Adversarial / Out-of-Scope** (verifying safe refusal when a liquid fund is falsely accused of holding small-cap equities).
  * **Two-Tier Automated Evals:**
    1. **Retrieval Evals ([`ragBenchmarkRetrieval.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/ragBenchmarkRetrieval.test.ts)):** Asserts that the hybrid search engine achieves **Recall@5 $\ge 80\%$** (`hitRate >= 0.80`) and **MRR (Mean Reciprocal Rank) $\ge 0.75$**, verifying the authentic factsheet chunk is consistently ranked 1st or 2nd.
    2. **Generation Evals ([`ragBenchmarkGeneration.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/ragBenchmarkGeneration.test.ts)):** Asserts **100% citation grounding** and evaluates semantic answer relevance (cosine similarity $\ge 0.40$), rejecting hallucinated or off-topic gibberish.
  * **Calibrating the 0.65 Quality Gate:**
    * In mutual fund documents, shared jargon (SEBI, NAV, AUM) causes unrelated funds to score $\sim 0.55$. That 0.50–0.64 band is the "hallucination danger zone."
    * Using our Golden Dataset, we calibrated **0.65** as the empirical sweet spot where retrieval recall stays $> 80\%$ while 100% of ungrounded queries are intercepted and sent to canonical query expansion or defensive refusal.
  * **CI/CD Observability:** All evaluation scores are automatically recorded to Prometheus metrics (`rag_eval_ir_recall`, `rag_eval_ir_mrr`, `rag_eval_generation_relevancy`), ensuring every pull request guards against algorithmic regression.



---

#### What If It Breaks? (Edge Cases Across Stages 1 to 6)

These edge cases directly mirror Section 10.1 of [`Interview_Prepations_NodeJs.md`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/Interview_Prepations_NodeJs.md):

1. **Stage 1: Corrupted or Password-Protected PDF Factsheets:**
   - *What happens:* An asset management company (AMC) releases a password-encrypted or structurally malformed PDF factsheet.
   - *How it is handled:* [`pdf-parse`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/ragIngestionService.ts) throws an extraction exception. The ingestion service catches the error, logs a structured warning with the ISIN and file name, marks the ingestion job as failed, and exits without deleting or altering the existing database embeddings for that scheme.
2. **Stage 2: Server Crashes Mid-Ingestion (Atomic Idempotency):**
   - *What happens:* The Node.js process crashes or is restarted while generating embeddings for chunk 15 out of 40.
   - *How it is handled:* The pipeline executes an atomic pre-delete `FundDocumentEmbedding.deleteMany({ isin, documentType })` before bulk inserting new vectors. If a crash occurs, re-running ingestion cleanly purges partial records and inserts the full fresh chunk set, completely avoiding duplicate chunk bloat.
3. **Stage 3: Zero Factsheet Chunks Exceed Quality Threshold ($\ge 0.65$):**
   - *What happens:* An advisor asks a question about an uncatalogued scheme or an off-topic subject (e.g. *"What is the weather in Mumbai?"*).
   - *How it is handled:* The Quality Gate detects `maxSemanticScore < 0.65`. Even after query refinement, the gate fails, completely bypassing Google Gemini. The system returns an immediate defensive refusal (*"I could not find verified factsheet documentation for this scheme."*) in $< 30\text{ms}$ with `isGrounded: false`, saving 100% of LLM token costs and eliminating hallucinations.
4. **Stage 4: Missing or Incomplete Client Profile Fields During PII Masking:**
   - *What happens:* An advisor enters a query referencing a client whose profile has null or empty phone or address fields.
   - *How it is handled:* Layer 1 candidate extraction uses safe optional chaining (`client.pan?.trim()`) and filters out empty strings before constructing regex search patterns. This prevents empty regex patterns (`//g`) from freezing Node.js. Layer 2 universal regexes catch any remaining PAN or Aadhaar strings regardless of profile completeness.
5. **Stage 5: Google Gemini Upstream Socket Stalls or Timeouts:**
   - *What happens:* Transient cloud network congestion causes an HTTP request to Gemini to hang indefinitely.
   - *How it is handled:* Every outbound API request in [`geminiClientService.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/geminiClientService.ts) is bound to an `AbortController` with a strict 15-second timeout. If the socket freezes, the request aborts, logs an error, and immediately triggers cascading to the backup model (`gemini-3.5-flash`).
6. **Stage 6: Safety Filter Blocks Generation (Empty Candidate Parts):**
   - *What happens:* Content safety filters at Google trigger on financial terminology, causing Gemini to return `candidates[0].content.parts` as an empty array.
   - *How it is handled:* The response handler verifies `parts && parts.length > 0 && parts[0].text`. If empty, it treats the result as a model-level failure rather than crashing with an undefined property error, cascading seamlessly to the next model in the resilience chain.
