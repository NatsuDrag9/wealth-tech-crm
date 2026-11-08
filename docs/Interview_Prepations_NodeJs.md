# Interview Preparation Guide - NodeJS Backend

This document captures project interview questions, authoritative answers, key code references from the WealthTech CRM Node.js codebase, and **critical architectural trade-offs** that senior interviewers frequently probe or push back on.

---

## Product Overview & Elevator Pitch

**WealthTech CRM** is an end-to-end advisory platform built for wealth management firms and investment advisors. It digitizes the entire client advisory journey into six core features:

1. **Client Management (List & Profile):** Advisors manage their entire client roster with KYC compliance status, contact details, and assigned Relationship Managers.
2. **User Management & RBAC:** Fine-grained role-based access control where admins manage users, teams/groups, and permissions (e.g., who can create clients vs. approve reviews).
3. **Risk Assessment:** A structured questionnaire that calculates an investor's risk score and maps them to a category (Conservative, Moderate, or Aggressive)—a mandatory regulatory requirement before giving advice.
4. **Portfolio Review:** Advisors upload client eCAS statements (PDF). The system parses current holdings, calculates financial metrics (CAGR, absolute returns), and tags underperforming schemes as **SELL** vs. **HOLD**.
5. **Portfolio Recommendation (with 2 Flows):**
   - **`REPLACE_FUNDS` Flow:** Specifically liquidates the funds marked as **SELL**, calculates the exit proceeds, and replaces them with suitable schemes matching the client's risk score.
   - **`NEW_PORTFOLIO` Flow:** For fresh capital investment, the system builds an optimal target portfolio from scratch using approved schemes.
6. **Autonomous AI Copilot (LangChain & LangGraph):** Built using **LangChain** tool abstractions, a **LangGraph** state machine, and Google Gemini. The agent runs an autonomous loop to fetch client KYC, inspect portfolio holdings, search approved fund factsheets via hybrid RAG, and stage an editable draft recommendation for the advisor to review and approve before generating client-ready PDFs.

---

## NodeJS Backend

### Table of Contents
0. [Layered Architecture & End-to-End Request Flow (Frontend to Database)](#0-layered-architecture--end-to-end-request-flow-frontend-to-database)
1. [Authentication & JWT Lifecycle (First Login, Bearer Token, HttpOnly Refresh Cookie)](#1-authentication--jwt-lifecycle-first-login-bearer-token-httponly-refresh-cookie)
2. [Adaptive RAG Pipeline Architecture & End-to-End Pipeline Flow (Ingestion, Hybrid Search & Quality Gates)](#2-adaptive-rag-pipeline-architecture--end-to-end-pipeline-flow-ingestion-hybrid-search--quality-gates)
3. [Agentic AI Architecture, LangGraph State Management & DB Execution Boundaries](#3-agentic-ai-architecture-langgraph-state-management--db-execution-boundaries)
4. [Data Privacy, SEBI/DPDP Compliance & Bidirectional PII Tokenization](#4-data-privacy-sebidpdp-compliance--bidirectional-pii-tokenization)
5. [MongoDB Schema Design & Indexing Strategies (Sparse & Compound Indexes)](#5-mongodb-schema-design--indexing-strategies-sparse--compound-indexes)
6. [Fine-Grained RBAC Middleware (Role vs. Permission & DB Trade-off)](#6-fine-grained-rbac-middleware-role-vs-permission--db-trade-off)
7. [eCAS Statement Processing, S3 Storage & SEBI Advisory Compliance Gates](#7-ecas-statement-processing-s3-storage--sebi-advisory-compliance-gates)
8. [Risk Assessment End-to-End Flow & State Machine (IN_PROGRESS to COMPLETED)](#8-risk-assessment-end-to-end-flow--state-machine-in_progress-to-completed)
9. [Concurrency & Atomic Operations (Race Conditions & High-Throughput Safety)](#9-concurrency--atomic-operations-race-conditions--high-throughput-safety)
10. [Architectural and Implementation Defense](#10-architectural-and-implementation-defense)
   - [10.1 RAG Deepdive (Stages 1 to 6)](#101-rag-deepdive-stages-1-to-6)
     - [Stage 1: Document Ingestion & Boundary-Aware Chunking](#stage-1-document-ingestion--boundary-aware-chunking)
     - [Stage 2: Dense Embeddings & Idempotent Vector Storage](#stage-2-dense-embeddings--idempotent-vector-storage)
     - [Stage 3: Hybrid Retrieval & Candidate Filtering](#stage-3-hybrid-retrieval--candidate-filtering)
     - [Stage 4: Query Refinement Loop & Defensive Degradation](#stage-4-query-refinement-loop--defensive-degradation)
     - [Stage 5: Bidirectional PII Sanitization Gateway](#stage-5-bidirectional-pii-sanitization-gateway)
     - [Stage 6: Resilient Model Cascading & Circuit Breaking](#stage-6-resilient-model-cascading--circuit-breaking)
   - [10.2 Agentic AI Architecture & Tooling Framework](#102-agentic-ai-architecture--tooling-framework)
     - [10.2.1 LangGraph StateGraph Orchestration & DB Staging](#1021-langgraph-stategraph-orchestration--db-staging)
     - [10.2.2 The 5 Core Advisory Tools & Schema Validation](#1022-the-5-core-advisory-tools--schema-validation)
   - [10.3 Core Backend](#103-core-backend)
     - [10.3.0 Layered Architecture & Request Processing Pipeline](#1030-layered-architecture--request-processing-pipeline)
     - [10.3.1 Authentication & JWT Lifecycle](#1031-authentication--jwt-lifecycle)
     - [10.3.2 Fine-Grained RBAC Middleware](#1032-fine-grained-rbac-middleware)
     - [10.3.3 MongoDB Schema Design & Indexing Strategies](#1033-mongodb-schema-design--indexing-strategies)
     - [10.3.4 eCAS S3 Upload Pipeline & SEBI Advisory Gates](#1034-ecas-s3-upload-pipeline--sebi-advisory-gates)

---

### 0. Layered Architecture & End-to-End Request Flow (Frontend to Database)

#### Question
> **Describe the end-to-end request processing flow of your Node.js backend starting from the frontend. How does the application implement layered architecture (Controller, Service, Repository), how do middlewares enforce security and idempotency, and how are errors and responses handled?**

#### Comprehensive Answer

##### 1. Layered Architecture Overview
The Node.js backend adheres strictly to **Separation of Concerns (SoC)** by decoupling HTTP presentation, business logic, data persistence, and cross-cutting concerns:
- **Middleware Pipeline (`src/common/middleware/`):** Intercepts requests for logging (Pino), Prometheus metrics, CORS, body parsing, JWT authentication, permission verification (RBAC), transport idempotency, wire format serialization, and centralized error handling.
- **Controller Layer (`src/modules/*/controllers/`):** Handles HTTP-specific duties—parsing headers, path params, query strings, and body payloads; invoking validators; delegating to domain services; and formatting HTTP status codes. Controllers are wrapped in `asyncHandler` to safely catch unhandled rejections.
- **Service Layer (`src/modules/*/services/`):** Contains pure, reusable business logic, validation rules (e.g. unique PAN/email checks, investor risk compliance gates), entity mapping, and workflow orchestration. It remains independent of Express HTTP primitives (`req`, `res`).
- **Repository / Data Access Layer (`src/modules/*/models/`):** Uses Mongoose schemas as repositories to interact with MongoDB. Defines strongly typed schema constraints, compound/sparse indexes, virtual fields, and atomic operators (`findOneAndUpdate`, `$set`, `$push`).

##### 2. Step-by-Step Request Flow & Lifecycle

The request flow across the application layers is:

1. **The frontend sends an API request** carrying credentials (Bearer JWT), an optional idempotency key, and request data.
2. **The router matches the request** to the appropriate module route and controller.
3. **Authentication middleware verifies the user's JWT**, and authorization middleware checks the required permissions for the action.
4. **Idempotency middleware prevents duplicate processing** of supported requests by checking for existing or in-flight operations.
5. **The controller validates the request** and passes the input data to the service layer.
6. **The service layer executes the business logic** (validation rules, integrity checks, and calculations) and calls the repository.
7. **The repository interacts with MongoDB** using Mongoose models to execute the query or write operation and returns the result.
8. **The controller sends the API response** back to the client. Any errors thrown during processing are passed to centralized error-handling middleware.

This separation keeps routing, business logic, and database operations independent and easier to maintain.

##### 3. Architectural Defense & Senior Trade-offs
- **Why Separate Controller and Service?**
  - Keeps HTTP routing, status codes, and request parsing completely isolated from business rules. The service functions can be invoked by HTTP controllers, background workers, LangGraph AI agent tools (`clientTool.ts`), or CLI seeders without simulating mock HTTP requests.
- **Why Mongoose as Repository instead of custom Abstract Repository classes?**
  - Mongoose models already implement the Data Mapper / Active Record pattern with built-in schema validation, middleware hooks, and query builders. Writing custom wrappers (`class ClientRepository`) for basic CRUD adds boilerplate indirection without tangible benefit in a TypeScript MongoDB architecture.
- **Why Global `errorHandler` and `asyncHandler` vs try-catch in every controller?**
  - Eliminates redundant try-catch boilerplate in every controller method.
  - Ensures zero unhandled promise rejections crash the Node.js event loop.
  - Guarantees 100% consistent error response schemas across all endpoints.

---

### 1. Authentication & JWT Lifecycle (First Login, Bearer Token, HttpOnly Refresh Cookie)

#### Question
> **How does authentication work in your Node.js backend? How is the first login processed, how is the JWT access token delivered and injected into request headers, and how does the token refresh API work?**

#### Comprehensive Answer

##### 1. First Login Processing (`POST /auth/login`)
- **Credential Extraction:** The user submits `{ email, password }` in the request body.
- **Query with Explicit Password Selection:** In Mongoose, the `password` field is configured with `select: false` so that standard queries never expose password hashes. During login, `authController.ts` explicitly asks for it via `.select('+password')`:
  ```typescript
  const user = await User.findOne({ email: email.toLowerCase() })
    .select('+password')
    .populate({ path: 'role', populate: { path: 'permissions' } });
  ```
- **BCrypt Hash Verification:** The candidate password is authenticated using `bcrypt.compare(password, user.password)`.
- **Dual-Token Generation:**
  - **Access Token:** Short-lived (**15 minutes** default), signed with `JWT_SECRET`, containing only `{ email }` as subject payload to minimize token size.
  - **Refresh Token:** Long-lived (**7 days** default), signed with `JWT_SECRET`, containing `{ email }`.

##### 2. Token Delivery & Header Injection Boundary
- **Refresh Token Delivery (HttpOnly Cookie):**
  The server sets the refresh token directly as an HTTP cookie:
  ```typescript
  res.cookie('refreshToken', refreshToken, {
    httpOnly: true,                         // Blocks JavaScript access (XSS immune)
    secure: config.nodeEnv === 'production',// HTTPS only in production
    sameSite: 'strict',                     // Mitigates CSRF attacks
    maxAge: 7 * 24 * 60 * 60 * 1000,        // 7 days
  });
  ```
- **Access Token Delivery (JSON Body):**
  The `accessToken` is returned in the response payload:
  ```json
  {
    "accessToken": "eyJhbGciOiJIUzI1NiIs...",
    "tokenType": "Bearer",
    "role": "ADMIN",
    "permissions": ["CLIENT_CREATE", "PORTFOLIO_REVIEW_STAGE"],
    "user": { "id": "...", "email": "advisor@wealthtech.com", "fullName": "Rahul Sharma" }
  }
  ```
- **How the JWT is Set in Headers on Subsequent Requests:**
  - The backend does **not** set request headers. The **frontend client** stores the access token in memory/auth state and attaches it to the HTTP header for every subsequent protected API call:
    `Authorization: Bearer <accessToken>`
  - On the backend, `authMiddleware.authenticate` reads `req.headers.authorization`, verifies the HMAC-SHA256 signature, decodes the email, and queries MongoDB to attach `req.user` and permissions.

##### 3. How the Refresh Token API Works (`POST /auth/refresh`)
When the 15-minute access token expires, the client calls `POST /api/v1/auth/refresh`:

```mermaid
sequenceDiagram
    autonumber
    participant Client as Frontend Client
    participant API as Node.js Backend (/auth/refresh)
    participant DB as MongoDB

    Note over Client: 15-minute Access Token expires
    Client->>API: POST /auth/refresh (Browser automatically sends Cookie: refreshToken=...)
    API->>API: Extract req.cookies.refreshToken & verifyToken()
    API->>DB: User.findOne({ email: decoded.email })
    DB-->>API: Confirms user still exists and is active
    API->>API: generateAccessToken(user.email) (New 15-minute token)
    API-->>Client: Returns HTTP 200 { accessToken: "new_token...", tokenType: "Bearer" }
    Note over Client: Continues advisory session with zero interruption
```

1. **Automatic Cookie Transmission:** The browser automatically attaches the `refreshToken` cookie.
2. **Signature Verification:** `verifyToken(refreshToken)` checks cryptographic integrity. If expired or forged, throws `AppError('Refresh token is required', 401)`.
3. **Database Account Verification:** Confirms the user account still exists in MongoDB and has not been deleted or suspended.
4. **Issue New Access Token:** Emits a fresh 15-minute `accessToken`, returning it in the response body.

##### 3.1 Token Expiration Scenarios: Access Token vs. Refresh Token (The 401 Behavior)
From the backend API's perspective, both expired access tokens and expired refresh tokens throw a `TokenExpiredError`, which our centralized `errorHandler.ts` converts into an **`HTTP 401 Unauthorized`**. 

However, from the frontend application and user experience perspective, the handling is completely different:

1. **When ONLY the Access Token expires (every 15 min):**
   - **The backend returns a 401.**
   - **The frontend silently catches it behind the scenes via `baseQueryWithReauth`.**
   - **It requests a fresh access token using the HttpOnly cookie and retries the original request.**
   - **The user experiences zero interruption or logout.**
2. **When the Refresh Token expires (after 7 days):**
   - **The backend's `/auth/refresh` endpoint returns a 401.**
   - **The frontend fails to refresh, triggers `dispatch(logout())`, and redirects the user to `/login` with a session expired message.**

##### 4. Logout Session Termination (`POST /auth/logout`)
- The server clears the cookie via `res.clearCookie('refreshToken', { httpOnly: true, sameSite: 'strict' })`, permanently terminating the session in the client's browser.

##### 5. Corresponding Frontend Flow & Silent Re-Auth Mutex (`baseApi.ts`)

In the frontend, authentication state and token refresh are handled seamlessly across Redux and RTK Query:

```
[Protected Page / API Call]
             │
             ▼
    Does request fail with 401?
             │
      ┌──────┴──────┐
      │ NO          │ YES (15-min Access Token Expired)
      ▼             ▼
[Normal Render]  baseQueryWithReauth (baseApi.ts)
                    │
                    ├─► Check refreshPromise mutex:
                    │     • If null: Initialize POST /auth/refresh
                    │     • If in-flight: Await same shared promise
                    │
                    ├─► Refresh SUCCESS (200):
                    │     • dispatch(setCredentials({ accessToken, user }))
                    │     • Replay original failed request with new Bearer token
                    │
                    └─► Refresh FAILED (401 - Expired > 7 days):
                          • dispatch(logout()) -> Resets Redux auth state
                          • RouteGuard (RoutesWithGuard.tsx) catches !isAuthenticated
                          • Redirects user to /login with state: { from: location }
```

1. **In-Memory Credential Security (`authSlice.ts`):**
   - The frontend **never stores access tokens in `localStorage` or `sessionStorage`** to prevent XSS token theft.
   - The 15-minute `accessToken`, user profile, and permission array reside purely in Redux memory (`state.auth.accessToken`).
2. **Concurrent-Safe 401 Interception (`baseApi.ts`):**
   - All RTK Query API calls pass through `baseQueryWithReauth`.
   - When an access token expires, multiple parallel queries (e.g. loading client details, risk score, and portfolio holdings simultaneously) all receive `401 Unauthorized` at the same time.
   - A module-scoped singleton promise (`refreshPromise`) acts as a **mutex synchronization lock**:
     - The first 401 triggers the `/auth/refresh` HTTP call with `{ credentials: 'include' }` (sending the HttpOnly cookie).
     - The remaining 401s attach to the existing `refreshPromise` rather than firing duplicate refresh requests.
3. **Session Invalidation & Navigation Guard (`RoutesWithGuard.tsx`):**
   - If the refresh token has expired (after 7 days), the refresh fails with 401.
   - `baseApi.ts` catches this failure, clears in-flight promises, and executes `api.dispatch(logout())`.
   - `authSlice` resets `isAuthenticated = false`.
   - The React router's `RouteGuard` immediately redirects the browser to `/login`, preserving the advisor's current URL in navigation state so they return to their active screen upon re-login.

#### Code References
- **Frontend Auth & RTK Query:**
  - `frontend/src/services/api/baseApi.ts`
  - `frontend/src/store/slices/authSlice.ts`
  - `frontend/src/components/generics/RoutesWithGuard.tsx`
  - `frontend/src/modules/auth/Login.tsx`
- **Auth Controller & Token Handlers:** `backend-nodejs/src/modules/auth/controllers/authController.ts`
- **Auth Routes:** `backend-nodejs/src/modules/auth/routes/authRoutes.ts`
- **JWT Utilities (Sign & Verify):** `backend-nodejs/src/common/utils/jwt.ts`
- **User Password Hashing Hook:** `backend-nodejs/src/modules/usermanager/models/User.ts`

---

### 2. Adaptive RAG Pipeline Architecture & End-to-End Pipeline Flow (Ingestion, Hybrid Search & Quality Gates)

#### Question
> **How does the RAG (Retrieval-Augmented Generation) pipeline work in your Node.js backend? How is document ingestion handled, how do vector and keyword searches work together, and how does the system adapt when initial search results are poor to prevent hallucinations?**

#### Comprehensive Answer

##### 1. Architectural Philosophy: Why Adaptive RAG?
In wealth management and financial advisory, a naive linear RAG pipeline (*Query $\longrightarrow$ Search Once $\longrightarrow$ Generate*) is dangerous. If the initial database search retrieves irrelevant chunks or misses exact fund codes, passing those chunks to an LLM leads to hallucinations, misquoted Total Expense Ratios (TER), or incorrect risk suitability claims.

Our Node.js backend implements an **Adaptive RAG architecture** (incorporating Corrective RAG / CRAG principles). The system:
1. **Pre-filters fund candidates** by SEBI regulatory risk suitability before vector search.
2. **Combines dense vector embeddings with lexical keyword matching** (70/30 linear score fusion) in MongoDB.
3. **Grades retrieved evidence at runtime** using an Evidence Quality Gate (0.65 threshold).
4. **Dynamically rewrites queries** using canonical regulatory vocabulary if evidence is weak, re-retrieving with score-drift protection.
5. **Safely refuses to answer (Defensive Degradation)** without calling the LLM if evidence remains insufficient, completely eliminating hallucination liability.

##### Critical Architectural Scope: RAG Fund Intelligence vs. Client CRM Data
A fundamental architectural principle in our CRM is the strict boundary between **unstructured public regulatory intelligence** and **private client records**:
- **The RAG Chatbot ONLY queries mutual fund documents:** It searches exclusively across the `fund_document_embeddings` collection in MongoDB (factsheets, Scheme Information Documents [SIDs], Total Expense Ratio [TER] tables, and SEBI Riskometers).
- **The RAG Chatbot NEVER retrieves client information:** It does not query or expose client portfolio balances, transaction histories, or KYC records.
- **What happens if an RM asks about a client's portfolio in the chatbot?**
  If an advisor asks *"What is Rahul Sharma's portfolio summary?"* or *"What are this client's holdings?"*, the search engine finds zero matching factsheet chunks. The similarity score falls far below the 0.65 Quality Gate threshold, triggering **Defensive Degradation**—the LLM is completely bypassed, and the chatbot safely replies:
  > *"Based on official mutual fund regulatory disclosures, no verified document chunks met the required quality relevance threshold (0.65) to answer your query reliably. Please refine your search or specify a particular fund scheme."*
- **Why this boundary matters:** Client portfolios are private, structured transactional records. Querying them via an unstructured vector search engine risks cross-client data leakage, wastes embedding tokens, and creates hallucination liabilities on sensitive financial balances. Direct CRM dashboard queries handle client data deterministically.

---

##### 2. Complete End-to-End Adaptive RAG Pipeline Architecture

```mermaid
flowchart TD
    subgraph Ingestion ["Phase 1: Ingestion Pipeline (Offline / Async Background)"]
        PDF["Fund Factsheet / SID (PDF)"] --> PARSE["pdfDocumentParserService<br/>Buffer Stream Object Parsing"]
        PARSE --> CHUNK["documentChunkingService<br/>1200 char window / 200 overlap<br/>Boundary-Aware Delimiters"]
        CHUNK --> EMBED["geminiEmbeddingService<br/>text-embedding-004 (768-dim)"]
        EMBED --> MONGO_WRITE[("MongoDB Atlas<br/>fund_document_embeddings<br/>Compound & Text Indexes")]
    end

    subgraph Query ["Phase 2: Adaptive Query & Synthesis Pipeline (Online / Synchronous)"]
        USER["Advisor / Copilot Query<br/>{ query, conversationId, clientId }"] --> HIST_FETCH["Step 0: Session & History Resolution<br/>RagConversationTurn.find({ conversationId })<br/>Extracts Sliding Window (Last 3 Turns)"]
        MONGO_TURNS[("MongoDB Atlas<br/>rag_conversation_turns")] -. "Read prior turns" .-> HIST_FETCH

        HIST_FETCH --> PII_FWD["piiProtectionGateway.tokenize()<br/>Forward Pass: Redacts PAN, Aadhaar, Name<br/>Saves in Ephemeral Memory Vault"]
        PII_FWD --> CAND["resolveCandidateIsins()<br/>SEBI Suitability Pre-Filtering"]
        CAND --> HYBRID["ragRetrievalService.retrieveEvidence()<br/>70% Dense Vector + 30% Lexical Text Index"]
        MONGO_WRITE -.-> HYBRID

        HYBRID --> GATE{"Evidence Quality Gate<br/>maxSemanticScore >= 0.65?"}

        %% Quality Gate Passed Path
        GATE -- "YES (Passed >= 0.65)" --> ASSEMBLE["assembleGroundedPrompt()<br/>Prompt Generated HERE!<br/>Stitches Query + Chunks [Source 1..N] + History Window"]
        HIST_FETCH -. "Injects prior turns" .-> ASSEMBLE

        %% Quality Gate Failed Path (Adaptive Feedback Loop)
        GATE -- "NO (Failed < 0.65)" --> REFINE["ragQueryRefinerService.refineQuery()<br/>Canonical Regulatory Query Expansion"]
        REFINE --> RETRY["Single-Shot Re-Retrieval Pass<br/>(Retry Hybrid Search)"]
        RETRY --> DRIFT{"Score Improved?<br/>newScore > prevScore AND >= 0.65?"}

        DRIFT -- "YES (Score Improved)" --> ASSEMBLE
        DRIFT -- "NO (Still Weak / Score Drift)" --> DEFENSE["Defensive Degradation<br/>Prompt NEVER Assembled!<br/>Safe Refusal (Zero LLM Calls)"]

        ASSEMBLE --> SYNTH["geminiGenerationService<br/>Model Cascading:<br/>2.0 Flash -> 3.5 Flash -> Flash Latest"]

        SYNTH --> PII_BWD["piiProtectionGateway.rehydrate()<br/>Backward Pass: Restores Client Identity"]
        PII_BWD --> PERSIST["persistTurn()<br/>RagConversationTurn.create()<br/>Appends Turn with nextTurnIndex"]
        DEFENSE --> PERSIST
        PERSIST -. "Writes new turn" .-> MONGO_TURNS
        PERSIST --> CITE["Format Source Citations"]
        CITE --> RESP(["Final Grounded Advisory Response"])
    end
```

> [!IMPORTANT]
> **When Exactly is the Prompt Generated?**  
> Notice in the flowchart above that `assembleGroundedPrompt()` runs **strictly after** the Evidence Quality Gate is satisfied—**never** immediately after the first `retrieveEvidence()`.  
> - **If the initial search fails the gate (< 0.65):** The query is first refined and re-retrieved. If the evidence *still* fails after the retry, **no prompt is ever assembled**, and the LLM is completely bypassed (Defensive Degradation). This eliminates wasted CPU string concatenation and guarantees zero hallucination risk.  
> - **Only when evidence passes (>= 0.65):** The prompt is generated by assembling the PII-sanitized query, the surviving verified factsheet chunks (tagged `[Source 1]`, `[Source 2]`), and the recent conversation history turns (retrieved in Step 0).

---

##### 3. Sequence Diagram: Online Query & Synthesis Lifecycle

```mermaid
sequenceDiagram
    autonumber
    actor Advisor as Relationship Manager / Advisor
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

    alt Evidence Quality Gate FAILED (Score < 0.65)
        Note over API: Score 0.58 < 0.65 threshold. Initiating Adaptive Refinement Loop
        API->>Refiner: refineQuery(sanitizedQuery)
        Note over Refiner: Detects intent ("fees") & appends SEBI canonical terms ("Total Expense Ratio TER")
        Refiner-->>API: Returns refinedQuery
        API->>Retrieval: retrieveEvidence({ query: refinedQuery })
        Retrieval->>DB: Second-pass Hybrid Search
        DB-->>Retrieval: Returns updated chunks & new score (e.g., 0.82)
        Retrieval-->>API: Returns improved evidence (Score 0.82 >= 0.65)
    end

    alt Evidence is Sufficient (Passed Quality Gate)
        Note over API: assembleGroundedPrompt(sanitizedQuery, evidenceChunks, historyWindow)<br/>Prompt generated HERE with prior turns injected!
        API->>LLM: generateGroundedResponse(systemInstruction, groundedPrompt)
        Note over LLM: Model Cascade: 2.0 Flash -> 3.5 Flash (with fallback on 429)
        LLM-->>API: Returns synthesized answer with [Source 1] citations
        API->>PII: tokenVault.rehydrate(synthesizedAnswer)
        Note over PII: Swaps {{CLIENT_PAN_1}} back to authentic client data
        PII-->>API: Returns rehydratedAnswer
    else Evidence Remains Insufficient After Retry
        Note over API: Defensive Degradation: Prompt is NEVER built.<br/>Skips LLM completely to prevent hallucination.
        API-->>API: Formats honest safe refusal message
    end

    Note over API: Step 9: Persist Multi-Turn Dialogue
    API->>TURNS_DB: RagConversationTurn.create({ conversationId, turnIndex, userQuery, answer, isGrounded })
    TURNS_DB-->>API: Turn saved in rag_conversation_turns

    API-->>Advisor: HTTP 200 { answer, citations, ragSimilarityScore, isGrounded }
```

---

##### 4. The 7 Architectural Building Blocks of the Adaptive RAG Flow

###### A. Document Ingestion & Boundary-Aware Chunking (`documentChunkingService.ts`)
- **PDF Extraction:** Reads native PDF object streams page-by-page directly from memory buffers (`BT ... ET` text blocks) without writing temporary files to disk, converting the stream into clean text per page.
- **Hierarchical Boundary Chunking:** Uses a 3-tier fallback engine:
  1. *Tier 1 (Page Fast-Path):* Preserves pages $\le 1200$ characters as single whole chunks.
  2. *Tier 2 (Paragraph Aggregation):* Splits by double line breaks (`\n\s*\n`) and accumulates paragraphs up to the **1200 character target window** (~250 words), keeping metric tables and comma-separated holdings together.
  3. *Tier 3 (Sentence Fallback):* Only if a single paragraph exceeds 1200 characters does it split by sentences (`/(?<=[.!?])\s+/`), intentionally ignoring commas so numeric lists and decimal figures (e.g. `0.72%`) stay intact.
  - *Contextual Continuity Overlap:* Keeps a **200 character sliding overlap window** (~35 words) across chunk boundaries.

###### B. Dense Embeddings & Vector Storage (`geminiEmbeddingService.ts`, `FundDocumentEmbedding.ts`)
- **Embedding Generation:** Generates 768-dimensional dense vectors using Google Gemini's `text-embedding-004` model with exponential backoff and jitter.
- **Unified MongoDB Storage:** Stores chunks as individual documents in the `fund_document_embeddings` collection, leveraging MongoDB Atlas native HNSW vector search (`$vectorSearch`). This avoids the network latency, extra SaaS costs, and distributed consistency overhead of maintaining a separate vector database.
- **Atomic Idempotency:** Re-ingesting an updated fund document executes an atomic `deleteMany({ isin, documentType })` before bulk-inserting new embeddings, preventing duplicate chunk proliferation.

###### C. Candidate-Constrained 70/30 Hybrid Retrieval (`ragRetrievalService.ts`)
- **SEBI Candidate Pre-Filtering:** Resolves the client's completed Risk Profile and filters candidate ISINs *before* vector search. This guarantees that an advisor is only presented with fund disclosures matching the client's regulatory risk band (Conservative, Moderate, Aggressive).
- **Linear Score Fusion:** Computes a composite relevance score for each chunk:
  $$\text{Final Score} = (0.7 \times \text{Semantic Vector Similarity}) + (0.3 \times \text{Lexical Keyword Score})$$
- **KISS Rationale:** Vector search captures conceptual meaning (e.g., *"safe"* $\leftrightarrow$ *"capital preservation"*), while keyword search guarantees exact matches on numeric fund codes and ISINs. This CPU-based fusion runs in $< 1\text{ ms}$, avoiding the 300ms–800ms latency penalty and operational complexity of external neural cross-encoders.
- **Top-K Chunk Window Retrieval (`evidenceChunks: []`):**
  - Slices the top-K highest-scoring chunks (default: `topK = 5`, capped at `20`) sorted descending by hybrid score.
  - *Why return multiple chunks instead of only the #1 chunk?* Complex investment advisory questions demand multi-angle factual context. For instance, explaining fund suitability requires the fund objective chunk, the asset allocation chunk, the TER fee table chunk, and the exit load footnote chunk. Returning the top-5 window supplies `assembleGroundedPrompt()` with comprehensive context to construct numbered citations (`[Source 1]`, `[Source 2]`, ... `[Source 5]`).
- **Peak Relevance (`maxSemanticScore`) Quality Gate Evaluation:**
  - Even though the service packages and returns the full top-K window in `evidenceChunks`, the **Evidence Quality Gate** specifically tests the **single peak semantic score**:
    $$\text{maxSemanticScore} = \max_{s \in \text{topScored}}(\text{semanticScore}_s) \ge 0.65$$
  - *Why check peak score instead of averaging all top-K chunks?* In mutual fund disclosures, a specific answer (like an exact TER percentage) is concentrated in **one exact chunk** (scoring e.g. `0.88`), while supporting background chunks naturally score lower (e.g. `0.52`). Averaging them `(0.88 + 0.55 + 0.52 + 0.48 + 0.45) / 5 = 0.576` would dilute the score below the `0.65` threshold and falsely reject valid evidence. Testing `maxSemanticScore` confirms that at least one chunk hit the factual bullseye; if the peak score cannot even reach `0.65`, all retrieved chunks are insufficient noise.

###### D. The Adaptive Feedback Loop: Quality Gate & Query Refinement (`ragQueryRefinerService.ts`)
- **The Evidence Quality Gate:** Validates that the peak retrieved chunk meets the minimum similarity threshold of **`0.65`** (`maxSemanticScore >= 0.65`). If the peak score fails, the entire evidence window is rejected as insufficient to prevent LLM hallucinations.
- **Intent-Driven Canonical Query Expansion:** If the gate fails, the service detects conversational words and appends standardized SEBI terminology:
  - *"cost / fees / expense"* $\longrightarrow$ Appends `"Total Expense Ratio TER Direct Plan Regular Plan expense disclosure"`
  - *"risk / safe / volatile"* $\longrightarrow$ Appends `"Riskometer Product Labeling SEBI risk band suitability"`
  - *"holdings / stocks / company"* $\longrightarrow$ Appends `"portfolio holdings sector allocation top 10 assets factsheet"`
  - *"hybrid / conservative / debt"* $\longrightarrow$ Appends `"Parag Parikh Conservative Hybrid Fund asset allocation debt equity SID"`
  - *"tax / elss / 80c"* $\longrightarrow$ Appends `"Parag Parikh ELSS Tax Saver Fund 3 year lock-in equity SID"`
  - *Why "Parag Parikh" specifically in these two rules?* The reference document corpus stored in MongoDB (`fundDocumentIngestionService.ts`) uses real Scheme Information Documents (SIDs) from PPFAS (Parag Parikh Mutual Fund) as the benchmark dataset. Appending the exact fund title that already exists in the database ensures the retry finds the exact matching chunks in MongoDB. (In a production setup with many fund houses, this can be generalized to `"Conservative Hybrid Fund asset allocation debt equity SID"` or dynamically use the client's selected scheme).
- **Default Fallback for Unmatched Queries (`GENERAL_CANONICAL_EXPANSION`):** If the advisor asks a question that does not match any of the above keywords (e.g., general operational or administrative questions), the code executes a default `else` block that appends `" mutual fund factsheet Scheme Information Document SID disclosure"` and runs the database search one more time.
- **Score-Drift Protection & Single Retry:** The system strictly checks `retryScore > originalScore`. If the expanded query diluted the vector and produced a worse score, the retry is discarded. The retry limit is strictly locked to **1** to cap latency under 80ms.
- **Defensive Degradation When Evidence Still Fails (Safe Refusal & Total LLM Bypass):** If the search score remains below threshold after retry (for example, the question is off-topic or documents are missing):
  - **The LLM (Gemini) is NOT called at all:** The backend completely skips calling the AI model, saving 100% of LLM token costs and keeping response time under 30ms.
  - **Zero Hallucinations:** The AI is never allowed to guess or invent financial data when there is no supporting document.
  - **Safe refusal message:** The system immediately returns: *"Based on official mutual fund regulatory disclosures, no verified document chunks met the required quality relevance threshold to answer your query reliably. To prevent ungrounded information, please refine your search."*
  - **Observability tracking:** Sets `isGrounded: false`, returns an empty citations array `[]`, and increments `rag_synthesis_total{grounded="false"}` in Prometheus metrics.

###### E. Bidirectional PII Sanitization Gateway (`piiProtectionGateway.ts`)
- **DPDP & SEBI Compliance:** Prevents sensitive customer identities (PAN, Aadhaar, phone, name) from leaving the regulatory boundary or being processed on third-party cloud LLMs.
- **Two-Layer Forward Pass:** Layer 1 (known client profile fields sorted longest-first) + Layer 2 (universal regex fallback for Indian PAN, Aadhaar, and mobile numbers). Replaces sensitive data with surrogate tokens (`{{CLIENT_PAN_1}}`) and stores the mapping in a temporary, frozen in-memory vault.
- **Backward Pass:** Once the LLM generates the answer, `tokenVault.rehydrate()` instantly restores authentic client values before the response is shown to the advisor.
- **Deep Dive: Is `clientId` Mandatory in the First Prompt? How Does MongoDB Identify the Client vs. Handle Free-Form Names/Addresses?**
  - **`clientId` is Optional (`clientId?: string`):** An advisor can query general fund data (e.g., *"What is the TER of Parag Parikh Flexi Cap Fund?"*) without selecting or passing any client ID.
  - **If `clientId` IS Provided:** `ragSynthesisService.ts` executes `Client.findById(clientId)` and `ClientProfile.findOne({ client: client._id })` in MongoDB. In `piiProtectionGateway.ts` (Layer 1), it extracts known attributes (`firstName`, `lastName`, `email`, `phone`, `pan`, `addressLine`, `pincode`). During the **sorting phase**, candidates are sorted **descending by string length** (`candidates.sort((a, b) => b.value.length - a.value.length)`) so composite strings (e.g., `"Rahul Sharma"`) are redacted before substrings (`"Rahul"`), storing mappings in an ephemeral vault. In `ragRetrievalService.ts`, `clientId` queries `RiskAssessment.findOne` to filter candidate mutual funds strictly to the client's approved SEBI risk band.
  - **If `clientId` is NOT Provided (e.g., advisor enters a non-unique name or address):**
    - **Zero Fuzzy Guessing:** The backend intentionally **refuses to do fuzzy text searches across MongoDB** for client names or addresses (e.g., searching for `"Rahul"` or `"Mumbai"`). In a CRM with thousands of investors, querying `"Rahul"` produces multiple matches; guessing or picking one risks catastrophic cross-client data leakage and privacy violations.
    - **Layer 2 Universal Regex Safety Net:** The prompt is never sent raw to Gemini. Layer 2 regex scans detect and redact universal identifiers (PAN, Aadhaar, 10-digit mobile, and email) into surrogate tokens (`{{CLIENT_PAN_1}}`).
    - **Candidate Fund Retrieval Fallback:** Without a client risk profile, retrieval falls back to searching across all active approved funds (`EligibleFund.find({ isActive: true })`), treating the query purely as a regulatory factsheet lookup.

###### F. Resilient Model Cascading & Circuit Breaking (`geminiGenerationService.ts`)
- **Priority Cascade:** Routes prompts through an ordered fallback sequence: Primary (`gemini-2.0-flash`) $\longrightarrow$ Secondary (`gemini-3.5-flash`) $\longrightarrow$ Tertiary (`gemini-flash-latest`).
- **Differentiated Failure Policies:** 
  - *HTTP 429 (Quota Exhausted):* Skips retrying immediately (0 ms delay) and cascades to the next fallback model whose quota bucket is healthy.
  - *HTTP 503 / 5xx (Server Spike):* Retries up to 3 times on the *same* model with exponential backoff and randomized jitter.
- **Honest Sentinel Fallback:** If all models are exhausted, returns `[SYNTHESIS_UNAVAILABLE: The AI generation service is temporarily at capacity...]` while delivering the raw retrieved factsheets so the advisor can review verified numbers directly.

###### G. Multi-Turn Conversation History & Sliding Window Memory (`ragSynthesisService.ts`, `RagConversationTurn.ts`)
- **The Problem in Simple Words:** LLMs are completely stateless. Every API call is brand new. If an advisor asks *"What is the expense ratio of Parag Parikh Flexi Cap Fund?"* and then follows up with *"What about its exit load?"*, the AI has no memory of the first question and has no idea what *"its"* refers to.
- **How It Works (Window Buffer Memory):**
  1. **Session Tracking (`conversationId`):** Every chat request carries a `conversationId`. If the advisor hasn't started a session yet, Node.js automatically generates a unique session ID (`crypto.randomUUID()`).
  2. **Fast Database Lookup:** The backend fetches past messages from the `rag_conversation_turns` collection in MongoDB, sorted by turn number (`turnIndex`).
  3. **Sliding Window Buffer (`maxHistoryTurns = 3`):** Instead of sending 20 past questions, the server slices only the **last 3 turns**.
  4. **Stitching History into the Prompt (`assembleGroundedPrompt`):** The server prepends this history under a clean section header inside the final prompt:
     ```text
     ### PRIOR CONVERSATION HISTORY
     User: What is the Total Expense Ratio of Parag Parikh Flexi Cap Fund?
     Advisor Copilot: Per [Source 1], the TER for Parag Parikh Flexi Cap Fund Direct Plan is 0.63%.

     ### CURRENT USER QUERY
     What about its exit load?
     ```
  5. **System Instructions for Context Resolution:** The AI system prompt includes Rule 5: *"When conversation history is provided, use it to resolve contextual follow-up references accurately."* This tells Gemini to look at the prior turn to know that *"its"* means Parag Parikh Flexi Cap Fund.
  6. **Auto-Saving the Turn:** After Gemini answers and client PII is restored, `ragSynthesisService` automatically persists the new question and answer to MongoDB (`turnIndex + 1`) so it is ready for the next follow-up.
- **Why This Design? (Choices & Trade-offs):**
  - *Why not send the entire chat history (e.g. all 20 turns)?* Long chat histories cause "prompt bloat," waste tokens, slow down generation, and confuse the AI by mixing up details of funds discussed 10 questions ago.
  - *Why not use an AI summarizer model for past history?* Having an LLM summarize past conversation turns requires an extra AI API call on every user question. That adds 400ms–800ms of lag and doubles API costs. Slicing the last 3 turns from MongoDB takes $< 1\text{ ms}$, costs zero extra API dollars, and accurately answers over 95% of real-world advisor follow-ups.

> [!NOTE]
> **Interview Defense / Why is `clientId` in `RagConversationTurn`? (Simple English):**  
> If an interviewer asks: *"Why is `clientId` linked to `RagConversationTurn` if the chatbot only answers questions about mutual funds?"*  
> **Defense:** *"At first, I planned for the chatbot to do two things: answer questions about mutual funds AND answer questions about a client's portfolio. That is why I linked `clientId` to this model.*  
> *However, because of tight deadlines, I had to focus on the main features first (reading eCAS PDFs, calculating risk scores, and generating portfolio proposals). I did not have time to finish the client portfolio Q&A feature. So right now, the chatbot only answers questions about mutual funds."*

---

##### 5. Corresponding Frontend Flow & Evidence Inspection (`RagChatWidget.tsx`)

In the frontend, the Adaptive RAG pipeline powers the **AI Advisory Copilot Widget** ([`RagChatWidget.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/components/rag-chat/RagChatWidget.tsx)):

```
[Advisor in CRM Interface]
             │
             ├─► Opens RagChatWidget.tsx (Global Floating AI Drawer)
             │
             ├─► Submits Fund / Advisory Query -> useQueryRagMutation()
             │        │
             │        ▼ (Backend runs 6-stage Adaptive RAG: PII Redaction -> Hybrid Search -> Quality Gate)
             │
             ├─► Case A: Evidence Quality Gate PASSED (>= 0.65)
             │     ├─ Displays synthesized answer with verified factsheet citations ([Source 1])
             │     ├─ Badged with Grounding Verification Pill (ShieldCheck icon)
             │     └─ Clicking citation opens EvidenceDetailModal:
             │          • Renders authentic chunk text, ISIN, fund name, and similarity score %
             │
             └─► Case B: Defensive Degradation / Insufficient Evidence (< 0.65)
                   ├─ Renders safe refusal banner with AlertTriangle icon
                   ├─ Informs advisor that factsheets lack verified metrics
                   └─ ZERO hallucinated numbers or false ratios presented
```

1. **Global Copilot Widget (`RagChatWidget.tsx`):**
   - Available across the entire CRM interface as a slide-out assistant.
   - Provides one-click prompt shortcuts (`SUGGESTED_PROMPTS`) for fund comparison, expense ratios, and asset allocation audits.
2. **Interactive Evidence Inspection (`EvidenceDetailModal`):**
   - Whenever an answer cites supporting documentation, the citation pills (e.g. `[Source 1]`) are clickable.
   - Clicking a source opens an in-modal drilldown displaying:
     - The exact factsheet chunk excerpt pulled from MongoDB Atlas.
     - Document type (`FACTSHEET` vs `SID`).
     - Vector similarity match percentage (e.g. `87.4%`).
3. **Multi-Turn Chat History Synchronization:**
   - Follow-up questions maintain context across turns using the sliding window memory (`maxHistoryTurns = 3`) managed by `ragConversationTurn.ts`.

---

##### 6. Code References
- **Frontend RAG Components:**
  - `frontend/src/components/rag-chat/RagChatWidget.tsx`
  - `frontend/src/services/api/ragApi.ts`
- **Ingestion & Parsing:** `backend-nodejs/src/modules/portfolioreview/services/pdfDocumentParserService.ts`
- **Chunking Engine:** `backend-nodejs/src/modules/portfolioreview/services/documentChunkingService.ts`
- **Vector Embedding Service:** `backend-nodejs/src/common/services/geminiEmbeddingService.ts`
- **Embedding Storage Schema:** `backend-nodejs/src/modules/portfolioreview/models/FundDocumentEmbedding.ts`
- **Hybrid Retrieval Service:** `backend-nodejs/src/modules/portfolioreview/services/ragRetrievalService.ts`
- **Query Refinement Engine:** `backend-nodejs/src/modules/portfolioreview/services/ragQueryRefinerService.ts`
- **PII Protection Gateway:** `backend-nodejs/src/common/services/piiProtectionGateway.ts`
- **Resilient Generation Service:** `backend-nodejs/src/common/services/geminiGenerationService.ts`
- **Conversation History Schema:** `backend-nodejs/src/modules/portfolioreview/models/RagConversationTurn.ts`
- **End-to-End Synthesis Orchestrator:** `backend-nodejs/src/modules/portfolioreview/services/ragSynthesisService.ts`

> [!TIP]
> For the deep-dive architectural defense of each of these 6 stages using the **6 W's Framework** (including Vitest unit test specifications, Prometheus metrics, and realistic failure edge cases), see **[10.1 RAG Deepdive (Stages 1 to 6)](#101-rag-deepdive-stages-1-to-6)**.

---

### 3. Agentic AI Architecture, LangGraph State Management & DB Execution Boundaries


#### Question
> **In your Node.js backend, how does the Autonomous Advisory Agent work? How does the system maintain state across multiple sequential tool executions when LLMs are stateless, and what is the exact execution boundary between the LLM and your MongoDB database?**

#### Comprehensive Answer

##### 1. The Core Architectural Reality: Stateless LLM vs. Stateful Backend
- **LLM APIs (e.g. Gemini 2.0 Flash) are 100% stateless HTTP endpoints (`POST :generateContent`).** The model does not maintain an active session, memory chip, or database connection between HTTP requests.
- **State is completely owned and persisted by our Node.js runtime using LangGraph's `StateGraph`.**
- LangGraph maintains an ongoing, cumulative `messages` array (`BaseMessage[]`) via an accumulator reducer:
  $$\text{messages}_{\text{new}} = \text{messages}_{\text{previous}} \mathbin{\Vert} \text{new\_messages}$$
- In each reasoning turn, our Node.js backend serializes the entire conversation history into the `contents` field of the HTTP payload sent to Gemini. Gemini "knows" the history solely because the backend re-submits the full transcript on every turn.

##### 2. Who Makes the Database Call? (The Execution Boundary)
- **The LLM NEVER touches or connects to MongoDB.** It has no database drivers or network socket access.
- The LLM acts purely as a **reasoning and planning engine** that emits structured JSON tool requests (`functionCall`).
- The **Node.js runtime acts as the secure execution engine**:
  1. LangGraph's `agentReasoningNode` receives the JSON tool call from Gemini.
  2. Transition routing delegates execution to `toolExecutionNode`.
  3. `toolExecutionNode` calls `toolRegistry.executeTool(toolName, args, context)`.
  4. The tool executes domain business logic (e.g., `clientService.getClientById()`), which performs a Mongoose query (`Client.findById()`) against MongoDB.
  5. The resulting MongoDB document is sanitized, packaged into a `ToolMessage` (role: `function`), appended to LangGraph's state, and passed back to Gemini on the next turn.

```mermaid
sequenceDiagram
    autonumber
    participant LLM as Google Gemini API (Stateless)
    participant Node as LangGraph (toolExecutionNode)
    participant Registry as toolRegistry.ts
    participant Tool as clientTool.ts
    participant Service as clientService.ts
    participant DB as MongoDB

    LLM-->>Node: Returns JSON: { functionCall: { name: "getClientDetails", args: { clientId: "..." } } }
    Note over Node: Node.js parses tool name & arguments
    Node->>Registry: toolRegistry.executeTool("getClientDetails", args)
    Registry->>Tool: clientTool.execute(args)
    Tool->>Service: clientService.getClientById(clientId)
    Service->>DB: Client.findById(clientId) (Mongoose query)
    DB-->>Service: Returns MongoDB Document
    Service-->>Tool: Client Data
    Tool-->>Registry: Cleaned JSON output
    Registry-->>Node: Returns toolResult
    Note over Node: Packages result into a ToolMessage (role: "function")
    Node->>LLM: Re-sends cumulative transcript with new tool result in next turn
```

##### 2.1 Scope & Role of the AI Agent: Recommendation Rebalancing vs. General Q&A
A common interview point of confusion is assuming the AI Agent is a conversational chatbot where an RM can ask general questions like: *"What's the portfolio summary of this client?"*.

In our architecture:
- **The AI Agent is a Task-Oriented Autonomous Coordinator, NOT a conversational Q&A bot:** It is engineered specifically to execute the **Portfolio Recommendation Rebalancing Flows (`REPLACE_FUNDS` and `NEW_PORTFOLIO`)**.
- **It does NOT answer general questions about client portfolios:** The agent is not designed to chat about a client's general balances or ad-hoc account queries.

##### 3.1 LangGraph State Machine & Tool Registry Architecture

The following diagram illustrates how the LangGraph cyclical state machine coordinates the 5 domain tools, connects to the MongoDB database boundary, and integrates with the human Relationship Manager (HITL) feedback loop:

```mermaid
flowchart TD
    RM["Relationship Manager (Human Advisor)<br/>Submits Client Advisory Goal or Adjustment Feedback"] --> START(["START"])
    START --> ARN["agentReasoningNode<br/>(Gemini 2.0 Flash Function Calling & Planning)"]

    ARN --> SC{"shouldContinue()<br/>Conditional Routing"}

    SC -- "Tool Call Requested" --> TEN["toolExecutionNode<br/>(Node.js Sandbox Dispatcher)"]
    SC -- "isFinished OR MAX_STEPS (8) OR Missing Risk Profile" --> END_NODE(["END (Workflow Converged / Compliance Halt)"])

    TEN --> TR["Tool Registry (toolRegistry.ts)<br/>Schema Validation & Safe Error Isolation"]

    subgraph Tools ["Autonomous Tool Registry (5 Specialized Tools)"]
        T1["1. getClientDetails<br/>(KYC & Client Profile)"]
        T2["2. getRiskProfile<br/>(SEBI Risk Category Suitability)"]
        T3["3. getPortfolioHoldings<br/>(eCAS Holdings & SELL Proceeds)"]
        T4["4. searchEligibleFunds<br/>(Stage 3 Hybrid RAG Search)"]
        T5["5. stageDraftProposal<br/>(Allocation Math & Compliance Validation)"]
    end

    TR --> T1
    TR --> T2
    TR --> T3
    TR --> T4
    TR --> T5

    subgraph DB ["MongoDB Read-Only Boundary"]
        M1[("Read: Client & Profile")]
        M2[("Read: RiskAssessment")]
        M3[("Read: PortfolioReview")]
        M4[("Read: EligibleFund & Factsheets")]
    end

    T1 -.-> M1
    T2 -.-> M2
    T3 -.-> M3
    T4 -.-> M4
    T5 -.-> RAM["In-Memory RAM: Packages RecommendationDraftDto<br/>(ZERO database writes)"]

    T1 --> TR
    T2 --> TR
    T3 --> TR
    T4 --> TR
    T5 --> TR

    TR -->|"ToolMessage (Sanitized JSON)"| TEN
    TEN -->|"Accumulate State (traces, messages, investableTotal)"| ARN

    END_NODE --> HITL["Human-in-the-Loop Review Gate (ProposalDrawer)<br/>Advisor Reviews & Adjusts Pre-filled Allocations"]
    HITL -- "Clicks 'Create Recommendation Proposal'" --> PERSIST[("MongoDB: PortfolioRecommendation created with status 'SAVED'")]
    PERSIST --> DETAIL_DRAWER["Advisor opens ProposalDetailDrawer & clicks 'Generate PDF'"]
    DETAIL_DRAWER --> APPROVED["Final Client Recommendation PDF Generated"]
    HITL -- "Needs Adjustments (reviewFeedback)" --> ARN
```

> [!IMPORTANT]
> **How `shouldContinue(state)` Works & Where `stepCount` Increments:**
> - **Pure Routing Gate (No State Mutation):** `shouldContinue()` is a pure conditional edge routing function in LangGraph. It **does NOT increment `stepCount`** (or `currentStep`). In LangGraph, edges are read-only decision functions that return a destination node key (`'tools' | 'end'`).
> - **Where `stepCount` Increments:** The step counter is incremented inside `toolExecutionNode` (`const stepNumber = state.stepCount + 1`) each time a tool is dispatched.
> - **The 4 Routing Checks in `shouldContinue()`:**
>   1. *Workflow Complete:* If `state.isFinished || state.recommendationDraft` $\longrightarrow$ returns `'end'`.
>   2. *Infinite Loop & Budget Cap:* If `state.stepCount >= MAX_STEPS (8)` $\longrightarrow$ returns `'end'`.
>   3. *SEBI Compliance Halt (Missing Risk Profile):* If `getRiskProfile` executed and `state.assessed === false`, `shouldContinue()` halts execution and returns `'end'` (status: `BLOCKED_MISSING_RISK_PROFILE`), ensuring no financial advice is generated for an unassessed client.
>   4. *Tool Call Pending:* If `state.currentToolCall` exists $\longrightarrow$ returns `'tools'`.

##### 3.2 Core StateGraph Node Functionality: agentReasoningNode vs. toolExecutionNode

In our cyclical LangGraph architecture, the workflow cleanly separates cognitive planning from deterministic execution between two specialized nodes:

1. **`agentReasoningNode` (Cognitive Planning & Decision-Making):**
   - **Role:** Acts as the cognitive reasoning engine ("the brain") of the agent.
   - **Functionality:**
     - Prepares the cumulative conversation transcript (`HumanMessage`, `AIMessage`, `ToolMessage`) and invokes Google Gemini 2.0 Flash (`POST :generateContent`) along with the full tool schema menu (`tools: [{ functionDeclarations }]`).
     - Evaluates the LLM's response: if the model plans a tool call, it validates the proposed arguments and packages them into `state.currentToolCall` (e.g., `{ name: 'getClientDetails', args: { clientId } }`).
     - If all advisory steps are completed or RM feedback is fully satisfied, it flags `state.isFinished = true` to allow clean termination.
     - **Security Isolation:** It has **zero database socket or network access to MongoDB**; it only decides *what* needs to be executed next based on the current state.

2. **`toolExecutionNode` (Deterministic Sandbox Dispatcher & State Mutation):**
   - **Role:** Acts as the execution runtime ("the hands") of the agent.
   - **Functionality:**
     - Consumes the pending `state.currentToolCall` and safely executes the registered domain tool via `toolRegistry.executeTool(name, args, context)`.
     - Interacts with backend domain services to run actual database queries (e.g., fetching KYC from `Client`, checking risk suitability from `RiskAssessment`, or querying eCAS line items from `PortfolioReview`).
     - Increments `state.stepCount`, tracks execution duration (`durationMs`), and increments Prometheus metrics (`agent_tool_calls_total`).
     - Encapsulates the JSON output into a `ToolMessage` (role: `"function"`), applies domain state patches (`scoreCategory`, `totalInvestable`, `candidateFunds`, `recommendationDraft`), and resets `currentToolCall = undefined`.
     - Automatically loops back to `agentReasoningNode` so the LLM can inspect the tool observation in the next reasoning cycle.

##### 3. Complete Step-by-Step Execution Flow (Turns 1 through 6)

Every request to Gemini includes two primary components:
1. **The Tool Menu (`tools: [{ functionDeclarations }]`):** Sent on **every single request** so Gemini knows what tools are valid choices for the next step.
2. **The Cumulative History (`contents: [...]`):** Appended sequentially on each turn.

---

###### Turn 1: Initialization & Client Lookup
- **Input to Gemini:** User goal prompt (`HumanMessage`).
  ```json
  { "contents": [{ "role": "user", "parts": [{ "text": "Coordinate advisory rebalancing for client_123" }] }] }
  ```
- **Gemini Response:**
  ```json
  { "functionCall": { "name": "getClientDetails", "args": { "clientId": "client_123" } } }
  ```
- **Backend Execution:** Node.js intercepts the call $\rightarrow$ `clientTool.ts` $\rightarrow$ Mongoose queries MongoDB $\rightarrow$ retrieves client identity & verified KYC status.
  > Sensitive client information (PAN, phone, email) is masked before being sent to the LLM to follow DPDP data minimization rules, ensuring the AI only receives what it needs to plan advice.
  - **Masked Tool Output DTO (`ClientDetailsDto`):**
    ```json
    {
      "found": true,
      "clientId": "client_123",
      "fullName": "Rahul Sharma",
      "kycStatus": "VERIFIED",
      "status": "ACTIVE",
      "pan": "XXXXXX1234F",
      "phone": "XXXXXX7890",
      "email": "r***a@example.com",
      "city": "Mumbai"
    }
    ```

---

###### Turn 2: Risk Profile Assessment
- **Input to Gemini (3 items):** Previous prompt + Model tool request + Masked tool output.
  ```json
  {
    "contents": [
      { "role": "user", "parts": [{ "text": "Coordinate advisory rebalancing for client_123" }] },
      { "role": "model", "parts": [{ "functionCall": { "name": "getClientDetails", "args": { "clientId": "client_123" } } }] },
      { "role": "function", "parts": [{ "functionResponse": { "name": "getClientDetails", "response": { "name": "Rahul Sharma", "kycStatus": "VERIFIED", "pan": "XXXXXX1234F" } } }] }
    ]
  }
  ```
- **Gemini Response:**
  ```json
  { "functionCall": { "name": "getRiskProfile", "args": { "clientId": "client_123" } } }
  ```
- **Backend Execution:** Node.js executes `riskAssessmentTool.ts` $\rightarrow$ queries `RiskAssessment` model in MongoDB $\rightarrow$ returns `{ "scoreCategory": "MODERATE" }`.

---

###### Turn 3: Portfolio Holdings & SELL Candidates
- **Input to Gemini (5 items):** Cumulative transcript including risk score.
- **Gemini Response:**
  ```json
  { "functionCall": { "name": "getPortfolioHoldings", "args": { "portfolioReviewId": "rev_001" } } }
  ```
- **Backend Execution:** Node.js executes `portfolioReviewTool.ts` $\rightarrow$ queries eCAS line items in MongoDB $\rightarrow$ identifies underperforming funds marked for `SELL` with total exit proceeds of ₹1,00,000.

---

###### Turn 4: Grounded Replacement Fund Discovery
- **Input to Gemini (7 items):** Cumulative transcript with exit proceeds of ₹1,00,000.
- **Gemini Response:**
  ```json
  { "functionCall": { "name": "searchEligibleFunds", "args": { "scoreCategory": "MODERATE", "topK": 5 } } }
  ```
- **Backend Execution:** Node.js executes `fundResearchRagTool.ts` $\rightarrow$ performs candidate-constrained query in MongoDB against `EligibleFund` catalog $\rightarrow$ returns candidate schemes (e.g. Parag Parikh Flexi Cap Fund).

---

###### Turn 5: Staging the Final Compliant Recommendation Proposal
- **Input to Gemini (9 items):** Full evidence transcript (Client KYC + MODERATE risk + ₹1,00,000 proceeds + Candidate funds).
- **Gemini Response:**
  ```json
  {
    "functionCall": {
      "name": "stageDraftProposal",
      "args": {
        "totalInvestable": 100000,
        "executiveSummary": "Proposal to exit underperforming holdings and reallocate ₹1,00,000 into suitable MODERATE risk schemes.",
        "allocations": [
          {
            "eligibleFundId": "fund_99",
            "fundName": "Parag Parikh Flexi Cap Fund",
            "amount": 100000,
            "rationale": "High risk-adjusted performance with lower expense ratio matching MODERATE profile."
          }
        ]
      }
    }
  }
  ```
- **Backend Execution:** Node.js executes `stageRecommendationDraftTool.ts` $\rightarrow$ validates allocations in RAM and packages the in-memory draft proposal (`RecommendationDraftDto`) with audit traces.

---

###### Turn 6: Convergence & Completion
- LangGraph inspects state, detects that `stageDraftProposal` succeeded and `stagedDraft` is populated.
- Conditional edge `shouldContinue` evaluates to `'end'`.
- The workflow exits the graph and returns `HTTP 200 OK` with `AgentRunResponseDto` to the Relationship Manager UI.

---

##### 4. Additional Processing & Compliance Checks Performed by Each Tool
1. **`getClientDetails` (`clientTool.ts`):**
   - *Account Verification:* Queries `Client.findById()` and confirms the client account exists and is in `ACTIVE` status.
   - *KYC Compliance Gate:* Queries `ClientProfile` to verify `kycStatus === 'VERIFIED'`, preventing unauthorized advice generation for non-compliant investors.
   - *PII Data Minimization & Masking:* Masks sensitive fields (PAN to `XXXXXX1234F`, email to `r***a@example.com`, phone to `XXXXXX7890`) before serializing into the `ToolMessage` payload so raw PII is never exposed to the LLM.
2. **`getRiskProfile` (`riskAssessmentTool.ts`):**
   - *SEBI Risk Suitability Check:* Queries `RiskAssessment` filtered strictly for `status: COMPLETED` sorted by newest to ensure compliance with SEBI RIA mandates.
   - *Safety Fallback Check:* If no completed assessment exists, gracefully defaults to `MODERATE` with an audit message rather than crashing the workflow.
3. **`getPortfolioHoldings` (`portfolioReviewTool.ts`):**
   - *eCAS Parsing & Action Partitioning:* Iterates through parsed statement entries, segregating holdings tagged for `SELL` vs `HOLD`.
   - *Proceeds Calculation Check:* Sums the `currentValue` across all `SELL` holdings to compute `totalSellProceeds` (reinvestment capital). If no statement exists, falls back to `NEW_PORTFOLIO` mode with a base budget.
4. **`searchEligibleFunds` (`fundResearchRagTool.ts`):**
   - *Candidate Catalog Filtering:* Queries `EligibleFund` catalog filtered by active status and the client's SEBI risk category (`scoreCategory`).
   - *Hybrid RAG Retrieval Check:* Executes candidate-grounded vector + keyword search over mutual fund factsheets and SIDs, extracting ISINs, risk ratings, and expense ratios.
5. **`stageDraftProposal` (`stageRecommendationDraftTool.ts`):**
   - *Non-Empty Allocation Check:* Validates that `allocations` array contains at least one fund allocation.
   - *Deterministic Math & Reinvestment Balance Check:* Sums all proposed amounts (`allocatedTotal`) and validates against `totalInvestable`.
   - *Holding Replacement Linkage:* Verifies that replacement funds properly link back to sold holdings via `replacesEntryId`.
   - *Staging Gate:* Flags compliance errors (`compliancePassed: false`) if amounts mismatch, and stages the draft proposal in RAM (`RecommendationDraftDto`) to pre-populate `ProposalDrawer` so the human RM can review, adjust, and persist to MongoDB with status `SAVED`.

---

##### 5. Corresponding Frontend Flow & Agent Controls (`AdvisoryTab.tsx`)

In the frontend, the agent is directly embedded into the advisor's rebalancing workflow in [`AdvisoryTab.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/portfolio-reviews/AdvisoryTab/AdvisoryTab.tsx):

```
[AdvisoryTab.tsx Toolbar]
       │
       ├─► 1. Select Mode via AgentModeDropdown.tsx (vanilla | framework | mcp)
       │
       ├─► 2. Click "Perform with AI" -> useRunAgentMutation()
       │        │
       │        ▼ (Backend executes LangGraph 5-step StateGraph)
       │
       ├─► 3. Result Dispatched to Redux: dispatch(setLatestAgentResult(result))
       │        │
       │        ▼
       └─► 4. Handoff to ProposalDrawer.tsx (Auto-opened & Pre-populated)
                ├─ AI allocations pre-filled into AllocationRow table
                ├─ AI banner: "Autonomous Advisory Agent has staged allocations"
                └─ RM edits amounts or clicks "Submit Proposal" to persist as SAVED
```

1. **Agent Strategy Configuration (`AgentModeDropdown.tsx`):**
   - The toolbar provides an interactive dropdown allowing the advisor to pick the execution engine:
     - `framework`: LangGraph cyclical StateGraph with state accumulator.
     - `vanilla`: Imperative ReAct while-loop.
     - `mcp`: Standardized Model Context Protocol JSON-RPC boundary.
   - Persisted in local state and synchronized across advisor sessions.
2. **Triggering Autonomous Advisory (`useRunAgentMutation`):**
   - The advisor clicks **"Perform with AI"**.
   - The UI disables controls and displays a loading state (`"Executing AI..."`).
   - The backend runs through the 5 turns (Client KYC $\rightarrow$ SEBI Risk $\rightarrow$ eCAS Holdings $\rightarrow$ Fund RAG $\rightarrow$ Proposal Staging).
3. **Seamless UI Handoff to Human Staging Gate:**
   - The API response (`AgentRunResponseDto`) returns with `stagedDraft`.
   - The frontend stores the output in Redux (`setLatestAgentResult(result)`) and automatically pops open the **`ProposalDrawer`**.
   - An informational alert informs the advisor: *"Autonomous Advisory Agent has staged optimal fund allocations. Review and adjust before submitting."*
   - Every replacement scheme, liquidation amount, and rationale formulated by the AI is pre-filled into the allocation table.
   - The human advisor has 100% fiduciary authority to override numbers, remove schemes, or add fresh funds before clicking **"Create Recommendation Proposal"**.

---

#### Code References
- **Frontend Agent Integration:**
  - `frontend/src/modules/portfolio-reviews/AdvisoryTab/AdvisoryTab.tsx`
  - `frontend/src/modules/portfolio-reviews/AgentModeDropdown/AgentModeDropdown.tsx`
  - `frontend/src/modules/portfolio-reviews/ProposalDrawer/ProposalDrawer.tsx`
  - `frontend/src/services/api/agentApi.ts`
  - `frontend/src/store/slices/agentSlice.ts`
- **LangGraph State Machine:** `backend-nodejs/src/modules/agent/strategy/impl/langGraphAgentStrategy.ts`
- **Tool Registry & Gemini Schemas:** `backend-nodejs/src/modules/agent/tools/toolRegistry.ts`
- **Agent Dispatcher Controller:** `backend-nodejs/src/modules/agent/controllers/agentController.ts`
- **Domain Tools:**
  - `backend-nodejs/src/modules/agent/tools/clientTool.ts`
  - `backend-nodejs/src/modules/agent/tools/riskAssessmentTool.ts`
  - `backend-nodejs/src/modules/agent/tools/portfolioReviewTool.ts`
  - `backend-nodejs/src/modules/agent/tools/fundResearchRagTool.ts`
  - `backend-nodejs/src/modules/agent/tools/stageRecommendationDraftTool.ts`

---

#### Notable Trade-offs & Potential Interviewer Pushback

- **Pushback: "Sending the growing conversation history on every turn increases latency and token costs. Why not use an external cache or agent memory service?"**
  - *Trade-off:* Re-submitting history consumes prompt tokens vs. managing an external conversational memory cluster.
  - *Defense:* The advisory rebalancing loop is tightly bounded to 4–6 tool calls. Across 5 turns, the total cumulative prompt length is under 4,000 tokens—well within Gemini 2.0 Flash's 1-million-token context window. Sending the full history keeps the backend completely stateless across horizontal instances, eliminates distributed session cache synchronization bugs, and provides a deterministic, auditable trace of every agent reasoning step.

- **Pushback: "What happens if Gemini's API is down or the model hallucinates an invalid tool call?"**
  - *Trade-off:* Full LLM autonomy vs. operational reliability.
  - *Defense:* 
    1. If the Gemini API is unreachable, `langGraphAgentStrategy` catches the error and degrades gracefully to `executeFrameworkReasoning`, an offline deterministic state machine that executes the identical tool sequence without LLM dependency.
    2. Every tool invocation passes through `toolRegistry.executeTool()`, which verifies tool names against a strict whitelist. If an unmapped tool is requested, the registry safely returns an error message to the model without crashing the Node.js runtime.
    3. We enforce a hard bound of `MAX_STEPS = 8` in LangGraph, guaranteeing the agent cannot enter an infinite loop.

---

### 4. Data Privacy, SEBI/DPDP Compliance & Bidirectional PII Tokenization

#### Question
> **In a regulated WealthTech CRM, sending real client identities (PAN, Aadhaar, email, phone) to external LLMs violates SEBI and DPDP regulations. How does your backend's `PiiProtectionGateway` prevent data leakage, how does the "length sorting" trick prevent broken tokens, and how does bidirectional tokenization and rehydration work?**

#### Comprehensive Answer

##### 5-Step Summary of the PII Protection Flow
1. **Prepare and Sort Known Data (Length Sorting Trick):**  
   The backend pulls the client’s real profile from MongoDB (full name, email, PAN, phone, address). Crucially, it **sorts these candidate fields descending by string length** (`candidates.sort((a, b) => b.value.length - a.value.length)`). This guarantees that compound phrases like `"Rahul Verma"` (11 chars) are matched and tokenized *before* shorter individual words like `"Rahul"` (5 chars) can run, preventing broken partial tokens (e.g., preventing `{{CLIENT_FIRST_NAME_1}} Verma`).

2. **Replace Known Info with Tokens (Layer 1 - Deterministic Matching):**  
   The backend replaces those real values in the prompt with opaque placeholder tokens:
   - `"Rahul Verma"` $\longrightarrow$ `{{CLIENT_NAME_1}}`
   - `"ABCDE1234F"` $\longrightarrow$ `{{CLIENT_PAN_1}}`
   - `"rahul.verma@example.com"` $\longrightarrow$ `{{CLIENT_EMAIL_1}}`

3. **Catch Any Surprise Info with Regex (Layer 2 - Defensive Safety Net):**  
   If the advisor typed an uncatalogued PAN, Aadhaar number, or phone number directly into the free-form chat prompt, deterministic regex patterns catch their standardized formats and assign tokens as well:
   - Indian PAN: `/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g`
   - Aadhaar: `/\b\d{4}[\s\-]\d{4}[\s\-]\d{4}\b/g`
   - Indian Mobile: `/(?:(?:\+|00)91[\-\s]?)?[6-9]\d{9}\b/g`

4. **Store the Secret Key in an In-Memory Vault:**  
   The backend captures an ephemeral, immutable map in RAM (the token vault) mapping each token to its authentic value:  
   `{ "{{CLIENT_PAN_1}}": "ABCDE1234F", "{{CLIENT_NAME_1}}": "Rahul Verma" }`.  
   The prompt sent across the wire to Google Gemini contains **only placeholder tokens**, ensuring zero sensitive PII ever crosses the network boundary to the external model.

5. **Rehydrate the Answer (Restore Authentic Data on the Backward Pass):**  
   When Gemini finishes generating its response, the backend looks up the in-memory vault and immediately calls `rehydrate()`, swapping all surrogate tokens back to their authentic names and numbers before persisting the dialogue turn or presenting the recommendation to the Relationship Manager.

##### Restoration Modes: In-Memory Closure (Way A) vs. Database Entity (Way B)
- **Way A (Active Request Pipeline):** `piiProtectionGateway.tokenize()` returns an in-memory closure (`rehydrate: (text) => this.rehydrate(text, immutableVault)`). In `ragSynthesisService.ts`, as soon as Gemini returns the synthesized answer, `tokenizedQuery.rehydrate()` instantly swaps tokens in RAM.
- **Way B (Offline / Asynchronous Jobs):** For background jobs (e.g. PDF generation 10 minutes later when transient RAM maps are gone), `rehydrateWithEntity(text, clientContext)` loads the client record from MongoDB and substitutes placeholders directly from the database entity.

#### Code References
- **PII Gateway Implementation:** `backend-nodejs/src/common/services/piiProtectionGateway.ts`
- **RAG Synthesis Integration:** `backend-nodejs/src/modules/portfolioreview/services/ragSynthesisService.ts`

#### Notable Trade-offs & Potential Interviewer Pushback
- **Pushback: "Why not use a heavy ML NER (Named Entity Recognition) model like spaCy or Microsoft Presidio?"**
  - *Trade-off:* ML-based NER models detect uncatalogued names in free text vs. regex + entity matching latency.
  - *Defense:* ML NER introduces massive CPU overhead (50–200ms latency per prompt) and heavy external model dependencies. In Indian wealth management, sensitive compliance identifiers (PAN, Aadhaar, mobile numbers) follow strict, deterministic formats. Combining deterministic MongoDB client field replacement (Layer 1) with regex matching (Layer 2) runs in sub-millisecond execution time (~1ms), has zero external dependencies, and eliminates false negatives on standardized financial identifiers.

---

### 5. MongoDB Schema Design & Indexing Strategies (Sparse & Compound Indexes)

#### Question
> **How did you design your MongoDB indexes? Specifically, why is `sparse: true` required on client PAN numbers, how do compound indexes optimize RAG candidate retrieval, and why did you use Mongoose virtuals instead of storing full names?**

#### Comprehensive Answer

##### 1. The `sparse: true` Index on Optional Unique Fields (Client PAN)
- In `Client.ts`, `pan` is marked with:
  ```typescript
  pan: { type: String, unique: true, sparse: true }
  ```
- **The Problem Without `sparse: true`:** In MongoDB, a standard unique index indexes `null` / missing values as an actual value (`{ pan: null }`). If multiple clients register during an initial onboarding flow where PAN is not yet uploaded, the first client document inserts successfully. The second client document without a PAN immediately crashes the insert with a **Duplicate Key Error (`E11000 duplicate key error collection ... dup key: { pan: null }`)**.
- **The Solution:** Adding `sparse: true` tells MongoDB to only create index entries for documents that *actually contain* the `pan` field. Documents omitting PAN are completely bypassed by the index, allowing unlimited onboarding clients while still strictly enforcing uniqueness whenever a PAN is provided.

##### 2. Compound Indexes for Candidate-Constrained RAG Retrieval
- In `FundDocumentEmbedding.ts`, we created compound indexes:
  ```typescript
  fundDocumentEmbeddingSchema.index({ isin: 1, scoreCategory: 1 });
  fundDocumentEmbeddingSchema.index({ isin: 1, documentType: 1 });
  ```
- **Single B-Tree Traversal vs. Index Intersection:**
  - With two separate single-field indexes (`{ isin: 1 }` and `{ scoreCategory: 1 }`), MongoDB would have to perform two separate index scans and combine them via an expensive in-memory **Index Intersection** (`AND_SORTED`), or scan one index and inspect thousands of documents from disk to check the second field.
  - A **compound index** `{ isin: 1, scoreCategory: 1 }` traverses a **single B-Tree structure** (`IXSCAN`) in $O(\log N)$ time, directly retrieving document pointers matching both constraints in a single pass.
- **The Index Prefix Rule (2-for-1 Index Optimization):**
  - In MongoDB, a compound index on `{ isin: 1, scoreCategory: 1 }` automatically serves queries filtering on `isin` alone (the leading prefix), eliminating the need for a separate standalone index on `isin` and saving substantial RAM.
- **Idempotent Ingestion Deletions:**
  - In `fundDocumentIngestionService.ts`, re-uploading an updated fund PDF calls:
    `await FundDocumentEmbedding.deleteMany({ isin: meta.isin, documentType: meta.documentType })`.
  - The compound index `{ isin: 1, documentType: 1 }` makes this deletion instant, avoiding a full collection scan across tens of thousands of chunks.

##### 3. Schema Virtuals for Derived Fields (`fullName`)
- Rather than redundantly storing `fullName` as a physical field in MongoDB (which risks data desynchronization if `firstName` or `lastName` is updated), `Client.ts` uses a **Mongoose Virtual**:
  ```typescript
  clientSchema.virtual('fullName').get(function () {
    return `${this.firstName} ${this.lastName}`.trim();
  });
  ```
- Serialized to API responses automatically via `{ toJSON: { virtuals: true } }`, guaranteeing 100% consistency with zero extra storage.

##### 4. Proving Performance: Execution Plan Benchmark (`.explain('executionStats')`)
When asked how to analyze query performance in MongoDB, we inspect the execution plan using `.explain('executionStats')`. Here are the live benchmark metrics on 2,500 documents:

| Scenario | Execution Stage | Total Keys Examined | Total Docs Examined | In-Memory Sort? |
|---|---|---|---|---|
| **With Compound Index** (`{ client: 1, status: 1, completedAt: -1 }`) | `IXSCAN` $\rightarrow$ `FETCH` | **1** | **1** | **NO** (B-Tree pre-sorted) |
| **Without Index** (Forced `COLLSCAN`) | `COLLSCAN` $\rightarrow$ `SORT` | **0** | **2,500** (Full disk scan) | **YES** (Slow RAM sort buffer) |
| **Covered Query** (Index fields only) | `PROJECTION_COVERED` | **1** | **0** (Zero disk reads) | **NO** (Served 100% from RAM) |

**Key Takeaways for Interviews:**
- **Compound Indexes Eliminate In-Memory Sorts:** Because the index stores data pre-sorted by `completedAt: -1`, MongoDB skips the dangerous in-memory sort stage (which crashes if sorting exceeds 32MB).
- **`sparse: true` Must Be Paired with `unique: true`:** A sparse index only skips documents missing the field; it does not enforce uniqueness on its own. Pairing both enforces uniqueness on non-empty values while safely allowing multiple clients without a PAN during onboarding.
- **Covered Query:** When a query requests only fields present in the index (`_id: 0`), MongoDB resolves it directly from the index in RAM without fetching documents from disk (`totalDocsExamined: 0`).

##### 5. Data Modeling Decision: When to Embed vs. When to Reference by ID
*Question: "Why did you embed some data inside documents, but link other data using an ID?"*

* **1. When We Embed Data (Subdocument Arrays):**
  - **Rule:** When items are **few in number**, belong **only to this one parent**, and **never grow endlessly**.
  - **Examples in our code:**
    - `RiskAssessment.answers`: 5 to 10 questions total.
    - `PortfolioReview.entries`: 5 to 25 fund holdings parsed from an eCAS statement.
    - `PortfolioRecommendation.funds`: 3 to 6 selected funds in a proposed portfolio.
  - **Why it is better:**
    - **Single database read:** Loading the document brings all its data at once without slow joins (`$lookup`).
    - **Safe atomic updates:** Updating an answer or holding modifies only that single document using atomic operators (`$set`, `$push`).
* **2. When We Reference Data (Linking by ID):**
  - **Rule:** When data is **shared across many records**, or can **grow to hundreds or thousands of items**.
  - **Examples in our code:**
    - `Client.relationshipManager` (links to `User`): An RM manages 500+ clients. If the RM changes their phone number or email, we update it once in the `User` collection, and all 500 clients automatically reflect the change.
    - `funds.eligibleFund` (links to `EligibleFund` catalog): An approved mutual fund is recommended to hundreds of clients. Storing the fund ID keeps the master fund catalog in one place without duplicating fund data across every proposal.
* **One-Sentence Interview Summary:**
  > *"We embed when items are few and belong to one parent (like 10 answers in an assessment) so we can read and update them in one query; we reference by ID when data is shared across multiple records (like an RM managing 500 clients) to avoid duplicate data and keep updates in one single place."*

#### Code References
- **Client Model & Sparse Unique Index:** `backend-nodejs/src/modules/customer/models/Client.ts`
- **Embedding Compound Indexes:** `backend-nodejs/src/modules/portfolioreview/models/FundDocumentEmbedding.ts`
- **Risk Assessment Compound Index:** `backend-nodejs/src/modules/riskappetite/models/RiskAssessment.ts`
- **Idempotent Ingestion Cleanup:** `backend-nodejs/src/modules/portfolioreview/services/fundDocumentIngestionService.ts`

---

### 6. Fine-Grained RBAC Middleware (Role vs. Permission & DB Trade-off)

#### Question
> **Walk me through how an incoming API request gets authenticated and authorized in your Express backend. What gets attached to `req.user`, and why do you query MongoDB on every request instead of embedding all permissions into the stateless JWT?**

#### Comprehensive Answer

##### 1. Two-Stage Express Middleware Pipeline

```mermaid
flowchart LR
    REQ[Incoming HTTP Request] --> AUTH[1. authenticate Middleware]
    AUTH -->|Extract & Verify JWT| DB[(MongoDB User + Role + Permissions)]
    DB -->|Populate & Attach| REQ_USER[Attach req.user & req.user.permissions]
    REQ_USER --> RBAC[2. requirePermission Guard]
    RBAC -->|Missing Permission| FORBIDDEN[403 Forbidden]
    RBAC -->|Has Permission| NEXT[next -> Controller Execution]
```

1. **`authenticate` Middleware:**
   - Extracts Bearer token from the `Authorization` header.
   - Cryptographically verifies signature and expiration using `jsonwebtoken`.
   - Queries MongoDB: `User.findOne({ email: decoded.email }).populate({ path: 'role', populate: { path: 'permissions' } })`.
   - Flattens the populated role permissions into an array of string codenames (e.g. `['CLIENT_CREATE', 'PORTFOLIO_REVIEW_STAGE']`).
   - Attaches the user object and `permissions` array to `req.user`.

2. **`requirePermission(...requiredPermissions)` Middleware Guard:**
   - Declaratively guards route definitions:
     ```typescript
     router.post('/', authenticate, requirePermission('CLIENT_CREATE'), clientController.createClient);
     ```
   - Checks if `req.user.permissions` contains at least one of the required codenames.
   - If missing, immediately halts execution with an HTTP `403 Forbidden` (`AppError`), preventing unauthorized access before the controller is ever invoked.

##### 2. Role-Based vs. Fine-Grained Permission-Based RBAC
- Hardcoding role checks (e.g., `if (user.role === 'ADMIN')`) is brittle and requires code deployments whenever business roles change.
- By decoupling **Roles** from **Permissions** and checking granular permission codenames (`requirePermission('PORTFOLIO_REVIEW_APPROVE')`), business administrators can dynamically alter what a "Senior Advisor" or "Manager" role can do directly in MongoDB/admin UI without redeploying backend code.

##### 3. The Core Senior Trade-off: Database Hit vs. Instant Permission Invalidation

| Architecture Choice | **Embed Permissions in JWT (Stateless)** | **Query MongoDB on Every Request (Our Choice)** |
| :--- | :--- | :--- |
| **Network & Header Size** | Token bloat (50+ permission strings in every HTTP request header). | Lightweight JWT (contains only user email/ID). |
| **Permission Revocation** | **Stale:** Changes do not take effect until the JWT expires (15–60 mins). | **Instant:** Takes effect on the user's very next API call. |
| **Terminated Employees** | Can continue downloading client data until token expires. | Immediately rejected with HTTP 401 on next click. |
| **Database Load** | Zero database hits for authorization. | One indexed `User.findOne()` query per request (~2–5ms). |

- **Our Defense:** In enterprise wealth management and fiduciary finance, **security and immediate access revocation strictly override saving 2 milliseconds of database latency**. If an advisor is terminated or their access is downgraded due to a compliance breach, their access must be cut off instantly.
- **Production Scalability Roadmap:** For ultra-high-throughput architectures (tens of thousands of requests/sec), we would cache the user's flattened permission array in an in-memory **Redis cluster** with a short 5-minute TTL, coupled with an event-driven cache eviction hook triggered whenever an admin modifies roles in MongoDB.

#### Code References
- **Auth & RBAC Middleware:** `backend-nodejs/src/common/middleware/authMiddleware.ts`
- **User Schema & Password Hashing:** `backend-nodejs/src/modules/usermanager/models/User.ts`
- **Role & Permission Schemas:**
  - `backend-nodejs/src/modules/usermanager/models/Role.ts`
  - `backend-nodejs/src/modules/usermanager/models/Permission.ts`
- **Guarded Client Routes:** `backend-nodejs/src/modules/customer/routes/clientRoutes.ts`

---

### 7. eCAS Statement Processing, S3 Storage & SEBI Advisory Compliance Gates

#### Question
> **What is an eCAS statement, how does your Node.js backend handle its upload and storage securely via AWS S3 pre-signed URLs, and how does the backend enforce SEBI investor suitability rules across the `REPLACE_FUNDS` and `NEW_PORTFOLIO` rebalancing flows?**

#### Comprehensive Answer

##### 1. What is an eCAS Statement?
An **eCAS (Electronic Consolidated Account Statement)** is an official, consolidated monthly statement issued by Indian mutual fund registrars (CAMS and KFintech) and depositories (CDSL and NSDL). It aggregates all mutual fund folios, stocks, and bond holdings associated with an investor's PAN into a single statement. In our WealthTech CRM, uploading a client's eCAS statement serves as the foundation for portfolio health analysis, underperformance identification, and AI-driven advisory rebalancing.

##### 2. Secure S3 Storage Architecture & Pre-signed URLs
- **Upload Flow & Immediate URL Delivery (Zero Polling):** Handled in `portfolioReviewService.uploadEcasStatement()`:
  - Files are uploaded via `POST /api/v1/portfolio-reviews/ecas/upload` using `multer` memory storage.
  - The filename is sanitized to prevent directory traversal: `const safeFilename = params.originalFilename.replace(/[^a-zA-Z0-9._-]/g, '_')`.
  - The file buffer is streamed to a private AWS S3 bucket (or LocalStack in development) under a client-isolated key prefix:
    $$\text{s3Key} = \text{ecas/}\{clientId\}/\{timestamp\}\_{safeFilename}$$
  - **Immediate Presigned URL Generation:** As soon as the S3 upload finishes, the backend immediately calls `s3Service.getPresignedDownloadUrl(s3Key)` to cryptographically sign a temporary download URL (15-minute TTL) and returns it synchronously in the HTTP 200 response body (`{ s3Key, fileUrl }`). **The frontend gets the URL instantly without any polling.**
- **Subsequent Retrieval Flow (After Expiration):**
  - When an advisor revisits a review hours or days later (after the 15-minute TTL expires), the frontend still does **not poll**.
  - It requests a fresh URL on-demand via `GET /api/v1/portfolio-reviews/:id/ecas-url` (or `GET /portfolio-reviews/:id`), which reads `ecasFileKey` from MongoDB, cryptographically signs a fresh 15-minute URL on the fly, and returns it directly.
- **Direct Return vs. Database Persistence (Why URLs Are Not Stored in MongoDB):** 
  - The endpoint fetches the immutable `ecasFileKey` from the `PortfolioReview` document in MongoDB.
  - It calls `s3Service.getPresignedDownloadUrl(s3Key)` to generate a temporary signed URL on-the-fly (15-minute TTL) using `@aws-sdk/s3-request-presigner`.
  - **It returns the URL directly to the frontend in the JSON response (`{ s3Key, fileUrl }`) and DOES NOT update or store the URL in the database.**
  - **Why URLs Are Not Stored in MongoDB (Key Interview Defense):**
    1. *Ephemeral Nature:* Pre-signed URLs expire after 15 minutes. Storing them in the database would result in stale, broken links on subsequent queries.
    2. *Enforced Access Control & RBAC:* Generating URLs on-demand guarantees that every single download request must pass fresh authentication and authorization checks (`requirePermission('portfolioreview:read')`) in Express.
    3. *Storage Immutability:* The S3 object key (`ecasFileKey`) is the permanent, immutable reference; dynamically signing URLs on demand keeps the database free of transient session state.
  - **Performance Benefit:** Clients download heavy PDF byte streams directly from AWS S3 / LocalStack, preventing large binary payloads from blocking Node.js single-threaded event loop I/O.

##### 3. MongoDB Holdings Representation (`PortfolioReview.ts`)
Parsed eCAS statements are stored in MongoDB as a `PortfolioReview` document with an embedded array of `entries` (`IPortfolioEntry[]`):
* **Financial Performance Attributes:** `units`, `purchaseNav`, `currentNav`, `investedAmount`, `currentValue`, `gain`, `absReturnPct`, `cagrPct`, and `holdingDays`.
* **Advisory Action Tagging:** Each line item is classified with an explicit `EntryAction`:
  - `HOLD`: Performing schemes aligned with asset allocation goals.
  - `SELL`: Underperforming schemes with high expense ratios or consistent benchmark lag targeted for liquidation and reinvestment.
* **Portfolio Level Aggregates:** `totalInvested`, `totalCurrentValue`, `totalGain`, `gainPercentage`, and overall `cagr`.

##### 4. The 3 SEBI Advisory Compliance Gates (`createRecommendation`)
Under SEBI (Investment Advisers) Regulations, advisors cannot arbitrarily recommend or replace schemes without verified investor suitability and formal audit controls. Our backend enforces 3 strict compliance gates in `portfolioReviewService.ts#createRecommendation`:

```mermaid
flowchart TD
    REQ[createRecommendation API Call] --> G1{Gate 1: Completed Risk Assessment?}
    G1 -->|No / Pending| ERR1[400 Bad Request: Must complete risk assessment first]
    G1 -->|Yes| G2{Gate 2: Validate Strategy Flow}
    
    G2 -->|REPLACE_FUNDS| G2A{Are all target holdings marked SELL?}
    G2A -->|Holding is HOLD| ERR2[400 Bad Request: Cannot replace HOLD holdings]
    G2A -->|All are SELL| G3
    
    G2 -->|NEW_PORTFOLIO| G2B{replacesEntryId provided?}
    G2B -->|Yes| ERR3[400 Bad Request: replacesEntryId forbidden for NEW_PORTFOLIO]
    G2B -->|No| G3
    
    G3{Gate 3: All funds in EligibleFund Catalog?}
    G3 -->|Unverified Scheme| ERR4[404 Not Found: Fund not approved]
    G3 -->|All Active & Approved| SAVE[(Persist Staged PortfolioRecommendation)]
```

1. **Gate 1: Mandatory Investor Risk Suitability Pre-requisite:**
   - The backend queries `RiskAssessment.findOne({ client: request.clientId, status: AssessmentStatus.COMPLETED })`.
   - If no completed assessment exists, recommendation creation is immediately blocked with HTTP `400 Bad Request`.
2. **Gate 2: Rebalancing Flow Integrity (`REPLACE_FUNDS` vs. `NEW_PORTFOLIO`):**
   - **`REPLACE_FUNDS` (Portfolio Restructuring):**
     - Requires a valid `portfolioReviewId` belonging to the client.
     - For every replacement line item (`replacesEntryId`), the backend verifies that the existing holding is explicitly flagged as `action === EntryAction.SELL`.
     - If an advisor attempts to replace a holding marked `HOLD`, the backend rejects the transaction with HTTP `400 Bad Request` (`"Holding is marked HOLD - only SELL holdings can be replaced"`).
   - **`NEW_PORTFOLIO` (Fresh Capital Allocation):**
     - Designed for deploying fresh investable cash.
     - Explicitly forbids `replacesEntryId` (throws HTTP 400 if provided).
3. **Gate 3: SEBI-Approved Scheme Verification:**
   - Every candidate fund ID must exist and be active (`isActive: true`) in the master [`EligibleFund`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/models/EligibleFund.ts) collection, preventing advisors from recommending unvetted, closed, or high-risk unauthorized schemes.

##### 5. Corresponding Frontend Flow & Component Architecture (`PortfolioReviews.tsx`)

In the frontend, portfolio review and advisory rebalancing is organized into a cohesive, multi-step workflow across dedicated components:

```
[Target Client Selector] 
       │
       ├─► Tab 1: Holdings Tab (HoldingsTab.tsx)
       │     ├─ Top Metric Cards: Invested, Current Value, Return, CAGR
       │     └─ StandardTable: Line items with HOLD (green) vs SELL (amber) badges
       │
       └─► Tab 2: Advisory Tab (AdvisoryTab.tsx)
             ├─ "Create Recommendation" (Manual) OR "Perform with AI" (AI-prefilled)
             │        │
             │        ▼
             ├─ Staging Drawer: ProposalDrawer.tsx
             │     ├─ Selects flow: REPLACE_FUNDS vs NEW_PORTFOLIO
             │     ├─ Allocates amounts across EligibleFund dropdown
             │     └─ Submits: Saved to MongoDB with status: 'SAVED' (Draft Proposal)
             │
             └─ Proposal Review & Execution: ProposalDetailDrawer.tsx
                   ├─ Review Allocation Diff: RecommendationDiffModal.tsx
                   ├─ Generate PDF: Triggers POST /generate-pdf (status: GENERATING)
                   └─ Polling & Download: Polls every 2.5s until PDF_GENERATED -> S3 Download
```

1. **Holdings Review & Action Partitioning (`HoldingsTab.tsx`):**
   - The advisor navigates to `/portfolio-reviews?clientId={id}` and selects the target client.
   - The view renders 4 summary metric cards (Capital Invested, Market Valuation, Return ₹/%, and Portfolio CAGR).
   - The holdings table (`StandardTable<PortfolioEntry>`) lists each scheme with units, buy/current NAVs, and an explicit action badge: **`HOLD`** (green) or **`SELL`** (amber).
   - If no statement exists, an empty-state card offers **"Generate Sample eCAS Portfolio"** (`useCreateSampleReviewMutation`), allowing the advisor to seed a realistic eCAS session with one click.
2. **Drafting the Proposal — Manual vs. AI (`ProposalDrawer.tsx`):**
   - **Manual Flow:** The RM clicks **"Create Recommendation"**. The drawer opens, allowing the RM to choose `REPLACE_FUNDS` or `NEW_PORTFOLIO`, pick approved mutual funds from the `EligibleFund` dropdown, assign investment amounts, and link replaced holdings (strictly filtered to existing `SELL` entries).
   - **AI Flow:** The RM clicks **"Perform with AI"** in `AdvisoryTab.tsx`. The autonomous agent runs in the backend, calculates optimal allocations, and automatically opens the **exact same `ProposalDrawer`** pre-filled with the AI's recommendations.
   - **Staging Gate:** When the RM clicks submit, `useCreateRecommendationMutation` posts to `POST /portfolio-recommendations`. The backend runs the 3 SEBI compliance gates and persists the record as a **Draft Proposal (`PortfolioRecommendation` with status: `SAVED`)**.
3. **Active Proposal Presentation & Status Tracking (`AdvisoryTab.tsx`):**
   - To eliminate visual clutter, `AdvisoryTab.tsx` focuses directly on the client's **Latest Active Proposal (`proposals[0]`)** rendered as a prominent card.
   - **How Unapproved vs. Approved Is Tracked:** Tracked directly via `latestProposal.status`:
     - **Status `SAVED` (Unapproved Draft):** Indicates a fresh proposal staged by the RM or AI awaiting fiduciary review. The status badge displays `Unapproved Draft (Pending RM Sign-Off)`.
     - **Status `GENERATING`:** Displays a live spinner indicating background PDF compilation.
     - **Status `PDF_GENERATED` (Approved & Finalized):** Displays a green `Approved • PDF Ready` badge.
4. **Pre-Execution Review, Allocation Diff & PDF Compilation:**
   - Directly from the Active Proposal card, the RM clicks **"Compare Allocation Diff"** (`RecommendationDiffModal.tsx`), rendering a visual side-by-side comparison of:
     - Current vs. Proposed Asset Allocation percentages (Equity vs. Debt vs. Hybrid).
     - Weighted average expense ratio savings.
     - Risk suitability match against the client's risk profile.
   - Once satisfied, clicking **"Review & Generate PDF"** opens [`ProposalDetailDrawer.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/portfolio-reviews/ProposalDetailDrawer/ProposalDetailDrawer.tsx) where the RM clicks **"Generate Proposal Document"** (`useTriggerPdfGenerationMutation`).
   - The backend acquires an atomic CAS lock, transitions status from `SAVED` to `GENERATING`, and spins up the background PDF worker.
   - The frontend polls every 2.5s until `PDF_GENERATED`, activating the **"Download Recommendation PDF"** button to stream the branded report from S3.
   *(An optional "View Previous Proposals" accordion is provided below if the advisor ever needs to reference archived historical proposals).*

#### Code References
- **Frontend Pages & Drawers:**
  - `frontend/src/modules/portfolio-reviews/PortfolioReviews.tsx`
  - `frontend/src/modules/portfolio-reviews/HoldingsTab/HoldingsTab.tsx`
  - `frontend/src/modules/portfolio-reviews/ProposalDrawer/ProposalDrawer.tsx`
  - `frontend/src/modules/portfolio-reviews/ProposalDetailDrawer/ProposalDetailDrawer.tsx`
  - `frontend/src/modules/portfolio-reviews/RecommendationDiffModal/RecommendationDiffModal.tsx`
  - `frontend/src/services/api/portfolioApi.ts`
- **Portfolio Review Service & Compliance Logic:** `backend-nodejs/src/modules/portfolioreview/services/portfolioReviewService.ts`
- **Portfolio Review & Entry Schema:** `backend-nodejs/src/modules/portfolioreview/models/PortfolioReview.ts`
- **Eligible Fund Master Schema:** `backend-nodejs/src/modules/portfolioreview/models/EligibleFund.ts`
- **S3 Storage & Pre-signed URL Service:** `backend-nodejs/src/common/services/s3Service.ts`
- **Portfolio Review Controller Endpoints:** `backend-nodejs/src/modules/portfolioreview/controllers/portfolioController.ts`

#### Notable Trade-offs & Potential Interviewer Pushback
- **Pushback: "Why upload eCAS PDFs through the Node.js API server instead of having the frontend upload directly to S3 using a pre-signed PUT URL?"**
  - *Trade-off:* API server buffering vs. direct client-to-S3 upload.
  - *Defense:* In a production environment with high concurrency, direct frontend-to-S3 uploads using pre-signed PUT URLs are optimal to bypass the backend entirely. In our current architecture, routing the file through the backend allows immediate server-side validation (file signature check, MIME type verification, antivirus/sanitization) before the S3 key is registered into the database review entity.
- **Pushback: "Why store portfolio entries as an embedded document array inside `PortfolioReview` instead of a separate `portfolio_entries` collection?"**
  - *Trade-off:* Embedded subdocuments vs. normalized relational collections.
  - *Defense:* A client's eCAS statement typically contains 5–25 mutual fund holdings—an inherently bounded dataset that never grows unboundedly. Storing entries embedded inside the parent `PortfolioReview` document guarantees atomic single-document reads/writes, avoids multi-document MongoDB distributed transactions, and ensures a single $O(1)$ document lookup hydrates the entire portfolio.
- **Pushback: "Does the frontend poll for the temporary eCAS download URL after upload?"**
  - *Trade-off:* Synchronous in-band URL return vs. asynchronous background job polling.
  - *Defense:* Uploading a standard eCAS statement (1–5 MB) and generating an S3 pre-signed download URL is fast (< 200ms total). Because pre-signing with AWS SDK v3 is an in-memory HMAC calculation without network round-trips, the backend returns `{ s3Key, fileUrl }` immediately and synchronously in the HTTP 200 upload response. The frontend never needs to poll. Polling is reserved exclusively for truly heavy, long-running background tasks like recommendation PDF compilation (`/generate-pdf`).

---

### 8. Risk Assessment End-to-End Flow & State Machine (IN_PROGRESS to COMPLETED)

#### Question
> **How does Risk Assessment work end-to-end between Frontend and Node.js Backend? Does it batch all questions upon form submission or send answers incrementally, and how are the `IN_PROGRESS` and `COMPLETED` states managed?**

#### Comprehensive Answer (6-Point Flow)

```mermaid
sequenceDiagram
    autonumber
    participant UI as Frontend (AssessmentWizard)
    participant API as Node.js Backend (riskController / RiskService)
    participant DB as MongoDB (RiskAssessment / RiskQuestion)

    Note over UI,DB: State 1: IN_PROGRESS (Initialization & Auto-Save Loop)
    UI->>API: 1. POST /risk-assessments/start-assessment { clientId }
    API->>DB: Find active IN_PROGRESS or create new
    DB-->>API: Return draft assessment
    API-->>UI: Return RaStartResponseDto (existing answers if any)

    loop For each question answered
        UI->>UI: Optimistic local state update in React
        UI->>API: 2. POST /risk-assessments/:raId/submit-answer { questionId, optionId }
        API->>DB: Verify status is IN_PROGRESS & fetch points from RiskQuestion
        API->>DB: Upsert answer in embedded answers[] array & save()
        API-->>UI: Return HTTP 200 { message: "Answer saved successfully" }
    end

    Note over UI,DB: State 2: COMPLETED (Finalization & Scoring Gate)
    UI->>API: 3. POST /risk-assessments/:raId/complete-assessment (No payload)
    API->>DB: Verify all questions answered (answers.length >= totalQuestions)
    API->>API: Sum points & derive ScoreCategory (Conservative, Moderate, Aggressive)
    API->>DB: Set status: COMPLETED, completedAt, totalScore & save()
    API-->>UI: Return RaResultResponseDto (Final Category & Score)

    Note over UI,DB: Downstream Consumption
    UI->>API: 4. GET /risk-assessments/clients/:clientId/latest
    API->>DB: Query { client, status: "COMPLETED" } (Compound Index)
    DB-->>API: Return latest completed assessment (unlocks Portfolio Recommendation)
```

1. **Assessment Initialization & Draft Resumption (`IN_PROGRESS`):**
   When the advisor opens the risk module for a client, the frontend calls `POST /risk-assessments/start-assessment` with `{ clientId }`. The backend queries MongoDB for an existing assessment where `status === AssessmentStatus.IN_PROGRESS`. If found, it returns the existing draft so the user can resume where they left off; if not found, it creates a new record initialized to `status: AssessmentStatus.IN_PROGRESS` with an empty `answers: []` array.

2. **Incremental Option Auto-Save (Real-Time Submissions):**
   The application does **not** batch all answers into a single submit at the end. Instead, each time the advisor/client clicks an option in `AssessmentWizard.tsx`, the frontend optimistically updates React component state and immediately dispatches `POST /risk-assessments/:raId/submit-answer` with payload `{ questionId, optionId }`.

3. **Server-Side Validation & Tamper-Proof Storage (`IN_PROGRESS`):**
   Upon receiving each answer, `RiskService.submitAnswer`:
   - Enforces state boundaries: throws `409 Conflict` if the assessment is already in `COMPLETED` state.
   - Prevents score spoofing: looks up the true `points` for `optionId` directly from the database `RiskQuestion` bank rather than trusting any points value from the frontend.
   - Upserts into the embedded `assessment.answers` array in MongoDB (updating `points`, `selectedOption`, and `answeredAt` if previously answered, or appending a new entry).

4. **Wizard Completion Gate (`POST .../complete-assessment`):**
   When the advisor reaches the final question and clicks "Finalize", the frontend calls `POST /risk-assessments/:raId/complete-assessment`. **No answers are sent in this request body**—only `:raId` in the URL parameter. The backend acts as a strict compliance gate, verifying that `assessment.answers.length >= totalQuestions`. If any questions are unanswered, it rejects completion with `400 Bad Request`.

5. **Server-Side Scoring & State Transition (`COMPLETED`):**
   Once verified, the backend aggregates total points (`answers.reduce((acc, ans) => acc + ans.points, 0)`), maps the score to an approved regulatory risk profile (`CONSERVATIVE`, `MODERATE`, `GROWTH`, or `AGGRESSIVE`), stamps `completedAt: new Date()`, and permanently transitions the document to `status: AssessmentStatus.COMPLETED`.

6. **Downstream Advisory Compliance Gate (Immutable Consumption):**
   Once `COMPLETED`, the assessment becomes immutable and serves as the regulatory pre-requisite across the advisory platform. Downstream services (such as Portfolio Recommendation generation and AI Copilot rebalancing) query `GET /risk-assessments/clients/:clientId/latest` (accelerated by compound index `{ client: 1, status: 1, completedAt: -1 }`). If no completed assessment exists, recommendation creation is blocked by SEBI suitability compliance gates.

#### Code References
- **Risk Assessment Schema & Subdocument:** `backend-nodejs/src/modules/riskappetite/models/RiskAssessment.ts`
- **Question Bank Schema:** `backend-nodejs/src/modules/riskappetite/models/RiskQuestion.ts`
- **Risk Service Business Logic:** `backend-nodejs/src/modules/riskappetite/services/RiskService.ts`
- **Risk Assessment Routes:** `backend-nodejs/src/modules/riskappetite/routes/riskRoutes.ts`
- **Frontend UI Wizard:** `frontend/src/modules/risk-appetite/AssessmentWizard.tsx`
- **Frontend RTK Query API:** `frontend/src/services/api/riskAppetiteApi.ts`

#### Notable Trade-offs & Potential Interviewer Pushback
- **Pushback: "Why make a network call on every option select instead of submitting the entire form once at the end?"**
  - *Trade-off:* Network chatter vs. session resilience and zero data loss.
  - *Defense:* A risk assessment often involves in-person or remote advisor-client meetings that can be interrupted (browser tab closed, network disconnection, client hesitation). Incremental per-option persistence guarantees that draft progress is never lost. The client can resume anytime. Furthermore, by submitting only IDs (`questionId`, `optionId`), each payload is minimal (~100 bytes), resulting in negligible database and network overhead.
- **Pushback: "Why calculate score and risk category on the backend instead of the frontend?"**
  - *Trade-off:* Server computational overhead vs. regulatory compliance and security.
  - *Defense:* In wealth management, risk category assignment is a SEBI/regulatory mandate that dictates what financial products can be sold to an investor. Computing scores on the client side would expose scoring formulas and point thresholds, allowing malicious actors to manipulate inputs or request payloads to classify aggressive investors as conservative or vice-versa. Computing strictly server-side ensures auditability and regulatory compliance.

---

### 9. Concurrency & Atomic Operations (Race Conditions & High-Throughput Safety)

#### Question
> **How do you handle concurrency, race conditions, and atomic updates in your Node.js and MongoDB backend? Can you walk through specific race conditions you resolved?**

#### Comprehensive Answer

In MongoDB, **single-document operations (`updateOne`, `findOneAndUpdate`) are natively atomic** at the WiredTiger storage engine level. We leverage atomic operators (`$setOnInsert`, `$set` with positional `$`, `$push`, and conditional query filters) to prevent race conditions without needing heavy multi-document distributed transactions.

Here are four production concurrency issues we resolved:

---

##### 1. Double-Click Assessment Creation (TOCTOU Race Condition)
* **The Bug:** When an advisor rapidly double-clicks "Start Assessment", two concurrent HTTP requests arrive simultaneously. Both execute `findOne({ client, status: IN_PROGRESS })`, both find nothing (`null`), and both execute `create()`. Result: Duplicate active in-progress assessments for the same client.
* **The Atomic Fix:** Replace two-step check-then-insert with an **atomic upsert** (`findOneAndUpdate` with `upsert: true` and `$setOnInsert`):
  ```typescript
  // RiskService.ts
  const assessment = await RiskAssessment.findOneAndUpdate(
    { client: clientObjectId, status: AssessmentStatus.IN_PROGRESS },
    {
      $setOnInsert: {
        client: clientObjectId,
        status: AssessmentStatus.IN_PROGRESS,
        answers: [],
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  ```
* **Why it works:** MongoDB executes the find-or-insert as a single atomic operation. Only one document is ever created; concurrent calls return the exact same in-progress document.

---

##### 2. Lost Updates on Rapid Answer Submissions (Read-Modify-Write Anomaly)
* **The Bug:** When answering questions in fast succession, Request A (Q1) and Request B (Q2) both load the full assessment document in memory at the same time. Request A pushes Q1 and saves. Request B pushes Q2 to its stale in-memory array and calls `assessment.save()`, completely overwriting and erasing Q1.
* **The Atomic Fix:** Eliminate in-memory array mutation and `save()`. Use MongoDB's **atomic positional operator (`$`)** for updates and conditional `$push` for new answers:
  ```typescript
  // RiskService.ts
  // 1. In-place atomic update if question was previously answered
  const updateResult = await RiskAssessment.updateOne(
    { _id: assessmentObjectId, status: AssessmentStatus.IN_PROGRESS, "answers.question": questionObjectId },
    { $set: { "answers.$.selectedOption": optionObjectId, "answers.$.points": option.points, "answers.$.answeredAt": new Date() } }
  );

  // 2. If question not yet answered, atomically push without touching other answers
  if (updateResult.matchedCount === 0) {
    await RiskAssessment.updateOne(
      { _id: assessmentObjectId, status: AssessmentStatus.IN_PROGRESS, "answers.question": { $ne: questionObjectId } },
      { $push: { answers: { question: questionObjectId, selectedOption: optionObjectId, points: option.points, answeredAt: new Date() } } }
    );
  }
  ```
* **Why it works:** Database-level granular modifications guarantee that concurrent submissions for different questions never overwrite each other.

---

##### 3. Double Finalization & Recalculation (CAS State Transition)
* **The Bug:** If "Finalize Assessment" is clicked twice or submitted concurrently, both requests pass the preliminary in-memory check, recalculate scores, and overwrite the completion timestamp.
* **The Atomic Fix:** An **atomic Compare-And-Swap (CAS)** state guard in `findOneAndUpdate`:
  ```typescript
  // RiskService.ts
  const saved = await RiskAssessment.findOneAndUpdate(
    { _id: new Types.ObjectId(raId), status: AssessmentStatus.IN_PROGRESS },
    { $set: { status: AssessmentStatus.COMPLETED, totalScore, scoreCategory, completedAt: new Date() } },
    { new: true }
  );
  if (!saved) {
    throw new AppError("Assessment is already completed and scored", 409);
  }
  ```
* **Why it works:** The database condition `{ status: AssessmentStatus.IN_PROGRESS }` acts as a lock. Exactly one request succeeds; the concurrent request matches 0 documents and fails with `409 Conflict`.

---

##### 4. Duplicate PDF Generation & S3 Upload Jobs (Single-Roundtrip Atomic Lock)
* **The Bug:** Compiling recommendation PDFs takes several seconds. If an advisor clicks "Generate PDF" multiple times, multiple asynchronous worker jobs (`generatePdfAsync`) are spawned in parallel, wasting CPU and causing racing S3 uploads.
* **The Atomic Fix:** A **single-roundtrip atomic status lock** transitioning status from `SAVED` to `GENERATING`:
  ```typescript
  // portfolioReviewService.ts
  const lockedRecommendation = await PortfolioRecommendation.findOneAndUpdate(
    {
      _id: recObjectId,
      status: { $nin: [RecommendationStatus.GENERATING, RecommendationStatus.PDF_GENERATED] },
    },
    { $set: { status: RecommendationStatus.GENERATING } },
    { new: true }
  ).populate('funds.eligibleFund');

  // Lock acquired: spawn background worker exactly once
  if (lockedRecommendation) {
    this.generatePdfAsync(recommendationId).catch((err) => logger.error({ err }, 'PDF error'));
    return await this.mapToRecommendationResponse(lockedRecommendation);
  }

  // Lock missed: return existing in-flight state without duplicate job
  const current = await PortfolioRecommendation.findById(recObjectId).populate('funds.eligibleFund');
  return await this.mapToRecommendationResponse(current);
  ```
* **Why it works:** Only the first request matches the `$nin` filter and acquires the `GENERATING` lock. All concurrent or duplicate clicks miss the filter and exit immediately without spawning duplicate background workers.

---

##### 5. Practical Locking & Deadlock Prevention (MongoDB vs. PostgreSQL)
* **1. How MongoDB locks in our app (Atomic Single-Document Lock):**
  We do not hold manual, long-lived locks. Single-document operations (`findOneAndUpdate`, `$set`, `$push`) are natively atomic at the document level for microseconds:
  ```typescript
  // Atomic CAS acts as a document-level lock without holding connection threads
  const locked = await PortfolioRecommendation.findOneAndUpdate(
    { _id: recId, status: { $nin: ['GENERATING', RecommendationStatus.PDF_GENERATED] } },
    { $set: { status: 'GENERATING' } },
    { new: true }
  );
  ```
* **2. MongoDB vs. PostgreSQL:** PostgreSQL uses pessimistic row-level locks (`SELECT ... FOR UPDATE`), whereas MongoDB relies on optimistic atomic updates (`findOneAndUpdate` with status criteria).
* **3. Deadlock Prevention via Global Lock Ordering (Resource Sorting):**
  - Deadlocks are prevented by design because embedded subdocuments (`answers`, `entries`) mutate only **1 document at a time**.
  - For multi-document updates (e.g. bulk reassigning clients), sorting the IDs alphabetically eliminates circular wait deadlocks:
  ```typescript
  // clientService.ts - Sort IDs to enforce identical lock acquisition order
  const sortedClientIds = data.clientIds.sort();
  const clientObjectIds = sortedClientIds.map((id: string) => new Types.ObjectId(id));

  await Client.updateMany(
    { _id: { $in: clientObjectIds } },
    { $set: { relationshipManager: rmUser._id } }
  );
  ```
  - *Why sorting prevents deadlocks:* If Txn 1 processes `[A, B]` and Txn 2 processes `[B, A]`, Txn 1 locks A and waits for B, while Txn 2 locks B and waits for A (circular deadlock). Sorting forces both to acquire locks in the exact order `A -> B`. Txn 2 waits at Client A before it can touch Client B, making circular deadlocks impossible.

---

##### 6. Two-Tier Idempotency Architecture (Preventing Duplicate Financial Operations)
*Question: "How do you prevent duplicate financial proposals or repeated S3 file uploads when a network disconnects or an AI agent retries?"*

We implement a **Two-Tier Idempotency Architecture** (the standard Stripe / AWS pattern):
- **Level 1 (HTTP Middleware):** Protects against network retries by checking the `Idempotency-Key` header before any business logic runs.
- **Level 2 (Database Layer):** Protects database integrity using atomic CAS guards and unique indexes even if a request lacks the header.

```
[Client / AI Agent Retry]
         │
         ▼
┌──────────────────────────────────────┐
│  Level 1: idempotencyMiddleware      │  <-- Intercepts retry via Idempotency-Key header
│  (X-Cache-Lookup: HIT)               │      Replays saved response in 1ms without touching DB!
└──────────────────────────────────────┘
         │ (Only first unique request passes)
         ▼
┌──────────────────────────────────────┐
│  Level 2: Database Constraints       │  <-- Hard safety net (CAS status guards, unique PAN)
│  (Atomic findOneAndUpdate)           │      Guarantees no data corruption occurs
└──────────────────────────────────────┘
```

###### Complete Execution Flow of `idempotencyMiddleware.ts`:

```
Incoming Request with 'Idempotency-Key: <UUID>'
       │
       ▼
1. Compute SHA-256 hash of req.body
       │
       ▼
2. Query MongoDB: IdempotencyKey.findOne({ key })
       │
       ├─► [Case A: Key Found & status === 'RESOLVED']
       │     └─► Return saved response immediately (X-Cache-Lookup: HIT). Controller is SKIPPED.
       │
       ├─► [Case B: Key Found & status === 'PENDING']
       │     └─► Return 409 Conflict ("A request with this key is currently being processed").
       │
       ├─► [Case C: Key Found but payload hash or method does not match]
       │     └─► Return 422 Unprocessable Entity ("Idempotency key reused with mismatched data").
       │
       └─► [Case D: Key NOT Found (New Request)]
             ├─ 1. Insert record into MongoDB with status: 'PENDING'
             ├─ 2. Call next() to run controller and domain services
             └─ 3. Intercept response (res.json):
                     ├── If 2xx/3xx Success: Update record to status: 'RESOLVED' with saved response body
                     └── If 4xx/5xx Error: Delete pending record so the user can cleanly retry
```

**Why This Matters in Practice:**
1. **Database Shielding:** When thousands of clients retry during a network blip (a "retry storm"), Level 1 intercepts them at the edge, shielding our database from overload.
2. **How Cached Data Is Sent Back (Direct In-Memory Replay):**
   - The initial successful response is captured by intercepting `res.json` and saved directly into the `responseBody` and `statusCode` fields of the `IdempotencyKey` MongoDB document.
   - When a duplicate request arrives with the same key, `idempotencyMiddleware` finds `status === 'RESOLVED'`, attaches headers `X-Cache-Lookup: HIT` and `X-Idempotency-Key`, and immediately replays `res.status(existing.statusCode).json(existing.responseBody)`.
   - The controller, domain business logic, and secondary database queries are completely skipped, serving the identical response in ~1ms.
3. **Automatic 24-Hour Cleanup:** Stored in MongoDB collection `idempotencykeys` with a TTL index (`expireAfterSeconds: 86400`) so records auto-delete after 24 hours without manual cron maintenance.

**Key Endpoints Protected:**
- `POST /portfolio-recommendations` (creates portfolio proposals)
- `POST /portfolio-reviews/ecas/upload` (uploads eCAS PDFs to S3 and parses mutual funds)
- `POST /portfolio-recommendations/:id/generate-pdf` (triggers background PDF compilation)
- `POST /risk-assessments/start-assessment` (initializes or resumes questionnaires)
- `POST /risk-assessments/:raId/complete-assessment` (finalizes risk scores)
- `POST /clients` (onboards new clients)
- `POST /clients/bulk-reassign` (reassigns client portfolios in bulk)

**Frontend Integration & Key Generation (`RTK Query` & Component Drawers):**
- In mutating drawers like [`BulkReassignDrawer.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/client-manager/BulkReassignDrawer.tsx) or [`ProposalDrawer.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/portfolio-reviews/ProposalDrawer/ProposalDrawer.tsx), the client generates a unique UUID `Idempotency-Key` at the start of the action.
- The key is attached to the request headers via RTK Query mutation configuration.
- If the advisor's connection drops or the browser automatically retries, the server recognizes the key, skips re-executing reallocations or database updates, and immediately returns the cached response, preventing accidental double-assignment or duplicate recommendation records.

---

### 10. Architectural and Implementation Defense

This section uses the **6 W's of Backend Engineering** across each component of our pipeline:
1. **What was built?** (The technique)
2. **Why this? (Choices & Trade-offs)** (Why this over other options?)
3. **How was it checked?** (Verification & evaluation)
4. **What unit tests? (Pseudo-code)** (Specific test cases)
5. **Where are logs & metrics?** (Observability in production)
6. **What if it breaks? (Edge cases)** (Safe failure handling)

---

#### 10.1 RAG Deepdive (Stages 1 to 6)

> [!NOTE]
> **Architectural Pattern: Adaptive RAG**  
> Unlike a naive linear RAG pipeline that searches once and blindly feeds whatever it finds to an LLM, our architecture implements **Adaptive RAG** (with Corrective RAG / Self-RAG principles). Intermediate retrieval results are evaluated at runtime by an **Evidence Quality Gate (0.65 threshold)**. If the evidence is weak, the system adapts dynamically—reformulating the search query via canonical expansion and re-retrieving. If evidence remains insufficient, it triggers defensive degradation (safe refusal) rather than letting the AI hallucinate financial figures.

##### Stage 1: Document Ingestion & Boundary-Aware Chunking

*Code References:*
- **PDF Parser Service:** `backend-nodejs/src/modules/portfolioreview/services/pdfDocumentParserService.ts`
- **Document Chunking Service:** `backend-nodejs/src/modules/portfolioreview/services/documentChunkingService.ts`
- **Fund Ingestion Service:** `backend-nodejs/src/modules/portfolioreview/services/fundDocumentIngestionService.ts`

###### 1. What was built?
1. **In-Memory Buffer Extraction (`pdfDocumentParserService`):**
   Extracts text page-by-page directly from memory buffers by parsing native PDF object streams (`BT ... ET` text blocks and parenthesized text literals `(...)`) without temporary files, converting the raw stream into clean text per page.
2. **Boundary-Aware Hierarchical Chunking Engine (`documentChunkingService`):**
   Executes a 3-tier hierarchical fallback directly in Node.js CPU memory instead of arbitrary slicing or naive sentence splitting:
   - **Tier 1 (Page-Level Fast Path):** If an entire page contains $\le 1200$ characters, it bypasses sub-chunking completely and is preserved as a single, contiguous chunk with its original page structure intact.
   - **Tier 2 (Paragraph Aggregation):** For larger pages, it segments text by paragraph boundaries (`\n\s*\n`) and accumulates paragraphs into a **`1200 character` target window** (~250–300 words). This ensures related tabular rows, disclaimers, and comma-separated lists of holdings stay grouped together in the same chunk.
   - **Tier 3 (Sentence-Level Fallback):** Only when an individual paragraph exceeds the 1200-character ceiling does it fall back to splitting by sentence terminals via lookbehind regex (`/(?<=[.!?])\s+/`). It deliberately avoids splitting on commas (`,`) so financial figures, decimal percentages (e.g. `0.72%`), and comma-separated lists are never fragmented.
   - **Contextual Continuity Overlap:** Retains a **`200 character` sliding overlap window** (~35–40 words) from the previous chunk's tail to ensure concepts straddling chunk boundaries are not severed.
3. **Structured Metadata Tagging:**
   Every chunk is enriched with a serialized JSON metadata string containing `isin`, `schemeName`, `sourceFile`, `pageNumber`, and `chunkIndex`.

###### 2. Why this? (Choices & Trade-offs)
- **Why 1200 Characters (~250 Words) as the Target Chunk Size? (The "Goldilocks Zone"):**
  - *Simple Definition:* In plain English, "Goldilocks Zone" means *not too big, not too small — just right*.
  - *Natural Size of Mutual Fund Factsheet Sections:* In Indian mutual fund factsheets (HDFC, SBI, ICICI, etc.), key disclosure blocks (e.g., *Exit Load conditions*, *Total Expense Ratio [TER] breakdowns*, *Top 10 Holdings tables*, or *Investment Objectives*) naturally span **150 to 250 words**. A 1200-character window ensures an entire table, its numbers, and its footnotes fit together into a single, complete unit.
  - *Why Not Bigger? (Avoids Semantic Dilution / Full Page > 2,500 chars):* If an entire 3,500-character page is embedded into a single vector, all topics (manager commentary, returns, fees) get blended together. When an advisor searches for *"exit load before 365 days"*, the search engine misses it because those two lines get drowned out by 750 words of unrelated commentary.
  - *Why Not Smaller? (Avoids Context Fragmentation / Sentences < 500 chars):* If chunks are cut into tiny fragments, numbers lose their context. A chunk saying only `"TER: 0.72%"` loses the fund name, share class (*Direct vs. Regular*), and date, misleading the LLM.
  - *LLM Prompt Token Budget & Retrieval Packing:* With 1200 characters (~250–300 tokens), retrieving the Top 5 most relevant chunks totals only $\sim 1,500$ tokens. This responds quickly ($< 1\text{s}$), minimizes API cost, and prevents the LLM from suffering "lost-in-the-middle" attention degradation.
  - *Industry Standard Verification & Backup:*
    - In LLM token math, $1\text{ token} \approx 4\text{ characters} \approx 0.75\text{ words}$. Therefore, $1,200\text{ characters} \approx 250\text{ words} \approx 300\text{ tokens}$.
    - Standard financial benchmarks like **FinanceBench** (Patronus AI / arXiv), which evaluate RAG accuracy on SEC filings and factsheets, standardize on **256 tokens (~200–250 words)** for metric and fee retrieval because it provides the highest precision for specific numeric queries.
    - Our **200-character overlap window** represents **~17% of the chunk size**, which directly verifies and aligns with enterprise RAG recommendations (Azure AI, NVIDIA) specifying a **10% to 25% overlap** to preserve boundary context across chunks.
- **Why in our Financial Context:**
  Mutual fund factsheets and Scheme Information Documents (SIDs) are dense with financial tables, benchmark returns, and fee metrics (e.g., `Direct Plan TER: 0.72%`, `1Y CAGR: 18.4%`).
  - Naive fixed-character slicing (e.g. cutting strictly every 500 characters) bisects critical numbers across chunk boundaries (`"0."` in chunk 1 and `"72%"` in chunk 2), destroying mathematical coherence.
  - Boundary-aware splitting ensures whole sentences and tabular rows stay intact. The 200-character overlap guarantees that context leading into or out of a table is never severed.

- **Why Not Semantic Chunking? (Direct Factsheet vs. Factsheet Comparison):**
  - *Network & Cost Overhead:* On a single 3-page factsheet (~200 lines), semantic chunking requires generating an embedding for **all 200 individual lines across the network** just to calculate cosine distance drops between sentences, burning 200+ API calls and risking HTTP 429 quota exhaustion. Boundary-aware chunking runs in-process in Node.js using CPU string operations ($< 5\text{ ms}$) and makes only **10–12 total API calls** for the final chunks.
  - *Table Fragmentation Flaw:* Factsheets pack completely different metrics side-by-side (`HDFC Bank: 8.2%` followed by `TER: 0.72%` followed by `Turnover: 24.5%`). A semantic distance algorithm perceives a topic shift on almost every line, fracturing tables into isolated 1-line orphan chunks (e.g. `TER: 0.72%` stripped of its fund name and AUM context). Boundary-aware chunking preserves the fund header, tables, and notes together in a cohesive 1200-character window.

- **Why Not Page-Level Chunking?**
  Embedding an entire page (3,000+ characters) dilutes semantic density. A specific query like *"exit load after 365 days"* gets drowned out by the other 800 words on the page during vector similarity search.

###### 3. How was it checked?
* **Manual Inspection (During Local Dev):** Tested with real SEBI mutual fund factsheets to visually verify the 3-tier hierarchy: small disclosure pages were preserved whole, multi-paragraph pages split on natural paragraph/sentence boundaries (`\n\n`, `[.!?]`) without cutting mid-word, and comma-separated holdings/NAV tables remained completely intact in their original chunks.
* **Automated Unit Tests (Vitest):** Covered under section 4 below with automated tests for small-page bypass, multi-sentence overlap, and empty document handling.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: Small Page Fast-Path (Single Chunk Preservation)**
  * Mock a PDF page with 500 characters of text (under the 1200-character ceiling).
  * Call `chunkDocumentPages` with target size 1200.
  * Expect exactly 1 chunk to be returned.
  * Expect chunk text to match original input text 100% without arbitrary slicing.
  * Expect `pageNumber` to be 1.

* **Test Case 2: Boundary-Aware Splitting & Sliding Overlap**
  * Mock a PDF page with 2500 characters of multi-sentence financial text.
  * Call `chunkDocumentPages` with target size 1200 and overlap 200.
  * Expect return of more than 1 chunk.
  * Expect Chunk 1 to terminate cleanly on a natural boundary (`\n\n` or `[.!?]`), keeping comma-separated numbers and tables intact.
  * Expect Chunk 2 to begin with the last ~200 characters of Chunk 1 to confirm context overlap.

* **Test Case 3: Metadata Tagging & Deserialization**
  * Mock a page with known attributes (`ISIN: INF789`, `Page: 3`, `Filename: factsheet.pdf`).
  * Call `chunkDocumentPages`.
  * Expect `metadata` property on every returned chunk to be valid parseable JSON.
  * Parse JSON and expect fields to match: `isin === 'INF789'`, `pageNumber === 3`, `sourceFile === 'factsheet.pdf'`.
  * Expect `chunkIndex` to start at 0 and increment sequentially.

* **Test Case 4: Defensive Empty Document Handling**
  * Pass an empty array of pages `[]` or a page with only whitespace.
  * Call `chunkDocumentPages`.
  * Expect it to return an empty array `[]` without throwing errors or unhandled exceptions.

###### 5. Where are logs & metrics?
- **Difference Between Logs and Metrics:**
  - **Logs (Pino):** Tell the story of a single event with details (e.g. *"Which file failed, what is its ISIN, and what went wrong?"*). Used for debugging.
  - **Metrics (Prometheus):** Numbers added up over time across the whole app (e.g. *"How many total files failed today?"* or *"How fast is Google responding on average?"*). Used for live charts and alarms.

- **Structured Pino Logs (Event Details):**
  - *When starting a file:* `logger.info({ isin, file }, 'Ingesting document...')`
  - *When a PDF cannot be read:* `logger.warn({ file }, 'No text extracted from document; skipping chunking.')`
  - *When chunks are saved:* `logger.info({ chunks: count }, 'Successfully persisted document chunks with embeddings')`

- **Prometheus Metrics (System Health):**
  - `rag_embedding_latency_seconds` *(Histogram)*:
    - Measures how many seconds Google Gemini takes to create vector embeddings for our chunks.
    - Helps us set alerts if Google's API starts slowing down.
  - `rag_embedding_calls_total{status="success|failure"}` *(Counter)*:
    - Counts every call made to Google's embedding API, tagged by success or failure.
    - Warns us immediately if we hit rate limits (HTTP 429) or if an API key stops working.
  - `rag_retrieval_duration_seconds` *(Histogram)*:
    - Measures how fast MongoDB finds matching chunks when an advisor searches.
    - Ensures our database queries stay super fast (under 50 milliseconds).
  - `rag_synthesis_total{grounded="true|false"}` *(Counter)*:
    - Counts how many total AI answers were generated, tagged by whether good factsheet evidence was found (`grounded="true"`) or if the system safely refused to answer because info was missing (`grounded="false"`).
    - Shows how often advisors ask about funds that haven't been uploaded yet.

###### 6. What if it breaks? (Edge cases)
1. **Scanned or Image-Only PDF (No selectable text):**
   - *What happens:* If someone uploads a scanned image saved as a PDF, the parser finds no actual text stream (`BT ... ET`) and returns an empty list `[]`.
   - *How it is handled:* The app logs a warning with the file name and skips chunking for that file. It marks the document as skipped in the summary report and moves to the next file without crashing the server.
2. **Tables Without Full Stops (No Periods):**
   - *What happens:* Financial tables often show rows of numbers without periods (`.`) at the end of each line.
   - *How it is handled:* The chunker looks for paragraph breaks (double empty lines `\n\n`) first before checking for sentence periods (`[.!?]`). This keeps table blocks together as natural groups without getting confused by missing periods.

---

##### Stage 2: Dense Embeddings & Idempotent Vector Storage

*Code References:*
- **Gemini Embedding Service:** `backend-nodejs/src/common/services/geminiEmbeddingService.ts`
- **Embedding Model Schema:** `backend-nodejs/src/modules/portfolioreview/models/FundDocumentEmbedding.ts`
- **Fund Ingestion Service:** `backend-nodejs/src/modules/portfolioreview/services/fundDocumentIngestionService.ts`
- **Resilience & Backoff Utility:** `backend-nodejs/src/common/utils/resilience.ts`

###### 1. What was built?
1. **Dense Semantic Embeddings (`geminiEmbeddingService`):**
   Generates 768-dimensional float vectors using Google Gemini's `text-embedding-004` model.
2. **Unified Document Collection (`FundDocumentEmbedding`):**
   Stores chunk text, parent metadata, document type, score category, and the 768-dimensional float vector directly in the MongoDB collection `fund_document_embeddings`.
   - *Why no separate vector DB here?* Modern MongoDB natively supports vector indexing. Keeping vectors in the same database avoids the "dual-database problem" (data getting out of sync if one database fails) and eliminates the latency of making extra network calls to an outside service like Pinecone.
3. **Atomic Purge-and-Replace (Idempotent Deletes):**
   Before inserting new chunks for a document, the service calls:
   `FundDocumentEmbedding.deleteMany({ isin: meta.isin, documentType: meta.documentType })`
   - *Why?* Deleting older chunks first ensures that re-uploading a factsheet or retrying a failed job never creates duplicate chunks or conflicting stale data.
4. **Compound B-Tree Indexes:**
   - `{ isin: 1, documentType: 1 }`: Guarantees sub-millisecond atomic purges during document re-ingestion.
   - `{ isin: 1, scoreCategory: 1 }`: Enables fast candidate-filtering matching the client's SEBI risk suitability profile.

###### 2. Why this? (Choices & Trade-offs)
- **Why Store Vectors in MongoDB Instead of a Dedicated Vector DB (Pinecone / Milvus / Qdrant)?**
  - *Catalog Scale:* Our curated mutual fund catalog contains ~50–100 funds (~2,000–5,000 total text chunks).
  - *Infrastructure Overhead vs. Simplicity:* Introducing a separate vector database cluster adds another external service to pay for, secure, back up, and monitor.
  - *Distributed State Consistency:* Dual-writing to MongoDB (for transactional client data) and a third-party vector DB creates distributed sync drift. If one write fails, the databases become inconsistent. Storing embeddings directly in MongoDB keeps our CRM entities and vector knowledge in **one unified database** with zero synchronization lag.

- **Why Idempotent Purge-and-Replace (`deleteMany` before `insertMany`)?**
  - AMCs publish updated factsheets every month, and background ingestion jobs can be interrupted or retried.
  - Simply appending new chunks would create duplicate records and cause the vector index to return both old and new conflicting expense ratios (TER) for the exact same fund.
  - Pre-deleting ensures that re-running ingestion 1 time or 10 times results in the exact same clean, single source of truth.

- **Why Compound Index `{ isin: 1, documentType: 1 }`?**
  - Without this index, `deleteMany({ isin, documentType })` would force a full collection scan (**COLLSCAN**) across all chunks every time an advisor uploads a PDF. With the index, MongoDB performs an $O(\log N)$ **IXSCAN** and deletes only the matching chunks in single-digit milliseconds.

###### 3. How was it checked?
* **Manual Database Verification (During Local Dev):**
  - *Idempotency Check:* Ingested the same 4-page factsheet 5 times in Postman; queried MongoDB count to confirm the collection retained exactly the latest 12 chunks with zero duplicate records.
  - *Index Profiling (`explain()`):* Ran `.explain('executionStats')` on the deletion and filter queries directly in the MongoDB shell (`mongosh`) to verify that queries execute as an indexed **`IXSCAN`** in $< 2\text{ ms}$, completely avoiding full collection scans (**`COLLSCAN`**).
* **Automated Unit Tests (Vitest):** Covered under section 4 below using mock database models and spies.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: Idempotent Pre-Ingestion Deletion**
  * Seed MongoDB with 10 existing chunks for `ISIN: INF123` and `documentType: FACTSHEET`.
  * Call `ingestSingleFile` with an updated factsheet for the same `INF123`.
  * Expect `FundDocumentEmbedding.deleteMany` to be executed matching `{ isin: 'INF123', documentType: 'FACTSHEET' }`.
  * Query MongoDB and expect total chunks for `INF123` to equal only the new chunk count (e.g., 12), with all 10 old chunks completely removed.

* **Test Case 2: Embedding Generation & Vector Dimension Integrity**
  * Mock Gemini Embedding API to return a 768-dimensional float array.
  * Call `geminiEmbeddingService.getEmbedding("Sample mutual fund text")`.
  * Expect returned vector to be an Array of length exactly 768.
  * Verify every element in the array is a valid finite float (no `NaN` or `undefined`).

* **Test Case 3: Batch Persistence via `insertMany`**
  * Provide a list of 15 parsed chunks with their generated embeddings.
  * Execute the database persistence step.
  * Spy on `FundDocumentEmbedding.insertMany`.
  * Expect `insertMany` to be called exactly once with all 15 documents in a single batch (verifying no one-by-one database roundtrips).

* **Test Case 4: Transient Error Retries with Backoff**
  * Mock Gemini API to throw an HTTP 429 error on attempt 1 and return valid embeddings on attempt 2.
  * Call `getEmbedding`.
  * Expect `withRetryAndBackoff` to catch the 429, wait with exponential backoff + jitter, and retry.
  * Expect final result to resolve successfully on attempt 2 without bubbling an error to the caller.

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When deleting old chunks:* `logger.info({ isin, documentType }, 'Purging previous embeddings for idempotency')`
  * *When new chunks are saved:* `logger.info({ isin, documentType, chunks: count }, 'Successfully persisted document chunks with embeddings')`
  * *When embedding fails:* `logger.error({ err, isin }, 'Failed to generate embedding vector')`
* **Prometheus Metrics (System Health):**
  * `rag_embedding_latency_seconds` *(Histogram)*:
    - Tracks how many seconds it takes to create vector embeddings with Google Gemini.
    - Warns us if Google's embedding API slows down.
  * `rag_embedding_calls_total{status="success|failure"}` *(Counter)*:
    - Counts total embedding API calls made, tagged by success or failure.
    - Alerts us immediately if we hit Google's per-minute quota limits (HTTP 429).

###### 6. What if it breaks? (Edge cases)
1. **Google Rate-Limits (HTTP 429 - Too Many Requests):**
   - *What happens:* If we embed 50 chunks too fast, Google might temporarily block our calls.
   - *How it is handled:* Handled automatically using exponential backoff with randomized jitter (waiting and retrying up to 3 times) so the job doesn't fail.
2. **Crash in the Middle of Saving Chunks:**
   - *What happens:* If the server loses power or restarts right after `deleteMany` but before `insertMany` finishes.
   - *How it is handled:* The database is left in a clean empty state for that document, rather than having half-broken data. When the worker job runs again, it starts cleanly from scratch with zero duplicates.

---

##### Stage 3: Hybrid Retrieval & Candidate Filtering

*Code References:*
- **RAG Retrieval Service:** `backend-nodejs/src/modules/portfolioreview/services/ragRetrievalService.ts`
- **Eligible Fund Catalog Schema:** `backend-nodejs/src/modules/portfolioreview/models/EligibleFund.ts`
- **Fund Research Agent Tool:** `backend-nodejs/src/modules/agent/tools/fundResearchRagTool.ts`

###### 1. What was built?
1. **Candidate-Grounded Pre-Filtering (`resolveCandidateIsins`):**
   Before searching any text, the backend fetches the client's verified risk category (`CONSERVATIVE`, `MODERATE`, `AGGRESSIVE`) from MongoDB and finds matching active schemes in `EligibleFund`. Only the ISINs of approved funds are allowed to be searched.
2. **Hybrid Scoring Engine (70/30 Formula):**
   Searches the pre-filtered chunks using two complementary techniques and combines them:
   - **70% Dense Semantic Score:** Cosine similarity between the user query embedding and the chunk embedding vector.
   - **30% Lexical Keyword Score:** Token overlap between user query keywords and the chunk's text and fund name.
   - *Formula:* `hybridScore = (0.7 * semanticScore) + (0.3 * lexicalScore)`
3. **Reranking & Top-K Window Selection (`evidenceChunks: []`):**
   Sorts matching chunks descending by their combined hybrid score and returns a window of the top 5 highest-quality snippets (`topK = 5`, capped at 20) in `evidenceChunks: []`.
4. **Evidence Quality Gate via Peak Semantic Score (`maxSemanticScore`):**
   Checks if the single highest semantic score among the retrieved chunks (`maxSemanticScore = Math.max(...topScored.map(s => s.semanticScore))`) meets a minimum confidence threshold (`similarityThreshold`, default 0.65). If this peak score is too low, it flags `isSufficient = false` so the system knows the candidate evidence pool lacks verified facts.

###### 2. Why this? (Choices & Trade-offs)
- **Why Does Retrieval Return Top-K Chunks But the Quality Gate Evaluates Only the Peak Semantic Score (`maxSemanticScore`)?**
  - *Why return Top-K chunks (Top 5) instead of only the single #1 chunk?*
    - Complex financial questions require broad factual context that rarely fits in a single 500-token chunk. For example, answering *"Is this fund suitable for a conservative investor and what are its fees?"* requires the investment mandate chunk, the asset allocation chunk, the riskometer classification chunk, and the TER fee table chunk.
    - Returning the full window of `topK = 5` chunks supplies `assembleGroundedPrompt()` with complete multi-chunk evidence to construct numbered citations (`[Source 1]`, `[Source 2]`, ... `[Source 5]`).
  - *Why evaluate peak semantic score (`maxSemanticScore`) instead of the average score across all top-K chunks?*
    - **Avoiding Score Dilution from Secondary Chunks:** In mutual fund disclosures, a specific metric (e.g., TER of 0.76% or exit load terms) is concentrated in **one exact chunk** (scoring e.g. `0.88`), while supporting background chunks (e.g., fund history, benchmark index) naturally score lower (e.g. `0.52`).
    - If the Quality Gate evaluated an arithmetic mean:
      $$\text{Mean Score} = \frac{0.88 + 0.58 + 0.54 + 0.51 + 0.49}{5} = 0.60$$
      The average (0.60) would fall below the 0.65 threshold! The system would falsely reject an accurate, verifiable answer and trigger an unneeded safe refusal.
    - **The Factual Bullseye Guarantee:** Checking `maxSemanticScore >= 0.65` guarantees that **at least one retrieved chunk hit the factual bullseye**. If the single best chunk in the entire top-K window cannot even reach 0.65, it is mathematically certain that all lower-ranked chunks are even weaker noise, proving the entire retrieved set is insufficient.

- **Why this Simple Scoring (KISS Principle) Instead of Complex Re-ranking Algorithms?**
  - *Keep It Simple (KISS):* Because we pre-filter candidate funds by the client's SEBI risk category first, our search pool is already narrowed down to just 20–50 chunks. A simple combination of vector similarity (meaning) and keyword matching (exact fund names) ran in under 1 millisecond directly in Node.js CPU memory.
  - *The Results Were Proven and Acceptable:* When tested against our Golden Dataset of mutual fund queries (`ragBenchmarkRetrieval.test.ts`), this simple scoring achieved over **80% Recall@5** and a **0.75 Mean Reciprocal Rank (MRR)**. Since the accuracy was already high and completely acceptable for compliant recommendations, there was no reason to add complexity.
  - *Avoided Complex Checking and Evaluation Overhead:* Any more complex re-ranking algorithm (like cross-encoders or multi-stage neural rankers) would require an elaborate evaluation setup, continuous hyperparameter tuning, and heavy maintenance overhead without giving any noticeable real-world benefit for our catalog size.

- **Why Hybrid Search (70% Vector + 30% Keyword) Instead of Pure Vector Search?**
  - Pure vector search understands concepts (e.g. *"low cost"* matching *"TER"*), but is weak at exact names and numbers. In finance, it can accidentally rank the wrong fund's factsheet (like pulling SBI Large Cap when the user asked for HDFC Large Cap because both describe large caps similarly).
  - Adding the 30% keyword score gives an immediate boost to chunks that contain the exact fund name and ticker, ensuring the right fund always wins the top spot.

- **How Does the App Decide Between Semantic and Keyword Search for Questions Like "Find the TER of Parag Parikh"? Is Semantic Search Triggered for All Questions Even When it Seems Expensive or Unnecessary?**
  - *Both Run Together by Default (No Query Routing):* The backend does **not** try to classify queries or decide whether to use keyword or vector search. Every search automatically runs both (70% vector + 30% keyword) at the same time.
  - *Why Not Skip Semantic Search for Specific Questions Like "Find the TER of Parag Parikh"?*
    - **The Everyday Language Gap:** An advisor might type *"What is the **cost** of Parag Parikh fund?"* or *"What are the **annual charges**?"*. Mutual fund regulatory factsheets never use the word *"cost"*—they only write *"Total Expense Ratio"* or *"TER"*. A pure keyword search looking for *"cost"* would return **zero results** and fail completely! Semantic vector search is necessary because it understands that *"cost"* means the same thing as *"TER"*.
    - **Preventing Fund Name Confusion:** At the same time, pure vector search alone can confuse similar mutual funds (like Parag Parikh Flexi Cap vs. HDFC Flexi Cap) because both have similar flexi-cap descriptions. The 30% keyword score ensures that any chunk with the exact name *"Parag Parikh"* gets an immediate boost and wins the top spot.
  - *Why Semantic Search is NOT Computationally Expensive in Our Architecture:*
    - **Search Pool is Already Tiny (20–50 Chunks):** We pre-filter funds by the client's SEBI risk category *before* searching. We never search across thousands of documents—only 20 to 50 chunks for approved funds.
    - **Runs in Under 1 Millisecond on CPU:** Doing the vector math (cosine distance) for 30 chunks runs directly in Node.js CPU memory in $< 1\text{ ms}$.
    - **Only 1 Network API Call:** We only call Google's `text-embedding-004` once to convert the user's question into a vector (~150 ms). All document chunks were already converted and saved in MongoDB offline during upload.
    - **Simple and Reliable (KISS):** Adding a separate "router" or AI step to guess if a question is keyword-based or concept-based would add extra delay, costs, and bugs. Running both together in our 70/30 formula gives the best accuracy every time with zero routing overhead.

- **Why Pre-Filter by `EligibleFund` Before Running Vector Search?**
  - *SEBI Regulatory Mandate:* In financial advisory, automated systems are legally forbidden from recommending unapproved or high-risk funds to an investor.
  - Pre-filtering guarantees that 100% of candidate chunks considered belong strictly to approved schemes matching the client's risk band.

###### 3. How was it checked?
* **Golden Dataset Benchmark (`ragBenchmarkRetrieval.test.ts`):** Tested retrieval accuracy against a Golden Dataset of real mutual fund questions. Verified that our simple hybrid scoring consistently passes quality gates: **Recall@5 $\ge 80\%$** (`hitRate >= 0.80`) and **MRR $\ge 0.75$**, which are automatically recorded to Prometheus via `rag_eval_ir_recall` and `rag_eval_ir_mrr`.
* **Manual Verification (During Local Dev):** Tested queries in Postman using both exact ISIN codes and natural language phrases (*"Find large cap funds with lowest expense ratio"*); confirmed in console logs that candidate ISINs were correctly locked to the client's risk band and top-ranked chunks contained the expected fund data.
* **Automated Unit Tests (Vitest):** Fully covered in `backend-nodejs/tests/unit/ragRetrievalService.test.ts`.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: Candidate Risk Category Pre-Filtering**
  * Seed mock `EligibleFund` database with both `CONSERVATIVE` (debt) and `AGGRESSIVE` (equity) funds.
  * Call `retrieveEvidence` with a client whose risk profile is `CONSERVATIVE`.
  * Expect all returned chunks to belong only to approved conservative ISINs.
  * Verify zero aggressive equity chunks leak into the evidence.

* **Test Case 2: Zero Eligible Funds Fallback**
  * Mock `EligibleFund.find` to return an empty list `[]` (e.g. no active funds in that category).
  * Call `retrieveEvidence`.
  * Expect `isSufficient` to be `false` and `evidenceChunks` to be an empty array `[]`.
  * Expect returned message to state: *"No eligible candidate mutual funds found matching client risk profile"*.

* **Test Case 3: Hybrid Scoring and Evidence Quality Gate Pass**
  * Mock Gemini embedding API to return a mock query vector.
  * Provide mock document chunks with strong cosine similarity ($> 0.65$).
  * Call `retrieveEvidence`.
  * Expect chunks to be sorted in descending order by `hybridScore`.
  * Expect `isSufficient` to be `true` and the message to confirm Quality Gate PASSED.

* **Test Case 4: Evidence Quality Gate Failure on Low Similarity**
  * Provide mock document chunks with weak similarity ($< 0.65$, e.g. 0.40).
  * Call `retrieveEvidence`.
  * Expect `isSufficient` to be `false`.
  * Verify this failure cleanly flags the system to trigger the Stage 4 Query Refinement Loop.

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When no eligible funds found:* `logger.warn({ query }, 'Candidate ISIN filter produced zero eligible funds')`
  * *When an unexpected error occurs:* `logger.error({ err, query }, 'RAG retrieval failed unexpectedly')`
* **Prometheus Metrics (System Health):**
  * `rag_retrieval_duration_seconds` *(Histogram)*:
    - Measures how many seconds MongoDB takes to find and score matching chunks.
    - Used to alert us if database search latency ever crosses 50 milliseconds.
  * `rag_similarity_score` *(Histogram)*:
    - Tracks the distribution of top cosine similarity scores (e.g., 0.60, 0.75, 0.90).
    - Alerts us if users are regularly getting low-similarity answers, indicating missing factsheets in our catalog.

###### 6. What if it breaks? (Edge cases)
1. **No Funds Match Client Risk Category:**
   - *What happens:* An advisor searches for a client with an unknown or unassigned risk profile.
   - *How it is handled:* `resolveCandidateIsins` returns an empty array, and the service immediately returns `isSufficient = false` with a clear explanation message without crashing or querying the vector database unnecessarily.
2. **Low Similarity Match (Weak Evidence):**
   - *What happens:* An advisor asks a question that does not match any information in the fund's factsheet.
   - *How it is handled:* The service calculates `maxSemanticScore < threshold` and sets `isSufficient = false`. It does **not** guess or hallucinate—this signals the **Stage 4 Query Refinement Loop** to automatically rephrase the search query and try again.

---

##### Stage 4: Query Refinement Loop & Defensive Degradation

*Code References:*
- **Query Refiner Service:** `backend-nodejs/src/modules/portfolioreview/services/ragQueryRefinerService.ts`
- **RAG Synthesis Service:** `backend-nodejs/src/modules/portfolioreview/services/ragSynthesisService.ts`

###### 1. What was built?
1. **Evidence Quality Gate via Peak Semantic Score (`maxSemanticScore`):**
   Checks if the single highest scoring factsheet chunk in the top-K window passes a minimum similarity score of 0.65 (`maxSemanticScore >= 0.65`). Slicing top-K chunks provides rich multi-chunk prompt context (mandate, asset allocation, TER tables), while evaluating the peak score ensures secondary background chunks do not dilute the quality gate. If the peak score is below 0.65, the evidence is considered too weak to generate an answer.
2. **Intent-Driven Canonical Query Expansion (`refineQuery`):**
   When the quality gate fails, the service detects colloquial words and automatically appends official SEBI regulatory terms:
   - *"fees / cost / expense"* $\longrightarrow$ Appends `"Total Expense Ratio TER Direct Plan Regular Plan expense disclosure"`
   - *"risk / safe / volatile"* $\longrightarrow$ Appends `"Riskometer Product Labeling SEBI risk band suitability"`
   - *"holdings / stocks / company"* $\longrightarrow$ Appends `"portfolio holdings sector allocation top 10 assets factsheet"`
   - General query $\longrightarrow$ Appends `"mutual fund factsheet Scheme Information Document SID disclosure"`
3. **Automated Single-Shot Re-Retrieval (1 Retry Limit):**
   Re-runs hybrid search in MongoDB using the refined query. If the new similarity score is higher or passes the gate, the system adopts the improved chunks.
   - *Why is the retry limit set to exactly 1?* Since our dictionary expansion is deterministic, running it a second time would produce nothing new (`wasRefined: false`). A single retry keeps total search latency capped under 80ms while avoiding useless loops.
4. **Defensive Degradation (Safe Refusal):**
   If evidence still fails the quality gate after refinement, the system **completely skips calling the LLM** and returns an honest refusal message:
   > *"Based on official mutual fund regulatory disclosures, no verified document chunks met the required quality relevance threshold (0.65)..."*

###### 2. Why this? (Choices & Trade-offs)
- **Why Was 0.65 Chosen for the Evidence Quality Gate? (How Did We Arrive at This Value?)**
  - "In normal chatbots, developers use lower cutoffs around 0.40 to 0.50. But in financial advisory, all mutual fund documents share the exact same dense jargon (NAV, AUM, SEBI, Riskometer), which makes completely wrong funds score around 0.55. That 0.50 to 0.64 range is the 'hallucination danger zone' where an AI gets confused and invents numbers. 0.65 is the proven industry standard cutoff for dense embedding models like Google text-embedding-004. When we calibrated our system against our Golden Dataset in `ragBenchmarkRetrieval.test.ts`, 0.65 was the exact sweet spot that achieved over 80% retrieval accuracy while completely blocking ungrounded data from reaching Gemini."
  - *Pivot for the Adaptive Feedback Loop:* The 0.65 threshold acts as the exact trigger for Canonical Query Expansion. If an advisor asks *"What is the cost of holding this fund?"*, the colloquial word *"cost"* yields an initial hybrid score of ~0.61 against a factsheet that only writes *"TER"*. Because 0.61 is below 0.65, the system intercepts it, appends official SEBI terminology (`"Total Expense Ratio TER Direct Plan"`), and the second-pass retrieval jumps to **0.82**, cleanly passing the gate.

- **Why Rule-Based Canonical Expansion Instead of an LLM Query-Rewriter or Step-Back Prompting?**
  - *This is NOT Step-Back Prompting:* Step-back prompting asks an LLM to generate broader, abstract concepts. What we built is classic **Canonical Query Expansion**—a fast, deterministic CPU function that maps colloquial phrases to official SEBI regulatory terms.
  - *Speed & Cost:* Calling an LLM (like Gemini or GPT) to rephrase a search query adds 500ms–1500ms of delay and burns token quotas. Our intent dictionary runs on the CPU in **$< 1\text{ ms}$ for free**.
  - *Zero Hallucination:* SEBI regulatory terms are fixed (`TER`, `Riskometer`, `SID`). Dictionary expansion guarantees 100% exact regulatory words every time, with zero chance of the rewriter hallucinating or drifting.

- **Why Defensive Degradation Instead of Letting the LLM Guess?**
  - In wealth management, an ungrounded guess about fund returns or exit fees carries legal liability. It is far better to honestly state *"evidence is insufficient"* than to let an AI hallucinate financial figures.
  - *What Happens When an RM Asks About a Client's Portfolio in the Chatbot?* Since the RAG corpus strictly indexes mutual fund disclosures and zero client data, personal queries like *"What is Rahul Sharma's portfolio summary?"* yield a very low similarity score ($< 0.30$). Defensive Degradation cleanly intercepts the query, completely bypasses the LLM, and returns a safe refusal message, ensuring the chatbot never invents imaginary client holdings.

###### 3. How was it checked?
* **Automated Vitest Test Suite (`ragQueryRefinerService.test.ts`):** Verified using dedicated unit tests asserting against real queries:
  - `"What is the annual management fee for HDFC Large Cap?"` $\longrightarrow$ verified it applies `EXPENSE_RATIO_EXPANSION`.
  - `"Is this fund safe for a conservative investor?"` $\longrightarrow$ verified it applies `RISKOMETER_EXPANSION`.
  - `"What are the top sector allocations?"` $\longrightarrow$ verified it applies `HOLDINGS_PORTFOLIO_EXPANSION`.
* **Automated Synthesis Tests (`ragSynthesisService.test.ts`):** Tested the end-to-end quality gate to confirm that when refined queries score higher, the new evidence is adopted, and when scores remain low, the LLM is completely bypassed with the defensive refusal message.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: Expense Intent Detection & Expansion**
  * Pass a query containing the word `"fees"` or `"cost"` to `refineQuery`.
  * Expect `wasRefined` to be `true`.
  * Expect `refinementStrategy` to be `EXPENSE_RATIO_EXPANSION`.
  * Expect `refinedQuery` to contain `"Total Expense Ratio TER Direct Plan"`.

* **Test Case 2: Risk Intent Detection & Expansion**
  * Pass a query containing the word `"volatile"` or `"safe"`.
  * Expect `refinementStrategy` to be `RISKOMETER_EXPANSION`.
  * Expect `refinedQuery` to contain `"Riskometer Product Labeling"`.

* **Test Case 3: Re-Retrieval Score Adoption**
  * Mock initial retrieval returning a weak score (0.50, `isSufficient: false`).
  * Trigger query refinement and mock the second retrieval pass returning a strong score (0.82, `isSufficient: true`).
  * Expect the synthesis service to discard the weak chunks and adopt the second pass chunks.

* **Test Case 4: Defensive Degradation on Persistent Failure**
  * Mock both the initial search and the refined search to fail with scores $< 0.65$.
  * Call `synthesizeAnswer`.
  * Expect the LLM generation call to be completely bypassed (zero LLM calls made).
  * Expect the response to return the defensive degradation refusal message.

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When refinement triggers:* `logger.info({ query }, 'Evidence quality gate failed. Initiating query refinement loop...')`
  * *When refinement improves results:* `logger.info({ prevScore, newScore }, 'Query refinement improved evidence relevance')`
* **Prometheus Metrics (System Health):**
  * `rag_synthesis_total{grounded="true|false"}` *(Counter)*:
    - Counts how many queries passed the quality gate (`grounded="true"`) vs. how many were safely refused (`grounded="false"`).
    - If `grounded="false"` spikes, it means advisors are asking questions that our indexed documents do not cover.

###### 6. What if it breaks? (Edge cases)
1. **The Expanded Search Makes Results Worse ("Score Drift"):**
   - *What happens:* An advisor asks a question, and the initial search scores 0.62 (just below the 0.65 cutoff). The system detects the topic and adds official words like *"Total Expense Ratio TER Direct Plan"*. But because the search query is now much longer, the extra words dilute the search, and the second search scores *lower* (e.g., 0.54 instead of 0.62).
   - *How it is handled:* The code checks `if (retryResponse.ragSimilarityScore > retrievalResponse.ragSimilarityScore)`. If the second search made the score worse, the system rejects the retry and keeps the original result. Since 0.62 is still below 0.65, the system safely refuses to answer instead of passing worse chunks to the AI.
2. **Client Has Not Completed Risk Profiling (Zero Eligible Funds):**
   - *What happens:* An advisor queries the system for a newly onboarded client who has not finished their SEBI risk assessment questionnaire yet.
   - *How it is handled:* The candidate filter finds zero eligible funds for this client (`candidateIsins = []`). Instead of searching across all funds in the database (which would violate SEBI rules), the system immediately returns `isSufficient = false` with score `0.0`. The quality gate halts execution, skips both the retry search and the AI call, and logs a warning.
3. **Advisor Asks Two Things at Once (e.g., "fees AND risk"):**
   - *What happens:* The question contains keywords for two different topics (e.g., *"What are the fees and how safe is this fund?"*). Adding official words for both topics would create a messy 50-word search query that ruins the search accuracy.
   - *How it is handled:* The code uses an ordered `if / else if` check. It picks the highest priority topic (fees takes priority over risk) rather than stacking both. This keeps the refined query clean, compact, and focused.
4. **Google API Slowdown or Quota Limit on the Retry Search:**
   - *What happens:* The second search requires another call to Google Gemini to convert the refined words into numbers (vector embedding). If Google is slow or returns a rate limit (HTTP 429).
   - *How it is handled:* The retry limit is strictly locked to **exactly 1 attempt**. The system cannot get stuck in a retry loop. The total search duration is recorded in the Prometheus timer `rag_retrieval_duration_seconds`, keeping the advisor's request within safe speed limits.

---

##### Stage 5: Bidirectional PII Sanitization Gateway

*Code References:*
- **PII Protection Gateway:** `backend-nodejs/src/common/services/piiProtectionGateway.ts`
- **PII Unit Tests:** `backend-nodejs/tests/unit/piiProtectionGateway.test.ts`
- **RAG Synthesis Integration:** `backend-nodejs/src/modules/portfolioreview/services/ragSynthesisService.ts`
- **Prometheus Metrics Registry:** `backend-nodejs/src/common/metrics/metrics.ts`

###### 1. What was built?
1. **Two-Layer Forward Pass (Hiding Sensitive Client Data Before AI Calls):**
   - *Layer 1 (Known Client Profile Matching):* Before sending an advisor's query or portfolio prompt to Google Gemini, the gateway loads the client's profile (`firstName`, `lastName`, `email`, `phone`, `pan`, `addressLine`, `pincode`). It sorts candidate fields longest-first and replaces them with surrogate tokens (e.g., `{{CLIENT_NAME_1}}`, `{{CLIENT_PAN_1}}`).
   - *Layer 2 (Universal Regex Safety Net):* In case the advisor typed unprofiled personal details in free text, universal regex patterns scan the text to catch Indian PAN cards (`[A-Z]{5}[0-9]{4}[A-Z]`), Aadhaar numbers (`\d{4}[\s\-]\d{4}[\s\-]\d{4}`), 10-digit Indian mobile numbers (`[6-9]\d{9}`), and Email addresses.
2. **In-Memory Ephemeral Token Vault:**
   - As sensitive items are redacted, they are saved in a temporary, frozen in-memory dictionary (`vault: { "{{CLIENT_PAN_1}}": "ABCDE1234F" }`).
   - This vault exists only in Node.js RAM during the request lifecycle. It is never written to disk, never stored in MongoDB, and never sent across the internet to Google Gemini.
3. **Backward Pass (Restoring Client Data After AI Responds):**
   - When Google Gemini returns the generated text containing `{{CLIENT_NAME_1}}` or `{{CLIENT_PAN_1}}`, the `rehydrate()` method instantly swaps the tokens back to real client details before the response is displayed to the advisor.
4. **Offline Entity Rehydration (`rehydrateWithEntity`):**
   - Background jobs (like asynchronous PDF report generators) do not have access to the temporary in-memory vault from a past HTTP request. `rehydrateWithEntity` safely swaps template tokens directly using the client's database entity.

###### 2. Why this? (Choices & Trade-offs)
- **Legal Compliance with Indian DPDP Act 2023 & SEBI Regulations:**
  - Under India's Digital Personal Data Protection (DPDP) Act and SEBI cybersecurity guidelines, wealth management platforms cannot send unmasked customer Personally Identifiable Information (PAN, Aadhaar, phone, identity) to third-party public cloud AI providers. Masking PII before it leaves the server keeps the platform 100% compliant.
- **Why In-Memory Token Vault instead of an External SaaS Tool (e.g., Microsoft Presidio / AWS Comprehend)?**
  - *Zero Latency Overhead:* The gateway runs in-memory using compiled regexes and direct string replacement in $< 1\text{ ms}$. Calling an external PII detection API over the network adds 150ms–400ms of lag per turn.
  - *Data Privacy Paradox:* Sending client PII to an external third-party SaaS cleaner defeats the purpose—you are transmitting sensitive PII over the internet just to clean it.
  - *Guaranteed Two-Way Reversibility:* Off-the-shelf tools like Presidio mask text destructively (e.g., turning a name into `<PERSON>` or `<REDACTED>`). They cannot reliably restore the exact name back into the AI's reply. Our token vault (`{{CLIENT_NAME_1}}`) provides guaranteed 1-to-1 two-way rehydration.
- **Why Longest-First Sorting in Layer 1?**
  - If a client's name is `"Rahul Sharma"` and their first name is `"Rahul"`, replacing `"Rahul"` first would leave `"Sharma"` exposed or break tokens (e.g., `{{CLIENT_NAME_1}}_Sharma`). Sorting candidate fields from longest string to shortest guarantees that full multi-word names and long addresses are cleanly replaced first.

###### 3. How was it checked?
* **Automated Vitest Test Suite (`piiProtectionGateway.test.ts`):**
  - Verified full round-trip redaction and rehydration for client profile details (Name, PAN, Email, Phone, Address, Pincode).
  - Verified universal regex detection for PAN, Aadhaar, Phone, and Email on free text without any client profile provided.
  - Verified offline template rehydration using database entity models.
  - Verified graceful handling of empty or whitespace strings.
* **End-to-End Synthesis Test (`ragSynthesisService.test.ts`):**
  - Verified that queries sent to Google Gemini contain surrogate tokens, and the final returned text contains restored client names and PANs.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: Client Profile Redaction and Rehydration**
  * Provide raw text containing client name, PAN, email, phone, and address along with `clientContext`.
  * Call `piiProtectionGateway.tokenize`.
  * Expect `sanitizedText` to NOT contain the real name, PAN, email, or phone.
  * Expect `sanitizedText` to contain tokens like `{{CLIENT_NAME_1}}` and `{{CLIENT_PAN_1}}`.
  * Call `rehydrate()` on the sanitized text and expect the result to exactly match the original raw text.

* **Test Case 2: Universal Regex Redaction Without Client Context**
  * Provide a free-text string containing unprofiled Aadhaar (`1234-5678-9012`), PAN (`BKZPK8291M`), and phone (`+91 9123456780`) without any `clientContext`.
  * Call `piiProtectionGateway.tokenize`.
  * Expect sensitive patterns to be replaced with `{{CLIENT_AADHAAR_1}}`, `{{CLIENT_PAN_1}}`, and `{{CLIENT_PHONE_1}}`.
  * Call `rehydrate()` and verify the original text is completely restored.

* **Test Case 3: Offline Entity Rehydration for Async Jobs**
  * Provide a template string containing `{{CLIENT_NAME_1}}` and a client object.
  * Call `rehydrateWithEntity`.
  * Expect tokens to be replaced with the client's actual full name without needing an in-memory vault.

* **Test Case 4: Empty and Whitespace Text Handling**
  * Pass an empty string `""` to `tokenize`.
  * Expect `sanitizedText` to be empty and `tokenVault` to be an empty object.

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When PII tokenization fails:* `logger.error({ err }, 'PII tokenization failed unexpectedly')`
  * *When client profile cannot be loaded:* `logger.warn({ err, clientId }, 'Failed to load client identity context for PII tokenization')`
* **Prometheus Metrics (System Health):**
  * `pii_redacted_tokens_total{entity_type="NAME|PAN|PHONE|EMAIL|ADDRESS|PINCODE|AADHAAR"}` *(Counter)*:
    - Counts every sensitive token replaced and hidden from Google Gemini, categorized by entity type.
    - Demonstrates active compliance under SEBI and DPDP regulatory audits.
  - `pii_tokenization_duration_seconds{status="success|failure"}` *(Histogram)*:
    - Tracks how many seconds it takes to sanitize text in memory.
    - Confirms that PII masking runs in less than 1 millisecond.

###### 6. What if it breaks? (Edge cases)
1. **Missing or Incomplete Client Database Profile:**
   - *What happens:* An advisor asks a question about a client, but the database profile is missing the phone number or address.
   - *How it is handled:* The service uses safe optional chaining (`client.email?.trim()`). If a profile field is empty, it skips it in Layer 1. Layer 2 (Universal Regex) acts as an automatic safety net, scanning the text to redact any PANs or phone numbers anyway.
2. **AI Model Modifies or Drops a Surrogate Token:**
   - *What happens:* Google Gemini slightly alters a token in its reply (e.g., changes `{{CLIENT_NAME_1}}` to `{CLIENT_NAME_1}`).
   - *How it is handled:* The system prompt strictly orders Gemini to keep tokens unchanged. If a token is altered, `rehydrate()` safely leaves the altered text alone instead of throwing an error or crashing. The client's real data was never exposed to Google in the first place.
3. **Multiple Different People Mentioned in One Query:**
   - *What happens:* An advisor asks to compare investments for two family members with two different PAN cards.
   - *How it is handled:* The regex scanner assigns incremental tokens (`{{CLIENT_PAN_1}}`, `{{CLIENT_PAN_2}}`). If the same PAN appears twice, `findExistingToken` reuses the same token so the AI knows both references refer to the same person.

###### 7. Critical Architectural Defense: Is `clientId` Mandatory in the RAG Prompt? How Does MongoDB Identify the Client During the Sorting Phase vs. Handling Non-Unique Names/Addresses?

> **Interviewer Pushback / Probe:**
> *"In your RAG pipeline, does the RM on the frontend send unique client details (like client id) mandatorily in the first prompt? If this is sent, how does the backend identify this unique client from MongoDB during the first sorting phase of the PII protection block which redacts sensitive content? And if the RM does not send an ID but mentions a non-unique detail like a name or address, how does your database query know which client is being referred to?"*

**Authoritative Interview Response:**

1. **`clientId` is Deliberately Optional in the API Contract (`ragDto.ts`):**
   - In `backend-nodejs/src/modules/portfolioreview/dto/ragDto.ts`, `RagQueryRequestDto` defines `clientId?: string`.
   - **Why?** The RAG Copilot serves two distinct operational modalities:
     - *General Scheme / Market Research:* An advisor asking general factsheet questions (e.g., *"What is the TER, exit load, and riskometer for Parag Parikh Flexi Cap Fund?"*) has no specific client context. Forcing a mandatory `clientId` would break general advisory and fund comparison workflows.
     - *Client-Specific Context:* When the RM initiates an inquiry within a specific client's portfolio review screen, the frontend automatically binds the unique MongoDB `clientId` string in the request payload.

2. **When `clientId` IS Sent: MongoDB Lookup & Length-Descending Sorting Phase:**
   - **Database Identification:** In `ragSynthesisService.ts`:
     ```typescript
     if (request.clientId) {
       const client = await Client.findById(request.clientId);
       if (client) {
         const profile = await ClientProfile.findOne({ client: client._id });
         clientContext = {
           firstName: client.firstName,
           lastName: client.lastName,
           email: client.email,
           phone: client.phone,
           pan: client.pan,
           addressLine: profile?.addressLine,
           pincode: profile?.pincode,
         };
       }
     }
     ```
   - **Layer 1 Entity Compilation & Sorting Phase (`piiProtectionGateway.ts`):**
     The gateway compiles candidate replacements and executes the **sorting phase**:
     ```typescript
     // Sort descending by value length to replace compound strings before substrings
     candidates.sort((a, b) => b.value.length - a.value.length);
     ```
     **Why Length-Descending Sorting is Critical:** If a client's name is `"Rahul Sharma"` and first name is `"Rahul"`, sorting ensures that multi-word compound strings (length 12) or complete addresses (e.g. `"Flat 402, Sea Breeze, Mumbai"`, length 28) are matched and replaced by `{{CLIENT_NAME_1}}` and `{{CLIENT_ADDRESS_1}}` *before* shorter substrings like `"Rahul"` (length 5) or `"Mumbai"` (length 6) can be replaced. Replacing substrings first would corrupt the prompt into broken surrogate tokens like `{{CLIENT_NAME_1}}_Sharma`.
   - **SEBI Candidate Fund Filtering (`ragRetrievalService.ts`):**
     Passing `clientId` allows the retrieval engine to query `RiskAssessment.findOne({ client: request.clientId, status: AssessmentStatus.COMPLETED })`. This dynamically restricts candidate mutual funds strictly to schemes approved for that client's risk band (e.g., `MODERATE`), guaranteeing regulatory compliance and eliminating cross-risk fund leakage.

3. **When `clientId` is NOT Sent: Why the DB Refuses to Guess & How Layer 2 Protects PII:**
   - **The Privacy Anti-Pattern (Zero Fuzzy Guessing):** The backend **never** attempts to extract free-form names or addresses from prompt text to query MongoDB (`Client.find({ firstName: extractedName })`). In an enterprise CRM with thousands of investors, querying `"Rahul"` or `"Mumbai"` will match multiple client records. Guessing or picking the top match would cause **cross-client identity collision** and catastrophic data leaks, directly violating India's Digital Personal Data Protection (DPDP) Act 2023.
   - **Layer 2 Universal Regex Safety Net:** Even when `clientId` is omitted, the prompt is never sent raw to Google Gemini. In `piiProtectionGateway.ts`, Layer 2 regex scans redact universal identifiers:
     - Indian PAN: `/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g` $\rightarrow$ `{{CLIENT_PAN_1}}`
     - Aadhaar Number: `/\b\d{4}[\s\-]\d{4}[\s\-]\d{4}\b/g` $\rightarrow$ `{{CLIENT_AADHAAR_1}}`
     - 10-Digit Mobile: `/(?:(?:\+|00)91[\-\s]?)?[6-9]\d{9}\b/g` $\rightarrow$ `{{CLIENT_PHONE_1}}`
     - Email Address: `/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g` $\rightarrow$ `{{CLIENT_EMAIL_1}}`
   - **Candidate Fund Retrieval Fallback:** Without a client risk profile, retrieval falls back to `request.scoreCategory` if provided, or defaults to searching across all active approved mutual funds (`EligibleFund.find({ isActive: true })`), treating the query purely as a regulatory factsheet lookup.

---

##### Stage 6: Resilient Model Cascading & Circuit Breaking

*Code References:*
- **Gemini Generation Service:** `backend-nodejs/src/common/services/geminiGenerationService.ts`
- **Model Cascading Unit Tests:** `backend-nodejs/tests/unit/geminiModelCascading.test.ts`
- **RAG Synthesis Integration:** `backend-nodejs/src/modules/portfolioreview/services/ragSynthesisService.ts`
- **Prometheus Metrics Registry:** `backend-nodejs/src/common/metrics/metrics.ts`

###### 1. What was built?
1. **Multi-Model Priority Cascade:**
   - Instead of relying on a single AI model, the service maintains an ordered fallback chain:
     - **Primary:** `gemini-2.0-flash` (or configured generation model)
     - **Secondary Fallback:** `gemini-3.5-flash`
     - **Tertiary Fallback:** `gemini-flash-latest`
2. **Differentiated Failure Policies (Treating 429 vs 503 Differently):**
   - *HTTP 429 (Quota / Rate Limit Exceeded):* Retrying the exact same model after a 429 is pointless and wastes user time because Google's quota bucket for that model is empty. The service **immediately skips to the next fallback model without retrying**.
   - *HTTP 503 / 5xx (Temporary Server Overload):* This is a temporary network glitch or server spike. The service **retries up to 3 times on the SAME model** using exponential backoff with randomized jitter before giving up.
3. **Honest Sentinel Fallback (`SYNTHESIS_UNAVAILABLE_SENTINEL`):**
   - If all models in the cascade are exhausted or Google's API is completely down, the service does not crash or generate hallucinated guesses.
   - It returns an honest sentinel string:
     > `[SYNTHESIS_UNAVAILABLE: The AI generation service is temporarily at capacity. The retrieved evidence chunks are available for manual review.]`
   - In `ragSynthesisService.ts`, when this sentinel is detected (`isSynthesisUnavailable`), the system sets `isGrounded = false` and delivers the authentic factsheet chunks directly to the advisor so they can read the verified numbers themselves.
4. **Deterministic Local Fallback:**
   - In offline test or local environments without a live `GEMINI_API_KEY`, the service formats a deterministic summary linking the retrieved factsheet sources directly without crashing or making network calls.

###### 2. Why this? (Choices & Trade-offs)
- **Why Cascading Instead of Immediately Saying "Service Unavailable"?**
  - *Per-Model Quotas in Google Gemini:* Google tracks rate limits (HTTP 429) per individual model endpoint. Getting a 429 on `gemini-2.0-flash` means only that specific model bucket is full; `gemini-3.5-flash` and `gemini-flash-latest` are completely free and healthy in the exact same account.
  - *Live Advisor Meetings:* Financial advisors use this tool in live meetings with clients. Failing immediately when alternative models can answer in under 200 milliseconds creates an embarrassing user experience.

- **Why Cascading Over the 3 Alternative Approaches?**
  1. *Alternative 1: Request Queuing (e.g., Redis / BullMQ):*
     - *Idea:* Put the request in a background queue and wait 10–20 seconds for the rate limit bucket to reset before retrying.
     - *Why rejected:* RAG chat is an interactive, live conversation. Making an advisor stare at a spinner for 20 seconds causes browser timeouts and ruins the client meeting. Cascading answers in $< 1\text{ second}$. (Queuing is great for overnight bulk jobs, but bad for live chat).
  2. *Alternative 2: Multi-Cloud Fallback (Google $\longrightarrow$ OpenAI $\longrightarrow$ Anthropic):*
     - *Idea:* If Google fails, route the prompt to OpenAI GPT-4o or Anthropic Claude.
     - *Why rejected:* In an Indian SEBI and DPDP regulated WealthTech CRM, each external cloud AI provider requires separate legal security reviews, Data Protection Agreements (DPAs), separate billing, and converting prompts across different SDKs. Cascading within Google gives us resilience without any extra legal, billing, or SDK maintenance tax.
  3. *Alternative 3: Multiple API Keys on the Same Model:*
     - *Idea:* Rotate between 3 different API keys for `gemini-2.0-flash`.
     - *Why rejected:* It does not protect against upstream outages (HTTP 503). If Google's specific model cluster experiences a temporary service outage, all 3 keys fail together. Cascading across different model endpoints protects against both rate limits AND model-specific outages.

- **Why Differentiated Failure Policies (Immediate 429 Cascade vs. 503 Backoff)?**
  - *Trade-off:* Blind retries vs. intelligent failure routing.
  - *Defense:* A naive retry loop treats every error the same. If Google returns 429 (quota exhausted) and you retry 3 times with exponential backoff (1s, 2s, 4s), the advisor waits 7 seconds just to be told the call failed! By detecting 429 immediately, we cascade to the fallback model in **0 milliseconds**. Meanwhile, an HTTP 503 (server glitch) retries with backoff on the same model.

- **Why an Honest Sentinel (`SYNTHESIS_UNAVAILABLE`) instead of an HTTP 500 Error?**
  - In a financial advisory meeting, an HTTP 500 white screen breaks the user experience. By returning HTTP 200 with our sentinel and attaching the verified factsheet chunks, the advisor can still see the exact TER, 3-year CAGR, and risk rating extracted directly from the verified factsheets.

###### 3. How was it checked?
* **Automated Vitest Test Suite (`geminiModelCascading.test.ts`):**
  - Verified that an HTTP 429 quota error on the primary model immediately switches to `gemini-3.5-flash` with zero retries.
  - Verified that an HTTP 503 service unavailable error retries on the same model with backoff and recovers successfully on attempt 2.
  - Verified that when all 3 models return HTTP 429, the system returns `SYNTHESIS_UNAVAILABLE_SENTINEL`.
  - Verified the `isSynthesisUnavailable()` helper correctly identifies the capacity sentinel.
  - Verified the offline deterministic fallback when no API key is configured.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: Primary Model Success (HTTP 200)**
  * Mock `fetch` to return HTTP 200 with valid Gemini text candidate parts.
  * Call `generateGroundedResponse`.
  * Expect the returned answer to match candidate text.
  * Expect `fetch` to have been called exactly once using the primary model (`gemini-2.0-flash`).

* **Test Case 2: Immediate Cascade on HTTP 429 (Quota Exhausted)**
  * Mock `fetch` first call with HTTP 429, and second call with HTTP 200.
  * Call `generateGroundedResponse`.
  * Expect `fetch` to have been called exactly twice.
  * Expect call 1 to target `gemini-2.0-flash` and call 2 to target `gemini-3.5-flash` immediately without retrying call 1.

* **Test Case 3: Transient HTTP 503 Recovery on the Same Model**
  * Mock `fetch` first call with HTTP 503, and second call with HTTP 200.
  * Call `generateGroundedResponse`.
  * Expect `fetch` to have been called twice.
  * Expect both call 1 and call 2 to target the same primary model (`gemini-2.0-flash`).

* **Test Case 4: Full Cascade Exhaustion and Sentinel Return**
  * Mock `fetch` calls 1, 2, and 3 all to return HTTP 429.
  * Call `generateGroundedResponse`.
  * Expect `fetch` to be called 3 times across all configured models.
  * Expect the final response to equal `SYNTHESIS_UNAVAILABLE_SENTINEL`.
  * Expect `GeminiGenerationService.isSynthesisUnavailable(response)` to evaluate to `true`.

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When cascading to a fallback model:* `logger.warn({ primaryModel, fallbackModel }, 'Primary model unavailable or quota exhausted. Cascading to fallback model.')`
  * *When retrying a transient error:* `logger.warn({ model, statusCode, attempt, delayMs }, 'Gemini generateContent returned transient error. Scheduling retry with backoff on same model.')`
  * *When all models are exhausted:* `logger.error({ primaryModel, fallbackCount }, 'All generation models in cascade exhausted. Returning unavailable sentinel.')`
* **Prometheus Metrics (System Health):**
  * `rag_generation_calls_total{status="success|quota_exhausted|cascade_<model>|all_quota_exhausted|fallback_no_key"}` *(Counter)*:
    - Counts every API call made to Google Gemini by outcome.
    - If `status="quota_exhausted"` or `status="cascade_gemini-3.5-flash"` starts rising, it alerts engineers that primary model quota is running low before users notice.
  * `rag_synthesis_duration_seconds{status="success|all_quota_exhausted"}` *(Histogram)*:
    - Measures how many seconds LLM generation takes from initial call to final output.
    - Helps us detect upstream latency spikes and monitor our response SLAs.

###### 6. What if it breaks? (Edge cases)
1. **Thinking Budget Incompatibility Across Model Generations:**
   - *What happens:* Newer Gemini models (e.g., 2.5 or 3.x) support a `thinkingBudget: 0` configuration to skip hidden reasoning tokens and reduce latency. Sending this configuration parameter to older models causes an HTTP 400 Bad Request error.
   - *How it is handled:* The service dynamically inspects the model name: `if (modelName.includes('3.') || modelName.includes('2.5'))` and only includes `thinkingConfig` for models that support it, preventing version incompatibility errors.
2. **Upstream Request Stalls or Hangs (Socket Timeout):**
   - *What happens:* Google's API server accepts the network connection but hangs indefinitely without returning bytes.
   - *How it is handled:* Every network request uses an `AbortController` linked to a strict timeout timer (`requestTimeoutMs = 15000`). If Google hangs for more than 15 seconds, the request is cleanly aborted, freeing Node's event loop and triggering the retry/cascade logic.
3. **Empty Text Candidates Returned by AI (Safety Filter Block):**
   - *What happens:* Google Gemini returns HTTP 200 OK, but because of safety filters or prompt guardrails, the response body contains an empty array of candidate text parts.
   - *How it is handled:* The code checks `const text = data.candidates?.[0]?.content?.parts?.[0]?.text;`. If `text` is missing or empty, it treats the call as an unviable generation and cleanly cascades to the next fallback model.

---

#### 10.2 Agentic AI Architecture & Tooling Framework

##### 10.2.1 LangGraph StateGraph Orchestration & DB Staging

*Code References:*
- **LangGraph Strategy Implementation:** `backend-nodejs/src/modules/agent/strategy/impl/langGraphAgentStrategy.ts`
- **Agent Strategy Resolver:** `backend-nodejs/src/modules/agent/strategy/agentStrategyResolver.ts`
- **Stage Recommendation Tool:** `backend-nodejs/src/modules/agent/tools/stageRecommendationDraftTool.ts`
- **LangGraph Unit Tests:** `backend-nodejs/tests/unit/langGraphAgent.test.ts`
- **Prometheus Metrics Registry:** `backend-nodejs/src/common/metrics/metrics.ts`

###### 1. What was built?
1. **LangGraph StateGraph Finite State Machine:**
   - Compiles an autonomous cyclical state graph:
     - `START` $\longrightarrow$ `agentReasoningNode`
     - `agentReasoningNode` $\longrightarrow$ (conditional routing via `shouldContinue`) $\longrightarrow$ routes to `toolExecutionNode` if a tool call was decided, or `END` if finished or step limit reached.
     - `toolExecutionNode` $\longrightarrow$ loops back to `agentReasoningNode`.
   - **`agentReasoningNode` Functionality (Cognitive Planning & Next Step Decider):**
     - Formats accumulated state messages (`HumanMessage`, `AIMessage`, `ToolMessage`) and passes them alongside the tool schema declarations (`toolRegistry.getGeminiFunctionDeclarations()`) to Google Gemini 2.0 Flash.
     - Parses the model's function calling response: if Gemini decides a tool is required, it validates arguments and sets `currentToolCall` in state (e.g., `{ name: 'getClientDetails', args: { clientId } }`).
     - Flags `isFinished: true` once the proposal has been staged or when human advisor feedback has been reconciled, without ever interacting with databases or external network services directly.
   - **`toolExecutionNode` Functionality (Deterministic Sandbox Execution & State Mutation):**
     - Consumes the pending `currentToolCall` from state and executes the domain logic via `toolRegistry.executeTool(name, args, context)`.
     - Executes actual Mongoose queries and domain service operations against MongoDB (fetching KYC, reading risk profiles, filtering eCAS holdings).
     - Increments the step counter (`stepCount = state.stepCount + 1`), records execution traces (`durationMs`, status), and logs Prometheus metrics (`agent_tool_calls_total`).
     - Serializes the JSON output into a `ToolMessage` (role: `"function"`), updates domain state variables (`scoreCategory`, `totalInvestable`, `candidateFunds`, `recommendationDraft`), clears `currentToolCall`, and routes back to `agentReasoningNode`.
2. **Deterministic 5-Step Tool Calling Sequence:**
   - `getClientDetails`: Retrieves KYC and identity verification.
   - `getRiskProfile`: Fetches the client's completed SEBI risk category (`CONSERVATIVE`, `MODERATE`, `AGGRESSIVE`).
   - `getPortfolioHoldings`: Inspects eCAS statement entries, finds funds tagged as `SELL`, and calculates total investable exit proceeds (e.g., ₹60,000).
   - `searchEligibleFunds`: Hybrid RAG search retrieving factsheet disclosures filtered strictly by the client's risk suitability.
   - `stageDraftProposal`: Validates total amounts, checks SEBI compliance, and creates an editable draft recommendation proposal.
3. **Strict Database Staging Boundary (Human-in-the-Loop):**
   - The AI Agent has **ZERO authority to finalize recommendations or write to the database**.
   - The agent can only assemble an editable in-memory **draft proposal** (`RecommendationDraftDto`) in RAM, which pre-populates `ProposalDrawer` in the frontend.
   - A licensed human Relationship Manager / Advisor must manually review, adjust fund amounts if needed, and click "Create Recommendation Proposal" to persist the draft to MongoDB with status `SAVED`. Official client PDFs are compiled only after a second explicit approval step.
4. **Pluggable Architecture (Agent Strategy Resolver):**
   - Uses the Strategy Pattern to dynamically switch between `AgentMode.FRAMEWORK` (LangGraph StateGraph) and `AgentMode.VANILLA` (custom ReAct loop) via `agentStrategyResolver.resolve()`.

###### 2. Why this? (Choices & Trade-offs)
- **Why LangGraph StateGraph Instead of a Simple Linear Script or Chain (Linear vs. Cyclic Workflows)?**
  - *Linear Pipelines vs. Cyclic Agent Workflows:* Standard LangChain was originally designed for linear pipelines: `Prompt -> LLM -> Output`. However, an agentic AI workflow is inherently not linear—it is **cyclic**:
    $$\text{Think} \longrightarrow \text{Tool A Call} \longrightarrow \text{Inspect Result} \longrightarrow \text{Tool B Call} \longrightarrow \text{Inspect Result} \longrightarrow \text{Tool C Call} \longrightarrow \text{Inspect Result} \longrightarrow \text{Final Result}$$
  - *State Management & Loops:* LangGraph introduces robust state management and execution cycles where we can build loops and conditional branching (`shouldContinue` routing). The agent can reason, call a tool, inspect the observation, and decide whether to call another tool or finish.
  - *LangChain's Role (Message Abstractions):* LangChain was used specifically for its standardized, out-of-the-box message types (`HumanMessage`, `AIMessage`, `ToolMessage`), which LangGraph nodes use to maintain chat history and interact cleanly with the LLM across state machine transitions.
  - *Cyclic Feedback on RM Rejection:* A linear chain cannot loop back. When a human advisor reviews a draft and submits feedback (e.g., *"Reduce equity by 10% and add conservative debt"*), the LangGraph StateGraph takes the RM's feedback as a new input message and cycles through the reasoning loop again to adjust the staged draft.
  - *Typed State Schemas:* `AgentGraphState` explicitly validates every field (`messages`, `traces`, `recommendationDraft`, `stepCount`, `totalInvestable`) at every step using typed reducers, preventing corrupted memory state.
- **Why the Strict 5-Tool Execution Boundary (Zero Direct Service/DB Access)?**
  - *Strict Isolation:* The LLM **does not interact with any other backend services, external APIs, or database models directly**. It can only interact through the **5 specific tools** provided to it initially (`getClientDetails`, `getRiskProfile`, `getPortfolioHoldings`, `searchEligibleFunds`, `stageDraftProposal`).
  - *Deterministic Security & Guardrails:* Limiting the LLM strictly to this 5-tool perimeter prevents arbitrary database writes, prevents unauthorized API calls, and ensures every action passes through application-level validation, schemas, and SEBI compliance checks before touching persisted state.
- **Why a Strict Staging Boundary Instead of Letting the AI Finalize Recommendations Directly?**
  - *SEBI RIA Compliance & Fiduciary Liability:* Under SEBI (Investment Advisers) Regulations, automated AI advice cannot be finalized or issued to investors without explicit validation and sign-off by a licensed human advisor. Enforcing a strict staging boundary guarantees that AI acts solely as an analytical assistant ("Copilot"), keeping fiduciary accountability and legal responsibility squarely with the human advisor.
- **Why Does the AI Agent Only Handle Recommendation Flows and Not Answer Ad-Hoc Portfolio Summary Questions?**
  - *Task-Oriented Workflow vs. Inefficient Chat:* Asking an LLM *"What is the portfolio summary of this client?"* forces an expensive model inference call (~1–2 seconds, token costs) and introduces hallucination risks on exact rupees, units, and returns.
  - *Direct CRM UI Is Better:* Relationship Managers view client portfolios directly on the dedicated CRM Portfolio Review Dashboard, rendered from MongoDB via indexed REST endpoints (`GET /portfolio-reviews/:id`) in $< 15\text{ms}$ with 100% mathematical precision.
  - *Focused Agent Responsibility:* The AI Agent is reserved for high-value autonomous tasks: analyzing underperforming `SELL` holdings, calculating investable exit capital, searching compliant replacements via RAG, and staging draft allocation proposals.
- **Why a Hard Step Cap (`MAX_STEPS = 8`)?**
  - *Cost & Loop Protection:* If the LLM enters an infinite reasoning loop or repeatedly calls the same tool, `shouldContinue()` forces a clean transition to `END` once `stepCount >= 8`, returning `AgentStatus.MAX_STEPS_EXCEEDED` rather than burning token quotas and freezing backend resources.
- **Why Check SEBI Risk Assessment Status in `shouldContinue()` Rather than Fallback to `MODERATE`?**
  - *SEBI RIA Regulatory Compliance:* Under SEBI (Investment Advisers) Regulations, recommending investments without an active Risk Profile is strictly prohibited. Defaulting an unassessed client to "MODERATE" risks allocating aggressive or unsuitable equity funds to conservative investors. Halting the state machine at `shouldContinue()` when `state.assessed === false` enforces an immediate compliance stop before any fund research or staging occurs.
  - *Double-Layer Protection:* Even if a draft is somehow staged, the core service layer (`portfolioReviewService.createRecommendation`) enforces a second zero-tolerance gate that throws `AppError('Client must complete a risk assessment first', 400)`, guaranteeing no unassessed proposal can ever be approved.

###### 3. How was it checked?
* **Automated Vitest Test Suite (`langGraphAgent.test.ts`):**
  - Verified full 5-step deterministic StateGraph workflow (`getClientDetails` $\rightarrow$ `getRiskProfile` $\rightarrow$ `getPortfolioHoldings` $\rightarrow$ `searchEligibleFunds` $\rightarrow$ `stageDraftProposal`) resulting in `AgentStatus.SUCCESS` with valid allocations.
  - Verified live Gemini function calling integration with mocked Gemini tool call payloads.
  - Verified `agentStrategyResolver` resolves `FRAMEWORK` vs `VANILLA` modes cleanly with graceful default fallbacks.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: 5-Step Deterministic StateGraph Workflow**
  * Provide a request with `flowType: 'REPLACE_FUNDS'` and `agentMode: FRAMEWORK`.
  * Call `langGraphAgentStrategy.execute(request)`.
  * Expect `response.status` to be `AgentStatus.SUCCESS`.
  * Expect `response.totalSteps` to equal 5.
  * Expect traces to contain all 5 tools (`getClientDetails`, `getRiskProfile`, `getPortfolioHoldings`, `searchEligibleFunds`, `stageDraftProposal`).
  * Expect `response.recommendationDraft` to be defined with `compliancePassed: true`.

* **Test Case 2: Live Tool Calling Function Call Parsing**
  * Mock `fetch` to return a Gemini candidate containing a functionCall for `getClientDetails` on call 1, and `stageDraftProposal` on call 2.
  * Call `langGraphAgentStrategy.execute(request)`.
  * Expect the graph to parse tool arguments, invoke the tools, and converge on `AgentStatus.SUCCESS`.

* **Test Case 3: Strategy Mode Resolution**
  * Call `agentStrategyResolver.resolve(AgentMode.FRAMEWORK)`.
  * Expect resolved strategy mode to be `AgentMode.FRAMEWORK`.
  * Call `agentStrategyResolver.resolve(undefined)`.
  * Expect default fallback to `AgentMode.FRAMEWORK`.

* **Test Case 4: Max Steps Exceeded Protection**
  * Simulate a scenario where tool calls do not stage a proposal and step count exceeds 8.
  * Call `langGraphAgentStrategy.execute`.
  * Expect `shouldContinue()` to route to `END`.
  * Expect `status` to be `AgentStatus.MAX_STEPS_EXCEEDED` without crashing.

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When graph compiles and starts:* `logger.info({ clientId, flowType, mode }, 'Compiling and initiating LangGraph StateGraph agent execution...')`
  * *When graph completes:* `logger.info({ clientId, status, totalSteps, totalDurationMs }, 'LangGraph StateGraph agent workflow execution completed')`
  * *When an unrecoverable failure occurs:* `logger.error({ err, clientId }, 'Error during LangGraph state graph execution')`
* **Prometheus Metrics (System Health):**
  * `agent_tool_calls_total{agent_name="LangGraphPortfolioCoordinator",tool_name="<name>",status="invoked"}` *(Counter)*:
    - Counts how many times each tool is invoked across agent executions.
    - Helps us see which tools are most heavily utilized or failing.
  * `agent_execution_iterations{agent_name="LangGraphPortfolioCoordinator"}` *(Histogram)*:
    - Measures how many reasoning loops the agent takes before finishing (typically 5 steps).
    - Alerts us if agents consistently take 7–8 steps, warning of inefficient prompting.

###### 6. What if it breaks? (Edge cases)
1. **Portfolio Review Has Zero "SELL" Entries (Nothing to Liquidate):**
   - *What happens:* An advisor runs `REPLACE_FUNDS` on a healthy portfolio where all funds are marked as `HOLD` (no funds to sell).
   - *How it is handled:* In `getPortfolioHoldings`, `totalSellProceeds` resolves to ₹0. The staging tool detects `allocatedTotal <= 0 && totalInvestable > 0` and attaches a clear warning message informing the advisor that no funds require replacement, preventing the generation of dummy ₹0 orders.
2. **Repetitive Reasoning Loop (Model Calls Same Tool Over and Over):**
   - *What happens:* The LLM gets confused and calls `getRiskProfile` repeatedly without moving forward.
   - *How it is handled:* `shouldContinue` evaluates `state.stepCount >= MAX_STEPS (8)`. When 8 iterations are reached, it forcibly terminates the cycle and returns `AgentStatus.MAX_STEPS_EXCEEDED`, preserving all partial traces for developer debugging while capping compute costs.
3. **RAG Tool Finds Zero Matching Schemes for Niche Risk Profile:**
   - *What happens:* `searchEligibleFunds` finds no factsheets matching an unusually restrictive query.
   - *How it is handled:* The state falls back to a core diversified scheme (`Parag Parikh Flexi Cap Fund`) with a clear disclosure rationale, guaranteeing that the staged draft contains valid, compliant allocations for the advisor to review rather than an empty screen.

---

##### 10.2.2 The 5 Core Advisory Tools & Schema Validation

*Code References:*
- **Tool Registry:** `backend-nodejs/src/modules/agent/tools/toolRegistry.ts`
- **Tool Interfaces & Schema Types:** `backend-nodejs/src/modules/agent/tools/types.ts`
- **Client KYC Tool:** `backend-nodejs/src/modules/agent/tools/clientTool.ts`
- **Risk Profile Assessment Tool:** `backend-nodejs/src/modules/agent/tools/riskAssessmentTool.ts`
- **Portfolio Holdings Tool:** `backend-nodejs/src/modules/agent/tools/portfolioReviewTool.ts`
- **Fund Research RAG Tool:** `backend-nodejs/src/modules/agent/tools/fundResearchRagTool.ts`
- **Stage Draft Proposal Tool:** `backend-nodejs/src/modules/agent/tools/stageRecommendationDraftTool.ts`
- **Tool Registry Unit Tests:** `backend-nodejs/tests/unit/agentTools.test.ts`

> [!NOTE]
> For the complete visual representation of how these tools interface between the LangGraph StateGraph, MongoDB, and the Human-in-the-Loop review gate, see the **[LangGraph State Machine & Tool Registry Architecture Diagram](#31-langgraph-state-machine--tool-registry-architecture)** in Section 3.1.

###### 1. What was built?
1. **The Central Tool Registry (`toolRegistry.ts`):**
   - Implements a centralized registry pattern managing all 5 domain tools.
   - Converts internal TypeScript tool schemas into Google Gemini function declarations via `getGeminiFunctionDeclarations()`. Gemini receives these JSON schemas on every turn to plan tool calls.
2. **The 5 Core Domain Tools & Their Additional Checks:**
   - **`getClientDetails` (`clientTool.ts`):**
     - *Checks & Processing:* Confirms client exists in MongoDB and has an `ACTIVE` account status. Validates KYC status (`VERIFIED` vs `PENDING`) to ensure advice is only generated for compliant investors.
     - *PII Masking & Data Minimization:* Sensitive client information (PAN, phone, email) is masked before being sent to the LLM to follow DPDP data minimization rules, ensuring the AI only receives what it needs to plan advice.
     - *Masked Tool Output DTO (`ClientDetailsDto`):*
       ```json
       {
         "found": true,
         "clientId": "client_123",
         "fullName": "Rahul Sharma",
         "kycStatus": "VERIFIED",
         "status": "ACTIVE",
         "pan": "XXXXXX1234F",
         "phone": "XXXXXX7890",
         "email": "r***a@example.com",
         "city": "Mumbai"
       }
       ```
   - **`getRiskProfile` (`riskAssessmentTool.ts`):**
     - *Checks & Processing:* Enforces SEBI risk suitability by querying `RiskAssessment` filtered strictly for `status: COMPLETED` sorted by newest.
     - *SEBI Compliance Halt:* If no completed assessment exists, the tool returns `{ assessed: false }` without crashing Node.js; `shouldContinue()` intercepts this and immediately triggers a compliance halt (`BLOCKED_MISSING_RISK_PROFILE`) rather than allowing the AI to guess a category. Furthermore, the downstream `portfolioReviewService.createRecommendation()` enforces an unbypassable gate that throws `AppError(400)` before any recommendation can be approved.
   - **`getPortfolioHoldings` (`portfolioReviewTool.ts`):**
     - *Checks & Processing:* Parses eCAS investment line items; segregates holdings tagged with `action: "SELL"` from `HOLD`; sums `currentValue` across all sold funds to compute `totalSellProceeds` (reinvestment budget). If no review exists, gracefully falls back to `NEW_PORTFOLIO` mode with a base budget.
   - **`searchEligibleFunds` (`fundResearchRagTool.ts`):**
     - *Checks & Processing:* Pre-filters catalog funds by active status and the client's SEBI risk category (`scoreCategory`); invokes Stage 3 Hybrid RAG retrieval (`$vectorSearch` + `$text`) over fund factsheets; extracts ISIN, fund name, risk rating, and expense ratio disclosures for grounded replacement options.
   - **`stageDraftProposal` (`stageRecommendationDraftTool.ts`):**
     - *Checks & Processing:* Validates that `allocations` array is non-empty; deterministically sums `allocatedTotal` and verifies against `totalInvestable`; validates replacement target linkage (`replacesEntryId`); enforces SEBI compliance checks (flags warnings if amounts mismatch); packages the proposal in RAM as an in-memory draft (`RecommendationDraftDto`) to pre-populate `ProposalDrawer` so the human RM can review, adjust, and persist to MongoDB with status `SAVED`.
3. **Sandboxed Error Isolation:**
   - `toolRegistry.executeTool()` wraps all tool executions in a `try/catch` block. If a tool fails (e.g., database timeout or invalid argument), it returns `{ error: "Tool 'xyz' failed..." }`. It **never throws an unhandled exception**, preventing the Node.js server or the LangGraph loop from crashing.

###### 2. Why this? (Choices & Trade-offs)
- **Why Data Minimization (Masked PII) in Tool Returns Instead of a Regex Gateway?**
  - *Clean Schema Control:* In Agentic AI, tools return structured JSON schemas that our Node.js runtime completely controls. Masking PAN, email, and phone at the tool boundary guarantees zero sensitive PII ever enters the LLM's context window, obeying DPDP regulations without the CPU latency of regex scanning.
- **Why Strict JSON Schema Declarations Instead of Freeform Text Prompts?**
  - *Reliability & Guardrails:* Declaring formal parameter types (`OBJECT`, `properties`, `required`) forces Gemini to output structured JSON arguments. This eliminates syntax parsing errors and prevents prompt injection attacks from manipulating tool arguments.
- **Why Return an `{ error }` Payload Instead of Throwing Exceptions?**
  - *Self-Healing Agent Loops:* In a state machine, an unhandled exception halts execution and drops state. By returning `{ error: "..." }`, LangGraph wraps the failure into a `ToolMessage`. The LLM reads the error in its history on the next turn, reflects on what went wrong, and attempts an alternative strategy or parameter (self-healing ReAct loop).
- **Why Deterministic Math Checks in Code Rather than Trusting the AI?**
  - *Zero Math Hallucination:* LLMs are language models, not calculators. Trusting an LLM to sum allocation percentages can lead to under- or over-allocating capital. `stageDraftProposalTool` deterministically computes `allocatedTotal` in TypeScript and enforces `allocatedTotal === totalInvestable` before staging.

###### 3. How was it checked?
* **Automated Vitest Test Suite (`agentTools.test.ts`):**
  - Verified that all 5 domain tools (`getClientDetails`, `getRiskProfile`, `getPortfolioHoldings`, `searchEligibleFunds`, `stageDraftProposal`) are registered in `toolRegistry`.
  - Verified that `getGeminiFunctionDeclarations()` generates valid OpenAPI/Gemini parameter schemas.
  - Verified that calling an unknown tool returns a clean `{ error: "Tool '...' is not recognized" }` message without throwing an exception.
  - Verified that `stageRecommendationDraftTool` successfully validates allocations and creates a staged draft with `compliancePassed: true`.
  - Verified that `stageRecommendationDraftTool` rejects empty allocation lists with a descriptive error.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: Tool Registry Registration and Gemini Function Declarations**
  * Call `toolRegistry.getAllTools()`.
  * Expect tool count to equal 5.
  * Call `toolRegistry.getGeminiFunctionDeclarations()`.
  * Expect each declaration to have a valid `name`, `description`, and `parameters.type = 'OBJECT'`.

* **Test Case 2: Unknown Tool Invocation Error Containment**
  * Call `toolRegistry.executeTool('nonExistentTool', {}, dummyContext)`.
  * Expect the returned object to contain an `error` property stating the tool is not recognized.
  * Expect zero unhandled exceptions thrown.

* **Test Case 3: Stage Draft Proposal Allocation Validation**
  * Provide valid proposed allocations and `totalInvestable: 50000`.
  * Call `stageRecommendationDraftTool.execute`.
  * Expect `result.staged` to be `true`.
  * Expect `result.compliancePassed` to be `true`.
  * Expect `result.allocatedTotal` to equal `50000`.
  * Expect `result.draft` to contain the staged allocation array.

* **Test Case 4: Rejection of Empty Allocations**
  * Call `stageRecommendationDraftTool.execute` with `allocations: []`.
  * Expect `result.staged` to be `false`.
  * Expect `result.error` to contain `"At least one fund allocation must be provided"`.

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When tool is dispatched:* `logger.info({ toolName, args }, 'Executing agent tool...')`
  * *When tool fails:* `logger.error({ err, toolName, args }, 'Tool execution threw an unhandled exception')`
  * *When unknown tool is requested:* `logger.warn({ toolName }, 'Agent requested unknown tool')`
* **Prometheus Metrics (System Health):**
  * `agent_tool_calls_total{agent_name="LangGraphPortfolioCoordinator",tool_name="<name>",status="invoked|error"}` *(Counter)*:
    - Measures how many times each tool is invoked across agent executions.
    - Tracks failure rates per tool (e.g. if `getPortfolioHoldings` errors spike due to malformed eCAS statements).

###### 6. What if it breaks? (Edge cases)
1. **Database Timeout During Tool Execution:**
   - *What happens:* MongoDB stalls or times out while `getPortfolioHoldings` is querying eCAS records.
   - *How it is handled:* The catch block in `toolRegistry.executeTool()` catches the error and returns `{ error: "Tool 'getPortfolioHoldings' failed during execution: MongoTimeoutError" }`. LangGraph passes this back as a `ToolMessage`, allowing the agent to either retry or safely terminate with an explanatory trace without crashing Node.js.
2. **AI Passes Hallucinated or Non-Existent Tool Name:**
   - *What happens:* Gemini emits a function call for `"finalizeClientRecommendation"` which does not exist in our registry.
   - *How it is handled:* `toolRegistry.getTool(name)` returns `undefined`. The dispatcher logs a warning and returns `{ error: "Tool 'finalizeClientRecommendation' is not recognized in the Tool Registry." }`. The agent learns on the next turn that the tool does not exist and picks a valid one from the declared list.
3. **Math Mismatch (Proposed Amounts Exceed Total Investable Proceeds):**
   - *What happens:* Gemini proposes allocations that sum to ₹80,000 when only ₹60,000 was generated from selling funds.
   - *How it is handled:* `stageRecommendationDraftTool` calculates `allocatedTotal`, detects the difference, and sets `compliancePassed: false` with a compliance warning message. The proposal cannot be approved until numbers match.

---

#### 10.3 Core Backend

##### 10.3.0 Layered Architecture & Request Processing Pipeline

*Code References:*
- **App Bootstrap & Global Middlewares:** `backend-nodejs/src/app.ts`
- **Route Definitions & Middleware Chains:** `backend-nodejs/src/modules/customer/routes/clientRoutes.ts`
- **Auth & RBAC Middleware:** `backend-nodejs/src/common/middleware/authMiddleware.ts`
- **Idempotency Guard Middleware:** `backend-nodejs/src/common/middleware/idempotencyMiddleware.ts`
- **Wire Format Snake Case Transformer:** `backend-nodejs/src/common/middleware/snakeCaseResponse.ts`
- **Async Route Wrapper:** `backend-nodejs/src/common/middleware/asyncHandler.ts`
- **Centralized Error Handler:** `backend-nodejs/src/common/utils/errorHandler.ts`
- **Controller Implementation:** `backend-nodejs/src/modules/customer/controllers/clientController.ts`
- **Domain Service Implementation:** `backend-nodejs/src/modules/customer/services/clientService.ts`
- **Repository Models:** `backend-nodejs/src/modules/customer/models/Client.ts`, `backend-nodejs/src/modules/customer/models/ClientProfile.ts`

###### 1. What was built?
1. **Controller-Service-Repository Triad:**
   - **Controller (`clientController.ts`):** Validates HTTP payload syntax, maps authenticated session context (`req.user`), delegates to domain services, and returns HTTP status codes.
   - **Service (`clientService.ts`):** Enforces core domain integrity rules (PAN/email/phone uniqueness checks, auto-assignment fallbacks, multi-entity transactions) independent of Express HTTP contexts.
   - **Repository Layer (Mongoose Models):** Provides schema validation, typed documents, indexing, and atomic MongoDB operations (`Client.create`, `ClientProfile.create`, `findOneAndUpdate`).
2. **Deterministic Middleware Pipeline:**
   - Global pipeline mounts structured Pino logging, Prometheus latency counters, CORS, body parsers, and wire transformers.
   - Route-level pipeline sequences `authenticate` $\rightarrow$ `requirePermission(...)` $\rightarrow$ `idempotencyMiddleware()` $\rightarrow$ Controller.
3. **Fail-Safe Centralized Error Pipeline:**
   - Async controllers wrapped via `asyncHandler(fn)` (`Promise.resolve(fn()).catch(next)`).
   - Global `errorHandler` catches operational `AppError` instances, Mongoose schema errors, Mongo duplicate keys (`11000`), and JWT errors, converting them into uniform JSON error envelopes (`{ status: 'fail', message }`).

###### 2. Why this? (Choices & Trade-offs)
- **Why Layered Architecture over "Fat Controllers"?**
  - *Testability & Reusability:* Domain services can be called interchangeably from HTTP routes, LangGraph AI agent tools (`clientTool.ts`), background async workers, and CLI seeders without forging mock HTTP `req`/`res` objects.
  - *Separation of Concerns:* Database query logic and validation rules never bleed into HTTP request-parsing layers.
- **Why Active Record / Mongoose Models as Repositories?**
  - Mongoose already provides schema definitions, casting, validation hooks, and atomic operator abstractions. Adding another layer of repository class boilerplate around basic CRUD operations adds unnecessary indirection.

###### 3. How was it checked?
- Verified with end-to-end integration and unit tests (`clientService.test.ts`, `authMiddleware.test.ts`, `authController.test.ts`):
  - Request passing valid Bearer JWT and `client:create` permission successfully creates `Client` and `ClientProfile`.
  - Request with missing/invalid JWT gets rejected at `authenticate` with HTTP 401.
  - Request with valid JWT but insufficient permission gets rejected at `requirePermission` with HTTP 403.
  - Duplicate request with matching `Idempotency-Key` replays cached response in ~1ms without re-invoking service logic.
  - Business errors (e.g. duplicate PAN) thrown as `AppError(..., 409)` bubble cleanly through `asyncHandler` to `errorHandler` returning HTTP 409.

---

##### 10.3.1 Authentication & JWT Lifecycle

*Code References:*
- **Auth Controller:** `backend-nodejs/src/modules/auth/controllers/authController.ts`
- **Auth Middleware:** `backend-nodejs/src/common/middleware/authMiddleware.ts`
- **JWT Utilities:** `backend-nodejs/src/common/utils/jwt.ts`
- **User Schema & Password Hashing:** `backend-nodejs/src/modules/usermanager/models/User.ts`
- **Auth Controller Unit Tests:** `backend-nodejs/tests/unit/authController.test.ts`
- **Auth Middleware Unit Tests:** `backend-nodejs/tests/unit/authMiddleware.test.ts`

###### 1. What was built?
1. **Dual-Token Architecture:**
   - **Access Token:** Short-lived JWT (15 minutes). Returned in the JSON response body upon login and stored in memory by the frontend. Attached to every subsequent API call via the `Authorization: Bearer <token>` header.
   - **Refresh Token:** Long-lived JWT (7 days). Stored strictly inside an `HttpOnly`, `SameSite: strict` cookie. Inaccessible to JavaScript running in the browser.
2. **First-Time Login Security (`mustChangePassword`):**
   - When an Administrator creates a new advisor account, the backend sets `mustChangePassword: true`.
   - On the first successful login, the response flags `mustChangePassword: true`. The frontend immediately directs the user to change their temporary password before granting access to client data.
3. **Silent Token Refresh (`POST /auth/refresh`):**
   - When the 15-minute access token expires, client API interceptors (Axios / RTK Query) catch the 401 and automatically call `POST /auth/refresh`.
   - The browser automatically includes the secure `refreshToken` cookie.
   - The backend verifies the cryptographic signature, checks that the user still exists and is active in MongoDB, and issues a fresh 15-minute access token without interrupting the advisor's work.
4. **Clean Session Termination (`POST /auth/logout`):**
   - Calls `res.clearCookie('refreshToken', { httpOnly: true, sameSite: 'strict' })`, permanently invalidating the session in the client's browser.

###### 2. Why this? (Choices & Trade-offs)
- **Why an `HttpOnly` Cookie for Refresh Tokens Instead of `localStorage`?**
  - *XSS Defense:* Any token stored in `localStorage` or `sessionStorage` can be read by malicious JavaScript if an attacker exploits a Cross-Site Scripting (XSS) vulnerability or a compromised third-party npm package. Setting `httpOnly: true` makes the cookie physically unreadable to client-side scripts, completely preventing token theft via XSS.
- **Why `SameSite: strict`?**
  - *CSRF Defense:* Protects against Cross-Site Request Forgery. The browser will never attach the refresh cookie to requests initiated from third-party websites or external links.
- **Why Short-Lived Access Tokens (15 min) + Database Check on Refresh?**
  - *Stateless Speed vs Immediate Revocation:* A pure stateless JWT cannot be revoked before it expires unless you run a distributed token blacklist (like Redis). By keeping access tokens short (15 minutes) and verifying the user in MongoDB during `/auth/refresh`, any revoked advisor or deleted account loses access within 15 minutes at most, without requiring an in-memory blacklist.

###### 3. How was it checked?
* **Automated Vitest Test Suite (`authController.test.ts` & `authMiddleware.test.ts`):**
  - Verified missing login fields return HTTP 400.
  - Verified incorrect password hashes return HTTP 401.
  - Verified successful login sets `httpOnly` cookie with `sameSite: 'strict'` and returns user permissions.
  - Verified `/auth/refresh` rejects requests when the cookie is missing or tampered.
  - Verified `/auth/refresh` rejects deleted or suspended users with HTTP 401 even if their JWT signature is valid.
  - Verified `authenticate` middleware populates `req.user` with role and permission codenames.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: Successful Login & Cookie Security Attributes**
  * Provide valid email and password for an existing user.
  * Call `login` handler.
  * Expect `res.status` to be 200.
  * Expect `res.cookie` to be called with name `'refreshToken'`.
  * Expect cookie options to include `{ httpOnly: true, sameSite: 'strict', maxAge: 7 * 24 * 60 * 60 * 1000 }`.
  * Expect response JSON to contain `accessToken` and user permissions.

* **Test Case 2: Rejected Login on Password Mismatch**
  * Provide valid email but incorrect password.
  * Call `login` handler.
  * Expect `next()` to be called with `AppError(401, 'Invalid email or password')`.

* **Test Case 3: Token Refresh Without Cookie**
  * Call `refresh` handler with empty `req.cookies`.
  * Expect `next()` to be called with `AppError(401, 'Refresh token is required')`.

* **Test Case 4: Token Refresh for Deleted/Deactivated User**
  * Provide a cryptographically valid refresh token, but mock `User.findOne` to return `null`.
  * Call `refresh` handler.
  * Expect `next()` to be called with `AppError(401, 'User belonging to this token no longer exists')`.

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When login succeeds:* `logger.info({ userId, email, ip }, 'User authenticated successfully')`
  * *When login fails:* `logger.warn({ email, ip, reason }, 'Failed authentication attempt')`
  * *When token is refreshed:* `logger.info({ userId, email }, 'Access token refreshed successfully')`
* **Prometheus Metrics (System Health):**
  * `http_requests_total{method="POST",route="/api/v1/auth/login",status="200|401"}` *(Counter)*:
    - Tracks successful vs failed login attempts.
    - Used to trigger alerts if failed logins spike, indicating a credential stuffing or brute-force attack.

###### 6. What if it breaks? (Edge cases)
1. **User Permissions Changed While Logged In:**
   - *What happens:* An admin promotes an advisor or revokes client access while the advisor is actively working in a session.
   - *How it is handled:* The existing access token has old permissions for up to 15 minutes. On the next silent refresh, `/auth/refresh` queries MongoDB (`User.findOne().populate('role')`), and embeds the freshly updated permission list into the new access token.
2. **Attacker Forges or Modifies the Refresh Token Cookie:**
   - *What happens:* A malicious user alters the payload of the refresh cookie in the browser.
   - *How it is handled:* `jwt.verify(token, refreshSecret)` detects a signature mismatch and immediately throws a `JsonWebTokenError`. The refresh handler catches this and returns HTTP 401 without querying the database.
3. **Expired Refresh Token (User Inactive for > 7 Days):**
   - *What happens:* An advisor returns from vacation after 8 days and opens the dashboard.
   - *How it is handled:* `jwt.verify()` detects token expiration (`TokenExpiredError`). The backend returns HTTP 401. The frontend interceptor detects the failed refresh and cleanly redirects the advisor to the login screen.

---

##### 10.3.2 Fine-Grained RBAC Middleware

*Code References:*
- **Auth & RBAC Middleware:** `backend-nodejs/src/common/middleware/authMiddleware.ts`
- **User Model:** `backend-nodejs/src/modules/usermanager/models/User.ts`
- **Role Model:** `backend-nodejs/src/modules/usermanager/models/Role.ts`
- **Permission Model:** `backend-nodejs/src/modules/usermanager/models/Permission.ts`
- **Auth Middleware Unit Tests:** `backend-nodejs/tests/unit/authMiddleware.test.ts`

###### 1. What was built?
1. **Permission-Based Access Control (Codename-Driven, NOT Role-Name Hardcoded):**
   - API endpoints are protected using granular action codenames via `requirePermission('client:create')` or `requirePermission('review:approve')`.
   - Routes **never hardcode role strings** like `if (role === 'ADVISOR')`. Roles in our database (`ADMIN`, `ADVISOR`, `RELATIONSHIP_MANAGER`) are organizational containers holding lists of specific permissions.
2. **In-Memory Flattening & Request Context Injection:**
   - In the `authenticate` middleware, the user's role and associated permissions are loaded from MongoDB using a populated query:
     `User.findOne({ email }).populate({ path: 'role', populate: { path: 'permissions' } })`.
   - The middleware flattens the nested permission objects into a plain array of string codenames:
     `permissions = role?.permissions?.map(p => p.codename) || []`.
   - It attaches both the user document and the flattened permission array directly to `req.user`.
3. **High-Performance Guard Middleware (`requirePermission`):**
   - When a protected route is called, `requirePermission(...permissions)` checks if the user has any of the required permissions in memory using $O(1)$ array lookup:
     `hasPermission = requiredPermissions.some(perm => req.user.permissions.includes(perm))`.
   - If present, it calls `next()`. If missing, it immediately throws `AppError(403, 'Forbidden: Missing required permission')`.

###### 2. Why this? (Choices & Trade-offs)
- **Why Check Permissions (e.g., `client:create`) Instead of Role Names (e.g., `ADVISOR`)?**
  - *Prevents Code Refactoring on Organizational Changes:* If you check `if (role === 'ADVISOR')` across 60 route handlers, adding a new role like `SENIOR_ADVISOR` or `TRAINEE_ADVISOR` forces you to find and edit every single route file. With permission codenames, admins can create new custom roles in the UI and toggle permissions without changing a single line of backend code.
- **Why Flatten and Attach Permissions to `req.user` in Middleware?**
  - *Eliminates Redundant Database Hits:* A single HTTP request often touches multiple guards and controllers. By querying and caching permissions on `req.user` during initial authentication, all subsequent authorization checks run in Node.js RAM with zero additional database calls.

###### 3. How was it checked?
* **Automated Vitest Test Suite (`authMiddleware.test.ts`):**
  - Verified that requests without `Authorization: Bearer` headers fail with HTTP 401.
  - Verified that a user missing the required permission codename is blocked with HTTP 403 Forbidden.
  - Verified that a user with the required permission codename passes the guard and calls `next()`.
  - Verified that `requirePermission` supports multiple OR-evaluated permissions (`requiredPermissions.some(...)`).
  - Verified that `authenticate` middleware correctly attaches populated roles and permissions to `req.user`.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: Deny Access When User Lacks Permission (HTTP 403)**
  * Create mock request with `req.user.permissions = ['client:read']`.
  * Call `requirePermission('client:create')`.
  * Expect an `AppError` to be thrown with status 403 and message containing `'Forbidden: Missing required permission'`.

* **Test Case 2: Grant Access When User Possesses Permission (HTTP 200 / next)**
  * Create mock request with `req.user.permissions = ['client:create', 'client:read']`.
  * Call `requirePermission('client:create')`.
  * Expect `next()` to be called with zero errors.

* **Test Case 3: Multi-Permission OR Evaluation**
  * Create mock request with `req.user.permissions = ['client:admin']`.
  * Call `requirePermission('client:create', 'client:admin')`.
  * Expect `next()` to be called successfully because the user matches at least one permitted action.

* **Test Case 4: Block Unauthenticated Requests (HTTP 401)**
  * Create mock request with `req.user = undefined`.
  * Call `requirePermission('client:read')`.
  * Expect an `AppError` to be thrown with status 401 and message `'Unauthorized: User not authenticated'`.

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When a user is denied by permission:* `logger.warn({ userId, requiredPermissions, path }, 'Authorization denied: missing permission')`
  * *When unauthenticated request hits guard:* `logger.warn({ path, ip }, 'Authorization denied: User not authenticated')`
* **Prometheus Metrics (System Health):**
  * `http_requests_total{status="403"}` *(Counter)*:
    - Tracks total 403 Forbidden responses.
    - If 403s spike for a specific route, it alerts administrators of misconfigured user roles or potential privilege escalation attempts.

###### 6. What if it breaks? (Edge cases)
1. **User Account Has No Role Assigned (`user.role = null`):**
   - *What happens:* A newly invited user was created without selecting a role.
   - *How it is handled:* Safe optional chaining `role?.permissions?.map(...) || []` cleanly defaults `permissions` to an empty array `[]`. Protected routes safely reject the request with HTTP 403 rather than throwing null pointer crashes.
2. **Role Document Exists but Has Zero Permissions:**
   - *What happens:* An admin creates a brand new custom role in the dashboard but hasn't checked any permission boxes yet.
   - *How it is handled:* The user logs in with `permissions: []`. Every `requirePermission` guard evaluates to `false` and returns a clean 403 Forbidden message explaining which permission was missing.
3. **Client Submits Malformed Authorization Header:**
   - *What happens:* Request header contains `Basic dXNlcjpwYXNz` or plain string without `Bearer `.
   - *How it is handled:* The prefix check `if (!authHeader || !authHeader.startsWith('Bearer '))` immediately throws HTTP 401 before running any JWT verification or MongoDB lookups.

---

##### 10.3.3 MongoDB Schema Design & Indexing Strategies

*Code References:*
- **Client Schema:** `backend-nodejs/src/modules/customer/models/Client.ts`
- **Fund Document Embedding Schema:** `backend-nodejs/src/modules/portfolioreview/models/FundDocumentEmbedding.ts`
- **Risk Assessment Schema:** `backend-nodejs/src/modules/riskappetite/models/RiskAssessment.ts`
- **User Schema:** `backend-nodejs/src/modules/usermanager/models/User.ts`

###### 1. What was built?
1. **Sparse Unique Indexing on Optional Identity Attributes (`Client.ts`):**
   - The Indian PAN field is defined as:
     `pan: { type: String, trim: true, uppercase: true, sparse: true, match: [/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/] }`.
   - Allows clients to be onboarded before their tax ID is collected (`pan` is `null` or `undefined`), while guaranteeing that once a PAN is entered, no two clients in the database can share the same tax ID.
2. **Compound B-Tree Indexes Following the ESR Rule (`RiskAssessment.ts` & `FundDocumentEmbedding.ts`):**
   - In `RiskAssessment.ts`:
     `riskAssessmentSchema.index({ client: 1, status: 1, completedAt: -1 })`.
     Implements the **Equality, Sort, Range (ESR)** indexing principle. Matches exact client ID (`Equality`), exact assessment status (`Equality`), and pre-sorts records by completion timestamp (`Sort`) in a single index pass.
   - In `FundDocumentEmbedding.ts`:
     `fundDocumentEmbeddingSchema.index({ isin: 1, documentType: 1 })` for atomic purge-and-replace idempotency, and `{ isin: 1, scoreCategory: 1 }` for candidate-constrained retrieval.
3. **Compound Lexical Full-Text Index (`FundDocumentEmbedding.ts`):**
   - `fundDocumentEmbeddingSchema.index({ chunkText: 'text', fundName: 'text' })`.
   - Powers the lexical keyword matching component ($30\%$ weight) in Stage 3 Hybrid RAG retrieval, supporting tokenized stem matching across financial texts.
4. **Zero-Storage Mongoose Virtuals & Serialization Sanitization (`Client.ts` & `User.ts`):**
   - `clientSchema.virtual('fullName')`: Dynamically concatenates `firstName` and `lastName` on read without persisting redundant text.
   - `toJSON.transform`: Strips internal database fields (`_id`, `__v`) and sensitive password hashes (`delete ret.password`) before JSON responses leave the server.

###### 2. Why this? (Choices & Trade-offs)
- **Why Sparse Unique Indexes on PAN Instead of Standard Unique Indexes?**
  - *The E11000 Duplicate Key Error:* In MongoDB, a standard unique index indexes `null` as a concrete value. If two clients are onboarded without entering a PAN, the second document write crashes with `E11000 duplicate key error ... { pan: null }`. A **sparse index** tells MongoDB to only index documents where the field actually exists, allowing thousands of clients to have empty PAN fields while strictly preventing duplicate PAN registrations for verified clients.
- **Why the ESR Rule on `{ client: 1, status: 1, completedAt: -1 }`?**
  - *Zero In-Memory Sort Overhead:* In wealth advisory, checking if a client has an active risk profile queries `RiskAssessment.findOne({ client, status: 'COMPLETED' }).sort({ completedAt: -1 })`. If the index only covered `{ client: 1 }`, MongoDB would have to fetch all client assessments into RAM and sort them dynamically. The ESR compound index resolves both equality filters and the descending sort directly in the B-Tree index scan (`IXSCAN`), keeping query latency under 2 milliseconds.
- **Why Virtual `fullName` Instead of Storing It as a Field?**
  - *Preventing Stale Data Synchronization Bugs:* Storing `fullName` in the database introduces data drift—if an advisor updates a client's last name but the backend forgets to update `fullName`, the database holds contradictory data. Virtual getters compute the string on the fly in memory with zero storage cost.

###### 3. How was it checked?
* **Query Execution Analysis (`.explain("executionStats")`):**
  - Ran explain plans against risk assessment queries. Verified that MongoDB selects `IXSCAN` on `{ client: 1, status: 1, completedAt: -1 }` with `totalDocsExamined === nReturned` (zero wasted document scans) and zero in-memory sort stages (`SORT`).
* **Mongoose Schema Unit Tests:**
  - Verified that saving two clients without PANs succeeds without duplicate key errors.
  - Verified that saving two clients with the exact same valid PAN throws `MongoServerError: E11000 duplicate key error`.
  - Verified regex format validation rejects malformed PAN strings.
  - Verified that `User.toJSON()` strips `password` and `__v`.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: Sparse Index Behavior on Optional PAN**
  * Insert Client 1 with `email: 'c1@test.com'` and no PAN field.
  * Insert Client 2 with `email: 'c2@test.com'` and no PAN field.
  * Expect both insert operations to resolve successfully without throwing `E11000`.

* **Test Case 2: Strict Uniqueness on Non-Null PAN**
  * Insert Client 1 with `pan: 'ABCDE1234F'`.
  * Attempt to insert Client 2 with `pan: 'ABCDE1234F'`.
  * Expect second insert to fail with a duplicate key violation error code 11000.

* **Test Case 3: Virtual Property Computation**
  * Instantiate Client document with `firstName: 'Amit'` and `lastName: 'Verma'`.
  * Read `client.fullName`.
  * Expect `client.fullName` to equal `'Amit Verma'`.
  * Verify `fullName` is included in `client.toJSON()`.

* **Test Case 4: Schema Transformation Sanitization**
  * Create mock user document with `password: '$2a$10$hashed...'` and `__v: 0`.
  * Call `user.toJSON()`.
  * Expect the resulting JSON object to not contain `password` or `__v`.
  * Expect `id` to be a string representing the document's `_id`.

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When a duplicate key violation occurs:* `logger.warn({ err, field: 'pan' }, 'Duplicate unique key constraint violation')`
  * *When a document fails schema validation:* `logger.warn({ err }, 'Client schema validation failed')`
* **Prometheus Metrics (System Health):**
  * `mongodb_query_duration_seconds{collection="clients|risk_assessments|fund_document_embeddings"}` *(Histogram)*:
    - Measures query latency at the database driver level.
    - Alerts if query P99 latency crosses 20 milliseconds, warning of missing or degraded indexes.

###### 6. What if it breaks? (Edge cases)
1. **Case-Sensitivity on Unique Fields (e.g., PAN or Email):**
   - *What happens:* One user inputs `abcde1234f` (lowercase) and another inputs `ABCDE1234F` (uppercase). Standard B-Tree indexes treat lowercase and uppercase ASCII values as distinct characters, allowing duplicates.
   - *How it is handled:* The Mongoose schema enforces `uppercase: true` on `pan` and `lowercase: true` on `email`, automatically normalizing character case before documents reach the database index.
2. **Schema Index Creation Locks in Production:**
   - *What happens:* When adding a new compound index on a collection with millions of rows, synchronous index builds block incoming write queries.
   - *How it is handled:* In production, `autoIndex: false` is configured for production Mongoose connections, and new indexes are created out-of-band via database migration scripts to prevent connection pooling saturation.
3. **Client Submits PAN with Accidental Surrounding Whitespace:**
   - *What happens:* User pastes `" ABCDE1234F "` with spaces, failing regex matching or creating broken search keys.
   - *How it is handled:* The schema enforces `trim: true` on all text and identity fields, stripping surrounding whitespace before regex validation and index insertion.

---

##### 10.3.4 eCAS S3 Upload Pipeline & SEBI Advisory Gates

*Code References:*
- **S3 Storage Service:** `backend-nodejs/src/common/services/s3Service.ts`
- **Portfolio Review Service:** `backend-nodejs/src/modules/portfolioreview/services/portfolioReviewService.ts`
- **Portfolio Recommendation Model:** `backend-nodejs/src/modules/portfolioreview/models/PortfolioRecommendation.ts`
- **Portfolio Review Model:** `backend-nodejs/src/modules/portfolioreview/models/PortfolioReview.ts`
- **Compliance Unit Tests:** `backend-nodejs/tests/unit/portfolioReviewService.test.ts`
- **Prometheus Metrics Registry:** `backend-nodejs/src/common/metrics/metrics.ts`

###### 1. What was built?
1. **Resilient S3 Storage Service (`s3Service.ts`):**
   - Configured with AWS SDK v3 (`@aws-sdk/client-s3`), supporting both production AWS S3 and LocalStack for offline development.
   - All uploads run through a resiliency wrapper (`withRetryAndBackoff`) using exponential backoff and randomized jitter to handle transient network blips.
   - Generates time-limited, cryptographically signed download URLs (`getPresignedDownloadUrl`, 15-minute expiry) via `@aws-sdk/s3-request-presigner`.
2. **Two Distinct Recommendation Strategy Flows:**
   - **`REPLACE_FUNDS` Flow:** Specifically requires a valid `portfolioReviewId`. Inspects parsed eCAS entries and strictly enforces that only holdings marked with `action: 'SELL'` can be replaced. Liquidates those specific funds and reallocates the exit proceeds into approved schemes.
   - **`NEW_PORTFOLIO` Flow:** For fresh capital investment. Strictly rejects any `replacesEntryId` references, creating a target portfolio from scratch.
3. **Mandatory SEBI Advisory Compliance Gate:**
   - Under SEBI (Investment Advisers) Regulations, an advisor **cannot** recommend financial products to an investor who does not possess a completed Risk Profile.
   - In `createRecommendation()`, the service executes a mandatory gate before touching any recommendation logic:
     `RiskAssessment.findOne({ client: clientId, status: AssessmentStatus.COMPLETED }).sort({ completedAt: -1 })`.
   - If missing, the request is blocked with HTTP 400: *"Client must complete a risk assessment before receiving recommendations"*.

###### 2. Why this? (Choices & Trade-offs)
- **Why Pre-signed S3 URLs Instead of Public Buckets or Streaming Files Through Node?**
  - *Data Privacy & Zero RAM Choke:* eCAS statements contain complete personal financial histories (demat account numbers, folio numbers, bank accounts, PAN). Storing them in a 100% private S3 bucket and issuing 15-minute signed URLs ensures links cannot be reused if leaked. Furthermore, having the browser download directly from S3 eliminates Node.js event-loop memory congestion from streaming 15MB PDF files.
- **Why Enforce `action === SELL` in Code Rather Than Trusting Frontend State?**
  - *Defense Against Accidental Liquidation:* If an advisor's UI has a stale cache or an API call is tampered with, sending a holding marked `action: 'HOLD'` to be replaced could liquidate a client's highest-performing fund. The backend verifies every single `replacesEntryId` against the review entries, immediately throwing HTTP 400 if `entry.action !== EntryAction.SELL`.
- **Why Fail-Fast on the Risk Assessment Gate at the Service Level?**
  - *SEBI Regulatory Protection:* In wealth management, selling unassessed mutual funds carries regulatory penalties and legal liability. Performing this check at the service layer guarantees that no controller, agent tool, or batch script can ever bypass SEBI risk suitability rules.

###### 3. How was it checked?
* **Automated Vitest Test Suite (`portfolioReviewService.test.ts`):**
  - Verified recommendation creation is rejected with HTTP 400 if the client has no completed risk assessment.
  - Verified `REPLACE_FUNDS` flow throws HTTP 400 if `portfolioReviewId` is omitted.
  - Verified attempting to replace a holding marked `HOLD` throws HTTP 400 (`"only SELL holdings can be replaced"`).
  - Verified passing `replacesEntryId` in `NEW_PORTFOLIO` flow throws HTTP 400.
  - Verified pre-signed download URL generation attaches valid expiration timestamps.

###### 4. What unit tests? (Pseudo-code)
* **Test Case 1: SEBI Compliance Gate Blocks Unassessed Client**
  * Mock `RiskAssessment.findOne` to return `null` (no completed assessment).
  * Call `createRecommendation` for the client.
  * Expect rejection with error message: `'Client must complete a risk assessment before receiving recommendations'`.

* **Test Case 2: Require Review ID for REPLACE_FUNDS**
  * Provide valid completed assessment.
  * Call `createRecommendation` with `flowType: REPLACE_FUNDS` and no `portfolioReviewId`.
  * Expect rejection with `AppError(400, 'portfolioReviewId is required for REPLACE_FUNDS flow')`.

* **Test Case 3: Reject Replacement of Non-SELL Holdings**
  * Mock a portfolio review containing holding 1 marked `HOLD` and holding 2 marked `SELL`.
  * Call `createRecommendation` with `replacesEntryId` pointing to holding 1 (`HOLD`).
  * Expect rejection with `AppError(400, 'only SELL holdings can be replaced')`.

* **Test Case 4: Pre-signed URL Generation on S3 Key**
  * Call `s3Service.getPresignedDownloadUrl('ecas/client_1/statement.pdf', 900)`.
  * Expect returned string to start with S3 endpoint and include signed query parameters (`X-Amz-Signature`, `X-Amz-Expires=900`).

###### 5. Where are logs & metrics?
* **Structured Pino Logs (Event Details):**
  * *When compliance gate blocks advice:* `logger.warn({ clientId }, 'Recommendation creation blocked: Client must complete a risk assessment first')`
  * *When holding is not marked SELL:* `logger.warn({ entryId, action }, 'Holding is not marked SELL')`
  * *When S3 upload finishes:* `logger.info({ key, bucket }, 'File uploaded to S3 successfully')`
* **Prometheus Metrics (System Health):**
  * `s3_operation_duration_seconds{operation="upload|presigned_url",bucket}` *(Histogram)*:
    - Measures latency for S3 file uploads and pre-signed URL signing operations.
  * `s3_operation_failures_total{operation="upload|presigned_url",bucket}` *(Counter)*:
    - Counts S3 network or permission failures, alerting if AWS IAM keys expire or storage quotas are exceeded.

###### 6. What if it breaks? (Edge cases)
1. **S3 or LocalStack Unreachable on Server Boot:**
   - *What happens:* The server boots up before the Docker storage container is ready.
   - *How it is handled:* `ensureBucketExists()` catches the connection error and logs a warning with the configured endpoint instead of crashing the Node.js process, allowing the app to start while retry wrappers protect subsequent requests.
2. **Replaced Entry Belongs to a Different Review Session:**
   - *What happens:* An advisor accidentally passes a holding ID from a previous year's review.
   - *How it is handled:* The service searches for `item.replacesEntryId` strictly inside `review.entries`. If not found, it immediately throws `AppError(404, 'Holding does not belong to review')`.
3. **Empty S3 Key Passed to Pre-signed URL Generator:**
   - *What happens:* A review was created without an uploaded PDF file key (`ecasFileKey = ''`).
   - *How it is handled:* `getPresignedDownloadUrl()` validates `!key || key.trim().length === 0`, logs a warning, and returns an empty string `''` rather than sending a broken request to AWS.














