### MongoDB Schema Definitions & Relationships

#### 1. Entity Relationship & Data Flow Diagram

```mermaid
flowchart TD
    USER["USER: Staff & RM logins, password hash, role & group links"]
    ROLE["ROLE: Job roles - Admin, Advisor - grouping specific action rights"]
    PERMISSION["PERMISSION: Fine-grained action codenames - client:create, review:read"]
    GROUP["GROUP: Organizational teams and departments of users"]

    CLIENT["CLIENT: Investor identity, contact info, PAN, KYC status & assigned RM"]
    CLIENT_PROFILE["CLIENT_PROFILE: Investor address, city & KYC audit status"]
    RISK_ASSESSMENT["RISK_ASSESSMENT: Question answers, score & risk profile"]
    PORTFOLIO_REVIEW["PORTFOLIO_REVIEW: eCAS S3 file, invested capital, valuation & CAGR"]
    PORTFOLIO_ENTRY["PORTFOLIO_ENTRY: Embedded fund holdings, NAVs, units & HOLD/SELL tags"]
    PORTFOLIO_RECOMMENDATION["PORTFOLIO_RECOMMENDATION: Unapproved Staged Draft, allocations & generated PDF S3 key"]
    ELIGIBLE_FUND["ELIGIBLE_FUND: SEBI-approved mutual fund catalog with NAV & TER"]
    RAG_CONVERSATION_TURN["RAG_CONVERSATION_TURN: Multi-turn fund research queries & factsheet citations"]
    IDEMPOTENCY_KEY["IDEMPOTENCY_KEY: Cached response payload with 24-hr TTL to prevent duplicate ops"]

    USER -->|manages: One-to-many| CLIENT
    USER ---|assigned| ROLE
    ROLE -->|contains: One-to-many| PERMISSION
    USER -->|member of: Many-to-many| GROUP

    CLIENT ---|One-to-one| CLIENT_PROFILE
    CLIENT -->|completes: One-to-many| RISK_ASSESSMENT
    CLIENT -->|uploads eCAS: One-to-many| PORTFOLIO_REVIEW
    CLIENT -->|receives: One-to-many| PORTFOLIO_RECOMMENDATION
    CLIENT -->|optional context: One-to-many| RAG_CONVERSATION_TURN

    PORTFOLIO_REVIEW -->|rebalances: One-to-many| PORTFOLIO_RECOMMENDATION
    PORTFOLIO_REVIEW -->|embeds holdings: One-to-many| PORTFOLIO_ENTRY
    PORTFOLIO_RECOMMENDATION -->|allocates: Many-to-many| ELIGIBLE_FUND
    RAG_CONVERSATION_TURN -->|cites factsheets: Many-to-many| ELIGIBLE_FUND

    IDEMPOTENCY_KEY -->|scoped to: Many-to-one| USER
```

##### At-a-Glance Entity Purpose
| Entity | Quick One-Liner Purpose |
| :--- | :--- |
| `USER` | Staff & RM logins, password hash, role & group links |
| `ROLE` | Job roles (Admin, Advisor) grouping specific action rights |
| `PERMISSION` | Fine-grained action codenames (e.g., `client:create`, `review:read`) |
| `GROUP` | Organizational teams and departments of users |
| `CLIENT` | Investor identity, contact info, PAN, KYC status & assigned RM |
| `CLIENT_PROFILE` | Investor residential address, city, and KYC audit verification |
| `RISK_ASSESSMENT` | Question answers, calculated score & SEBI suitability category |
| `PORTFOLIO_REVIEW` | eCAS S3 file key, capital invested, valuation & overall CAGR |
| `PORTFOLIO_ENTRY` | Embedded individual fund holdings with NAVs, units & HOLD/SELL tags |
| `PORTFOLIO_RECOMMENDATION` | Unapproved Staged Draft, fund allocations & generated PDF S3 key |
| `ELIGIBLE_FUND` | SEBI-approved mutual fund catalog with NAV, TER & category |
| `RAG_CONVERSATION_TURN` | Multi-turn advisor fund research queries & grounded factsheet answers |
| `IDEMPOTENCY_KEY` | Cached response payload with 24-hr TTL to prevent duplicate ops |

---

#### 2. Core Domain Schemas & Relationships

##### A. Client & KYC Domain

**1. `Client` (Collection: `clients`)**  
Core investor identity and relationship ownership.
* **Key Fields:**
  * `firstName`, `lastName` (String, required, trimmed)
  * `email` (String, required, unique, lowercase, trimmed) — Investor login and correspondence address.
  * `phone` (String, required, unique, trimmed) — Mobile contact identifier.
  * `pan` (String, uppercase, unique, **`sparse: true`**, match: `/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/`) — Indian tax identity.
  * `status` (Enum: `'ONBOARDING'` | `'ACTIVE'` | `'INACTIVE'`, default: `'ONBOARDING'`)
  * `relationshipManager` (ObjectId $\rightarrow$ **`ref: 'User'`**) — The assigned RM.
* **Indexes & Strategy:**
  * `{ email: 1 }` with **`unique: true`** — Prevents duplicate client registrations.
  * `{ phone: 1 }` with **`unique: true`** — Guarantees unique mobile verification.
  * `{ pan: 1 }` with **`unique: true, sparse: true`** — Allows unonboarded clients without PAN while strictly preventing duplicate PANs once provided.
  * `{ status: 1 }` — Speeds up dashboard filtering by onboarding status.
  * `{ relationshipManager: 1 }` — Speeds up filtering clients assigned to a specific advisor.
* **Mongoose Virtuals:**
  * `fullName`: Computes `"${firstName} ${lastName}"` on the fly without duplicate storage.
* **Relationships:**
  * One-to-one (1:1) with `ClientProfile` (Referenced)
  * One-to-many with `RiskAssessment`, `PortfolioReview`, `PortfolioRecommendation`

**2. `ClientProfile` (Collection: `clientprofiles`)**  
Secondary compliance, address, and KYC audit data.
* **Key Fields:**
  * `client` (ObjectId $\rightarrow$ **`ref: 'Client'`**, required) — Enforces strict $1:1$ relationship.
  * `kycStatus` (Enum: `'PENDING'` | `'VERIFIED'` | `'REJECTED'`, default: `'PENDING'`)
  * `clientStatus` (Enum: `'ONBOARDING'` | `'ACTIVE'` | `'INACTIVE'`)
  * `addressLine`, `city`, `state`, `pincode`, `country` (Strings, trimmed)
* **Indexes:**
  * `{ client: 1 }` with **`unique: true`** — Guarantees exactly one profile per client.
  * `{ kycStatus: 1 }` — Speeds up KYC compliance audits and verification queues.
* **Design Choice (Why 1:1 Separation?):**
  * Separates hot lightweight identity data (`Client` fetched in high-volume tables) from colder KYC/address document data.

---

##### B. Risk Appetite Domain

**3. `RiskQuestion` (Collection: `riskquestions`)**  
Static question bank for SEBI risk profiling.
* **Key Fields:**
  * `questionText` (String, required)
  * `displayOrder` (Number, default: 1)
  * `options` (**Embedded Subdocuments**):
    * `optionId` (ObjectId)
    * `optionText` (String)
    * `points` (Number: 1 to 5)

**4. `RiskAssessment` (Collection: `riskassessments`)**  
Client questionnaire progress and scored SEBI risk category.
* **Key Fields:**
  * `client` (ObjectId $\rightarrow$ **`ref: 'Client'`**, required)
  * `status` (Enum: `'IN_PROGRESS'` | `'COMPLETED'`, default: `'IN_PROGRESS'`)
  * `totalScore` (Number, default: 0)
  * `scoreCategory` (Embedded Object: `code`, `displayName`, `minScore`, `maxScore`)
  * `completedAt` (Date)
  * `answers` (**Embedded Array**):
    * `question` (ObjectId $\rightarrow$ **`ref: 'RiskQuestion'`**)
    * `selectedOption` (ObjectId)
    * `points` (Number)
    * `answeredAt` (Date, default: Date.now)
* **Indexes & The ESR Principle:**
  * `{ client: 1 }` — Single-field lookup.
  * `{ status: 1 }` — Filtering assessments by status.
  * `{ client: 1, status: 1, completedAt: -1 }` (**Compound Index**) $\rightarrow$ Follows the **Equality, Sort, Range (ESR)** rule:
    * `client` (**Equality**) + `status` (**Equality**) $\rightarrow$ B-Tree pinpoints exact documents.
    * `completedAt: -1` (**Sort**) $\rightarrow$ B-Tree is pre-sorted in descending order, eliminating in-memory RAM sort buffers (`SORT` stage) entirely.
* **Design Choice:**
  * Answers are **embedded** because there are only 5–10 answers per assessment; single-document atomic updates guarantee zero desync.

---

##### C. Portfolio & Advisory Domain

**5. `PortfolioReview` (Collection: `portfolioreviews`)**  
Parsed eCAS statement holdings and performance metrics.
* **Key Fields:**
  * `client` (ObjectId $\rightarrow$ **`ref: 'Client'`**, required)
  * `ecasFileKey` (String, default: null) — S3 storage object path (`ecas/{clientId}/{timestamp}_file.pdf`).
  * `status` (Enum: `'PENDING'` | `'PROCESSING'` | `'COMPLETED'` | `'FAILED'`, default: `'PENDING'`)
  * `totalInvested`, `totalCurrentValue`, `totalGain` (Numbers, default: 0)
  * `gainPercentage`, `cagr` (Numbers, default: 0)
  * `entries` (**Embedded Subdocument Array**):
    * `fundName` (String, required, trimmed)
    * `isin` (String, required, trimmed)
    * `units`, `purchaseNav`, `currentNav`, `investedAmount`, `currentValue` (Numbers)
    * `absReturnPct`, `gain`, `cagrPct`, `holdingDays` (Numbers)
    * `action` (Enum: **`'HOLD'`** | **`'SELL'`**, default: `'HOLD'`) — Rebalancing classification tag.
* **Indexes:**
  * `{ client: 1 }` — Single-field client lookup.
  * `{ status: 1 }` — Filtering reviews by statement parsing status.
  * `{ client: 1, createdAt: -1 }` (**Compound Index**) $\rightarrow$ Rapid $O(1)$ query to fetch an investor's latest portfolio review for CRM dashboard views and AI rebalancing.
* **Design Choice:**
  * Holdings (`entries`) are **embedded** inside the review document because mutual fund portfolios are bounded (5–25 funds). Avoids expensive joins/lookups.

**6. `EligibleFund` (Collection: `eligiblefunds`)**  
SEBI-vetted mutual fund master catalog.
* **Key Fields:**
  * `fundName` (String, required, trimmed)
  * `isin` (String, required, unique, uppercase, trimmed) — 12-character alphanumeric ISIN code.
  * `fundSubCategory`, `assetClass`, `instrumentType` (Strings)
  * `scoreCategory` (Enum: `'CONSERVATIVE'` | `'MODERATE'` | `'AGGRESSIVE'`, required)
  * `isActive` (Boolean, default: true)
* **Indexes:**
  * `{ isin: 1 }` with **`unique: true`** — Prevents duplicate schemes in the master catalog.
  * `{ scoreCategory: 1 }` — Filtering funds by suitability risk category.
  * `{ isActive: 1 }` — Bypassing retired or suspended funds.
  * `{ scoreCategory: 1, isActive: 1 }` (**Compound Index**) $\rightarrow$ Critical for `resolveCandidateIsins()`: retrieves active, compliant replacement schemes matching a client's risk profile in $< 5\text{ms}$.

**7. `PortfolioRecommendation` (Collection: `portfoliorecommendations`)**  
Unapproved staged drafts, fund allocations, and compiled PDF S3 key references.
* **Key Fields:**
  * `client` (ObjectId $\rightarrow$ **`ref: 'Client'`**, required)
  * `portfolioReview` (ObjectId $\rightarrow$ **`ref: 'PortfolioReview'`**, nullable for fresh cash)
  * `flowType` (Enum: `'REPLACE_FUNDS'` | `'NEW_PORTFOLIO'`, required)
  * `status` (Enum: **`'SAVED'`** [Unapproved Draft] | **`'GENERATING'`** | **`'PDF_GENERATED'`** [Approved] | **`'PDF_FAILED'`**, default: `'SAVED'`)
  * `investorCategory` (Enum: `'CONSERVATIVE'` | `'MODERATE'` | `'AGGRESSIVE'`, nullable)
  * `documentS3Key` (String, nullable until PDF compiled) — Permanent canonical S3 storage path (`recommendations/{clientId}/{timestamp}_report.pdf`). *Note:* Pre-signed download URLs are intentionally NOT stored in MongoDB to prevent stale/expired 15-minute signatures; the backend service dynamically generates fresh pre-signed URLs on-the-fly from this key.
  * `funds` (**Embedded Subdocument Array**):
    * `eligibleFund` (ObjectId $\rightarrow$ **`ref: 'EligibleFund'`**, required)
    * `amount` (Number, required, ₹ allocation)
    * `replacesEntryId` (ObjectId $\rightarrow$ links back to sold holding in `PortfolioReview.entries`, default: null)
    * `displayOrder` (Number, default: 1)
* **Indexes:**
  * `{ client: 1 }` — Single-field client filter.
  * `{ status: 1 }` — Polling status transitions (`SAVED` $\rightarrow$ `GENERATING` $\rightarrow$ `PDF_GENERATED`).
  * `{ client: 1, createdAt: -1 }` (**Compound Index**) $\rightarrow$ Fast chronological listing of all proposals staged for a client.
    * `eligibleFund` (ObjectId $\rightarrow$ **`ref: 'EligibleFund'`**)
    * `amount` (Number, ₹ allocation)
    * `replacesEntryId` (ObjectId $\rightarrow$ links back to sold holding in `PortfolioReview.entries`)
    * `displayOrder` (Number)

---

##### D. User Management & Security (RBAC)

**8. `User` (Collection: `users`)**  
Staff and Relationship Manager accounts with authentication credentials and organizational assignments.
* **Key Fields:**
  * `email` (String, required, unique, lowercase, trimmed) — System login identity.
  * `password` (String, required, **`select: false`**) — Salted bcrypt password hash, excluded by default from queries.
  * `fullName` (String, required, trimmed) — Display name of the advisor/admin.
  * `role` (ObjectId $\rightarrow$ **`ref: 'Role'`**, required) — Assigned job role defining action privileges.
  * `groups` ([ObjectId] $\rightarrow$ **`ref: 'Group'`**) — Array of department or organizational teams the user belongs to.
  * `isActive` (Boolean, default: true) — Administrative account status.
* **Indexes:**
  * `{ email: 1 }` with **`unique: true`** — Prevents duplicate employee accounts.
  * `{ role: 1 }` — Speeds up permission resolution and role lookups.
  * `{ group: 1 }` — Speeds up department roster queries.
* **Relationships:**
  * Many-to-one with `Role` (Referenced)
  * Many-to-many with `Group` (Referenced)
  * One-to-many with `Client` (as `relationshipManager`)

**9. `Group` (Collection: `groups`)**  
Organizational units, departments, or business divisions (e.g., *'Wealth Management'*, *'Advisory Desk'*, *'Compliance'*, *'Operations'*).
* **Key Fields:**
  * `name` (String, required, unique, trimmed) — Unique department identifier.
  * `description` (String, default: '') — Operational summary of the department's mandate.
* **Relationships:**
  * One-to-many with `Role` (A Group contains multiple specific job roles scoped to that department).
  * Many-to-many with `User` (A staff member can belong to multiple groups, e.g., Wealth Management + VIP Desk).

**10. `Role` (Collection: `roles`)**  
Scoped job titles that bundle granular permissions within an organizational group (e.g., *'Senior Advisor'*, *'Junior RM'*, *'Compliance Auditor'*).
* **Key Fields:**
  * `name` (String, required, trimmed) — Role designation title.
  * `description` (String, default: '') — Description of role responsibilities.
  * `group` (ObjectId $\rightarrow$ **`ref: 'Group'`**, required, indexed) — The parent department this role belongs to.
  * `permissions` ([ObjectId] $\rightarrow$ **`ref: 'Permission'`**) — Array of granular action rights assigned to this role.
* **Compound Unique Index:**
  * `{ name: 1, group: 1 }` with **`unique: true`** — Guarantees role names are unique within a specific Group (e.g., you can have an 'Admin' role under Compliance and an 'Admin' role under Operations without name collision).
* **Relationships:**
  * Many-to-one with `Group` (Referenced)
  * Many-to-many with `Permission` (Referenced)

**11. `Permission` (Collection: `permissions`)**  
Atomic, fine-grained action rights enforced at the API route and controller boundary.
* **Key Fields:**
  * `codename` (String, required, unique index) — Programmatic authorization token passed to `requirePermission()` middleware (e.g., `'client:create'`, `'client:read'`, `'review:read'`, `'recommendation:approve'`).
  * `name` (String, required) — Human-readable display label (e.g., `'Create Client'`, `'Approve Proposal'`).
  * `contentType` (String, required, indexed) — Target domain entity category (e.g., `'client'`, `'portfolioreview'`, `'user'`).
* **Design Choice (Role vs. Permission Separation):**
  * Express routes check atomic `codename` permissions, **never** hardcoded role strings like `role === 'ADMIN'`. This allows dynamic permission reassignment in the database without modifying backend code or restarting services.

---

##### E. AI RAG & Idempotency Infrastructure

**12. `FundDocumentEmbedding` (Collection: `fund_document_embeddings`)**  
Chunked mutual fund factsheets, dense vector embeddings, and lexical full-text tokens for Stage 3 Hybrid RAG retrieval.
* **Key Fields:**
  * `isin` (String, required, uppercase, indexed) — 12-character alphanumeric fund identifier.
  * `fundName` (String, required, trimmed) — Official fund scheme title.
  * `documentType` (Enum: `'FACTSHEET'` | `'SID'`) — Source regulatory disclosure type.
  * `scoreCategory` (Enum: `'CONSERVATIVE'` | `'MODERATE'` | `'AGGRESSIVE'`, indexed) — SEBI suitability risk rating.
  * `chunkIndex` (Number, required) — Sequential chunk position within the document.
  * `chunkText` (String, required) — Semantic text window (boundary-aware ~1200 characters, ~250 words).
  * `embedding` ([Number], required) — 768-dimensional dense vector generated via Google Gemini `text-embedding-004`.
* **Compound & Text Indexes:**
  * `{ isin: 1, documentType: 1 }` (**Compound Index**) $\rightarrow$ Enables instant, atomic purge-and-replace idempotency (`deleteMany({ isin, documentType })`) upon document re-upload without scanning the collection.
  * `{ isin: 1, scoreCategory: 1 }` (**Compound Index**) $\rightarrow$ Candidate-constrained pre-filtering for SEBI suitability. Also serves single-field queries on `isin` alone via the **Index Prefix Rule**, saving RAM.
  * `{ chunkText: 'text', fundName: 'text' }` (**Full-Text Index**) $\rightarrow$ Powers the $30\%$ lexical keyword matching component in Hybrid RAG, tokenizing and stemming domain terms for exact metric matches.
  * `vector_index` on `embedding` (**MongoDB Atlas Vector Search Index**) $\rightarrow$ HNSW index executing cosine similarity search over 768-dimensional embeddings ($70\%$ weight in Hybrid RAG).

**13. `RagConversationTurn` (Collection: `rag_conversation_turns`)**  
Multi-turn conversational memory for the Advisor Fund Research Copilot. The RAG chatbot strictly answers fund-related questions from the ingested mutual fund dataset (factsheets and SIDs)—it does not query or synthesize personal client records.
* **Key Fields:**
  * `conversationId` (String, required, indexed) — Unique session identifier for the advisor's chat window.
  * `turnIndex` (Number, required) — Sequential turn counter (1, 2, 3...) for sliding-window memory buffer.
  * `userQuery` (String, required) — The fund research query entered by the advisor.
  * `synthesizedAnswer` (String, required) — Grounded answer generated from factsheet chunks.
  * `isGrounded` (Boolean, required, default: `true`) — Telemetry flag marking whether the evidence quality gate passed.
  * `clientId` (String, optional, indexed) — Optional investor context attached when fund research is performed on a specific client's dossier.
* **Compound Indexes:**
  * `{ conversationId: 1, turnIndex: 1 }` $\rightarrow$ Rapid retrieval of the last $N$ turns for sliding-window dialogue context.
  * `{ clientId: 1, createdAt: -1 }` $\rightarrow$ Slices prior fund research queries conducted under that client's context.
* **Why `clientId` and not `userId` in the Schema?**
  * In the codebase (`RagConversationTurn.ts`), there is no `userId` field. The document stores `clientId` as an optional contextual filter:
    1. **SEBI Risk-Suitability Filter**: When `clientId` is passed, the backend queries `RiskAssessment` to find that client's `scoreCategory` and restricts factsheet retrieval to suitable funds.
    2. **PII Masking**: Loads `Client` and `ClientProfile` to redact client identity if the advisor mentions client names or PANs in the prompt.
    3. When omitted (e.g., from the global chat drawer), `clientId` is undefined and searches all active funds.

> [!NOTE]
> **Interview Defense / Why is `clientId` in this schema? (Simple English):**  
> *"At first, I planned for the chatbot to do two things: answer questions about mutual funds AND answer questions about a client's portfolio. That is why I linked `clientId` to this schema.*  
> *However, because of tight deadlines, I had to focus on the main features first (reading eCAS PDFs, calculating risk scores, and generating portfolio proposals). I did not have time to finish the client portfolio Q&A feature. So right now, the chatbot only answers questions about mutual funds."*

**14. `IdempotencyKey` (Collection: `idempotencykeys`)**  
Two-tier HTTP request deduplication store.
* **Key Fields:**
  * `key` (String, unique index)
  * `endpoint`, `method`, `requestHash` (Strings)
  * `status` (Enum: `'PENDING'` | `'RESOLVED'`)
  * `statusCode` (Number)
  * `responseBody` (Mixed JSON object)
* **TTL Index:**
  * `{ createdAt: 1 }` with **`expireAfterSeconds: 86400`** (24 hours auto-eviction).

---

#### 3. Data Modeling Summary: Embedded vs. Referenced

| Data Relationship | Modeling Choice | Why This Choice? |
|---|---|---|
| **`PortfolioReview` $\rightarrow$ `entries`** | **Embedded Subdocuments** | Holdings are strictly bounded (5–25 items per statement), always read together, and atomic updates prevent partial portfolio writes. |
| **`RiskAssessment` $\rightarrow$ `answers`** | **Embedded Subdocuments** | Small, fixed size (5–10 items). Eliminates multi-document transactions during real-time option auto-saving. |
| **`Client` $\rightarrow$ `ClientProfile`** | **Referenced (One-to-One)** | Separates lightweight identity fields queried in high-frequency list views from heavy address/KYC audit metadata. |
| **`PortfolioRecommendation` $\rightarrow$ `EligibleFund`** | **Referenced (Many-to-One)** | Schemes are independent master catalog entities shared across thousands of client recommendations. Embedding would duplicate NAV and expense ratios. |
| **`Role` $\rightarrow$ `Group`** | **Referenced (Many-to-One)** | Scopes roles to functional departments (e.g. Compliance vs. Wealth Desk) and enforces scoped uniqueness via `{ name: 1, group: 1 }`. |
| **`User` $\rightarrow$ `Role` $\rightarrow$ `Permission`** | **Referenced (Many-to-Many)** | Enables instant, centralized permission revocation across all assigned users without editing individual user documents. |
| **`User` $\rightarrow$ `Group`** | **Referenced (Many-to-Many)** | Users can belong to multiple operational groups without duplicating user account profiles or login credentials. |

---

#### 4. Comprehensive Indexing Architecture & Execution Defense

##### A. The `sparse: true` Unique Index on Optional PAN (`Client.ts`)
- **The Problem Without `sparse: true`:**  
  In MongoDB, a standard unique index `{ pan: 1, unique: true }` treats `null` or missing fields as an actual value (`{ pan: null }`). When multiple clients begin an onboarding flow where their PAN is not yet entered, the first client document inserts successfully, but the second client document immediately crashes with a fatal Duplicate Key Error:  
  `E11000 duplicate key error collection: wealth-tech-crm.clients index: pan_1 dup key: { pan: null }`
- **The Solution:**  
  Adding `sparse: true` tells MongoDB to **only create index entries for documents that actually contain the `pan` field**. Documents where `pan` is `undefined` or omitted are completely excluded from the index, safely allowing hundreds of unonboarded clients while strictly preventing duplicate PAN registrations whenever a PAN is provided.

##### B. Compound B-Tree Indexing & The ESR (Equality, Sort, Range) Principle (`RiskAssessment.ts`)
- **Query Pattern:**  
  Under SEBI RIA Gate 1, checking if a client has completed risk suitability executes:  
  `RiskAssessment.findOne({ client: clientId, status: 'COMPLETED' }).sort({ completedAt: -1 })`
- **Why `{ client: 1, status: 1, completedAt: -1 }`?**
  - **E (Equality):** `client: 1` and `status: 1` narrow the search directly to the client's completed assessments.
  - **S (Sort):** `completedAt: -1` matches the query's sort direction. Because the B-Tree leaf nodes are stored pre-sorted in descending order, MongoDB returns the top record immediately without creating an in-memory RAM sort buffer.
  - **R (Range):** Any range criteria (e.g. date filters) would come last.
- **The 32MB Sort Buffer Danger:**  
  If an index only covered `{ client: 1 }`, MongoDB would perform an in-memory `SORT` stage. If sorting exceeds 32MB of RAM, MongoDB abruptly aborts the query with an error. The ESR compound index eliminates this risk completely.

##### C. The Index Prefix Rule: 2-for-1 Optimization (`FundDocumentEmbedding.ts`)
- In MongoDB, a compound index on `{ isin: 1, scoreCategory: 1 }` automatically serves queries that filter on the leading field `isin` alone.
- **Why this matters:**  
  We do not need a redundant standalone index on `isin`, saving valuable RAM and write overhead while supporting both candidate-constrained filtering (`{ isin, scoreCategory }`) and ISIN-scoped searches.
- **Idempotent Deletions (`{ isin: 1, documentType: 1 }`):**  
  When re-ingesting a modified PDF factsheet, `FundDocumentEmbedding.deleteMany({ isin, documentType })` purges obsolete chunks in single-digit milliseconds without scanning the entire collection.

##### D. Compound Lexical Full-Text Indexing for 70/30 Hybrid RAG
- Index: `fundDocumentEmbeddingSchema.index({ chunkText: 'text', fundName: 'text' })`
- **Why Full-Text Indexing in MongoDB?**  
  Stage 3 Hybrid RAG retrieval combines dense vector embeddings ($70\%$ weight via Atlas `$vectorSearch`) with exact keyword matching ($30\%$ weight via `$text: { $search: ... }`).
- This index tokenizes, stems, and indexes terms across mutual fund disclosure chunks, allowing rapid discovery of exact regulatory phrases (e.g., *"exit load after 365 days"*, *"TER 0.72%"*) where pure vector similarity might suffer semantic drift.

##### E. TTL (Time-To-Live) Auto-Eviction Index (`IdempotencyKey.ts`)
- Index: `idempotencyKeySchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 })`
- **Automated Garbage Collection:**  
  MongoDB background TTL threads automatically remove cached HTTP idempotency records 24 hours after creation (`86400 seconds`). This keeps the collection lightweight without requiring custom cron jobs, scheduled worker scripts, or manual database purge routines.

##### F. Execution Plan Benchmark (`.explain('executionStats')`)
When asked in interviews how to prove that MongoDB indexes are working, run `.explain('executionStats')` against a database with 2,500 records:

| Scenario | Execution Stage | Total Keys Examined (`totalKeysExamined`) | Total Docs Examined (`totalDocsExamined`) | In-Memory Sort (`SORT`)? | Query Latency |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **With Compound Index** (`{ client: 1, status: 1, completedAt: -1 }`) | `IXSCAN` $\rightarrow$ `FETCH` | **1** | **1** | **NO** (B-Tree pre-sorted) | **$< 2\text{ms}$** |
| **Without Index** (Forced `COLLSCAN`) | `COLLSCAN` $\rightarrow$ `SORT` | **0** | **2,500** (Full disk scan) | **YES** (Slow RAM sort buffer) | **$\sim 85\text{ms}$** |
| **Covered Query** (Index fields only, `_id: 0`) | `PROJECTION_COVERED` | **1** | **0** (Zero disk reads) | **NO** (Served 100% from RAM) | **$< 1\text{ms}$** |

**Interview Summary Formula:**
> *"We follow the ESR (Equality, Sort, Range) rule on compound indexes to eliminate in-memory sort crashes, use `sparse: true` with unique indexes on optional PANs to prevent E11000 duplicate key errors during onboarding, leverage the Index Prefix Rule to avoid duplicate indexes, and enforce 24-hour TTL indexes on idempotency keys for zero-maintenance cleanup."*

---

### 5. Trade-offs & Interview Defense (Why This & What If It Breaks)

These points directly mirror Section 5 and Section 10.3.3 of [`Interview_Prepations_NodeJs.md`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/Interview_Prepations_NodeJs.md):

#### Why This? (Architectural Choices)

1. **Why Sparse Unique Indexes on PAN Instead of Standard Unique Indexes?**
   - *The E11000 Duplicate Key Error:* In MongoDB, a standard unique index `{ pan: 1, unique: true }` indexes `null` or missing fields as an actual value (`{ pan: null }`). If two clients are onboarded before their PAN tax card is collected, the second client document insertion crashes with:
     `MongoServerError: E11000 duplicate key error collection: wealth-tech-crm.clients index: pan_1 dup key: { pan: null }`.
   - *The Defense:* A **sparse index** (`sparse: true`) instructs MongoDB to only create B-Tree index entries for documents where the field actually exists. Documents where `pan` is `undefined` or omitted are completely excluded from the index, safely permitting thousands of unonboarded draft clients while strictly preventing duplicate PAN registrations once a PAN is entered.
2. **Why the ESR Rule on `{ client: 1, status: 1, completedAt: -1 }`?**
   - *Zero In-Memory Sort Overhead:* Checking whether a client has a certified risk profile executes `RiskAssessment.findOne({ client, status: 'COMPLETED' }).sort({ completedAt: -1 })`. If the index only covered `{ client: 1 }`, MongoDB would scan all assessments for that client into RAM and execute an in-memory `SORT` stage. If that sort buffer exceeds 32MB, MongoDB abruptly aborts the query. The ESR compound index resolves both equality filters (`client`, `status`) and the descending sort (`completedAt: -1`) directly in the B-Tree leaf nodes (`IXSCAN`), keeping latency under 2 milliseconds.
3. **Why Virtual `fullName` Instead of Storing It as a Field?**
   - *Preventing Stale Data Synchronization Bugs:* Storing a redundant `fullName` string introduces data drift. If an advisor updates a client's last name (`lastName: 'Kapoor'`) but the update query forgets to update `fullName`, the database holds contradictory data. Mongoose virtual getters compute `firstName + ' ' + lastName` dynamically in memory on read with zero storage overhead.
4. **Why `toJSON.transform` Schema Sanitization Over Manual Controller Stripping?**
   - *Centralized Security Boundary:* If developers manually strip `delete user.password` in route handlers, forgetting to do so in just one new endpoint exposes raw password hashes to the frontend. Configuring `toJSON: { transform: (doc, ret) => { delete ret.password; delete ret.__v; return ret; } }` directly at the Mongoose schema level guarantees that sensitive internal data is automatically stripped whenever documents are serialized to JSON, regardless of which controller responds.

#### What If It Breaks? (Edge Cases & Failure Handling)

1. **Case-Sensitivity on Unique Fields (e.g. PAN or Email):**
   - *What happens:* One advisor inputs `abcde1234f` (lowercase) and another inputs `ABCDE1234F` (uppercase). Standard B-Tree indexes treat lowercase and uppercase ASCII values as distinct characters, permitting duplicate registrations.
   - *How it is handled:* The Mongoose schema enforces `uppercase: true` on `pan` and `lowercase: true` on `email`, automatically normalizing character case before documents reach the database index.
2. **Schema Index Creation Locks in Production:**
   - *What happens:* When adding a new compound index on a collection with millions of rows, synchronous Mongoose index builds block incoming write queries.
   - *How it is handled:* In production, `autoIndex: false` is configured on Mongoose connections, and new indexes are created out-of-band via database migration scripts to prevent connection pool exhaustion.
3. **Client Submits PAN with Accidental Surrounding Whitespace:**
   - *What happens:* An advisor pastes `" ABCDE1234F "` with spaces, failing regex matching or creating broken search keys.
   - *How it is handled:* The schema enforces `trim: true` on all text and identity fields, stripping surrounding whitespace before regex validation and index insertion.
4. **Redundant Standalone Indexes (Index Prefix Rule):**
   - *What happens:* Creating standalone indexes on fields that already serve as the leading prefix in compound indexes (e.g. indexing `{ isin: 1 }` separately when `{ isin: 1, scoreCategory: 1 }` already exists) wastes valuable RAM.
   - *How it is handled:* We rely on MongoDB's Index Prefix Rule, allowing the compound index to serve single-field queries on the leading prefix while eliminating redundant B-Trees from memory.

