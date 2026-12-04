### 1. End-to-End Flow (Manual RM Flow & Agentic AI Flow)

#### Unified Lifecycle Flow Diagram

```mermaid
flowchart TD
    START[Advisor opens Advisory Tab for a Client] --> CHOICE{"How to Create Proposal?"}

    %% Manual Flow
    CHOICE -- "Manual Flow" --> CLICK_MANUAL["Advisor clicks 'Create Recommendation'"]
    CLICK_MANUAL --> DRAWER_EMPTY["Opens empty ProposalDrawer"]
    DRAWER_EMPTY --> DRAWER_REVIEW

    %% AI Agent Flow
    CHOICE -- "AI Flow" --> CLICK_AI["Advisor clicks 'Perform with AI'"]
    CLICK_AI --> CALL_AGENT["POST /api/v1/agent/run"]
    CALL_AGENT --> AI_LOOP["Autonomous Agent runs 5 Tools<br/>(Reads KYC, Risk Score, SELL Holdings & Factsheets)"]
    AI_LOOP --> DRAWER_PREFILLED["Opens ProposalDrawer<br/>pre-filled with AI recommendations"]
    DRAWER_PREFILLED --> DRAWER_REVIEW

    %% Touchpoint 1: Shared Review in ProposalDrawer
    DRAWER_REVIEW["Touchpoint 1 (Drafting Review in ProposalDrawer):<br/>RM reviews and adjusts proposed allocations<br/>(Verifies ₹ amounts, adds/removes funds & checks budget match)"]
    DRAWER_REVIEW --> SUBMIT_PROPOSAL["Advisor clicks 'Stage Proposal'"]

    SUBMIT_PROPOSAL --> MW["Middlewares: Auth, RBAC & Idempotency"]
    MW --> CTRL_VAL["portfolioController.createRecommendation<br/>Validates clientId, flowType & funds array"]
    CTRL_VAL --> GATES["portfolioReviewService: 3 SEBI Compliance Gates<br/>1. Risk Assessment Completed?<br/>2. Only SELL holdings replaced?<br/>3. All funds active & approved?"]

    GATES --> SAVE_DB[("MongoDB: PortfolioRecommendation created<br/>Status: 'SAVED' (Unapproved Draft)")]
    SAVE_DB --> CARD["Frontend renders Active Recommendation Card<br/>Status Badge: Unapproved Draft (Pending RM Sign-Off)"]

    %% Touchpoint 2: Final Sign-off & PDF Compilation (Sequential)
    CARD --> DETAIL_DRAWER["Touchpoint 2 (Final Sign-Off): Advisor clicks 'Review & Generate PDF'<br/>(Opens ProposalDetailDrawer)"]
    DETAIL_DRAWER --> DIFF["Inspect Diff Modal:<br/>Checks side-by-side asset class shift & expense ratio savings"]
    DIFF --> GEN_BTN["Advisor clicks 'Generate Proposal Document'"]

    GEN_BTN --> CAS_LOCK["POST /:id/generate-pdf<br/>Atomic CAS Lock sets status: 'GENERATING'"]
    CAS_LOCK --> WORKER["Background Worker compiles PDF & uploads to S3"]
    WORKER --> S3_DONE[("MongoDB status updated to 'PDF_GENERATED'<br/>Stores documentS3Key")]
    S3_DONE --> POLL["Frontend polls every 2.5s until PDF_GENERATED"]
    POLL --> DOWNLOAD_READY["Card updates to 'Approved • PDF Ready'<br/>Enables S3 Direct Download"]
```

---

#### The Two-Touchpoint Review Architecture ("Why the RM Reviews Twice")

In an interview, if asked: *"Does the advisor review the recommendation once or twice?"*  
The answer is: **The advisor has two distinct touchpoints serving two completely different purposes:**

1. **Touchpoint 1: Form-Level Drafting Review ([`ProposalDrawer.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/portfolio-reviews/ProposalDrawer/ProposalDrawer.tsx)):**
   - *What happens:* In the manual flow, the drawer is blank; in the AI flow, the AI pre-populates candidate funds and amounts. In both flows, the advisor first selects the strategy flow (`REPLACE_FUNDS` vs `NEW_PORTFOLIO`), reviews the raw fund rows, adjusts ₹ numbers, and ensures allocations match the investable budget.
   - *Action:* The RM clicks **"Stage Proposal"**.
   - *Outcome:* The backend validates the 3 SEBI gates and saves an **unapproved draft** in MongoDB with `status: 'SAVED'`. **Notice:** At this moment, *no PDF has been generated yet*.

```text
┌────────────────────────────────────────────────────────────────────────┐
│  ProposalDrawer (Touchpoint 1: Staging & Drafting)                     │
│                                                                        │
│  1. Select Advisory Strategy Flow                                      │
│  ┌───────────────────────────────┐  ┌───────────────────────────────┐  │
│  │ [x] Replace Funds             │  │ [ ] New Portfolio             │  │
│  │ Reallocate capital by         │  │ Allocate fresh investment     │  │
│  │ liquidating underperforming   │  │ capital into a newly tailored │  │
│  │ holdings marked SELL.         │  │ fund basket.                  │  │
│  └───────────────────────────────┘  └───────────────────────────────┘  │
│                                                                        │
│  2. Proposed Fund Allocations                                          │
│     (If 'Replace Funds': shows 'Replaces Holding' dropdown)            │
│     (If 'New Portfolio': hides replacement dropdown for fresh capital) │
│                                                                        │
│  [ Stage Proposal ]                                                    │
└────────────────────────────────────────────────────────────────────────┘
```

2. **Touchpoint 2: Document-Level Fiduciary Sign-Off ([`ProposalDetailDrawer.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/portfolio-reviews/ProposalDetailDrawer/ProposalDetailDrawer.tsx)):**
   - *What happens:* The proposal is now saved in the database. The advisor opens the **Allocation Diff Modal** to inspect the high-level portfolio impact (e.g., Equity dropped from 80% to 60%, fees dropped by 0.4%).
   - *Action:* Once satisfied with the macro impact, the RM clicks **"Generate Proposal Document"**.
   - *Outcome:* The backend applies an atomic CAS lock (`status: 'GENERATING'`), compiles the legal PDF with SEBI disclosures and charts, uploads it to AWS S3, and updates status to `PDF_GENERATED`.

##### Visual Navigation Layout (Touchpoint 2 & Diff Modal)

```text
┌────────────────────────────────────────────────────────┐
│  ProposalDetailDrawer (Slide-over panel from the right) │
│                                                        │
│  • Proposal #A8B2C3 (Status: Draft Proposal)           │
│  • Proposed Fund Allocations:                          │
│     - Parag Parikh Flexi Cap: ₹50,000                  │
│     - Mirae Asset Large Cap:  ₹50,000                  │
│  • Total Recommended Capital: ₹1,00,000                │
│                                                        │
│  ────────────────────────────────────────────────────  │
│  Official Recommendation Document                      │
│                                                        │
│  [ Compare Portfolio Diff ]  [ Generate Proposal PDF ] │
└───────────────────────┬────────────────────────────────┘
                        │ (Advisor clicks this button)
                        ▼
┌────────────────────────────────────────────────────────┐
│  RecommendationDiffModal (Dialog Pop-up Window)        │
│                                                        │
│  Side-by-Side Comparison:                              │
│   Old Holding (SELL)         -> New Proposed Scheme    │
│   Axis Long Term (₹50,000)   -> Parag Parikh (₹50,000) │
│                                                        │
│  Net Cash Delta: ₹0                                    │
│                                                        │
│  [ Close (X) ]                                         │
└───────────────────────┬────────────────────────────────┘
                        │ (Advisor closes dialog)
                        ▼
Back in ProposalDetailDrawer -> Clicks [ Generate Proposal PDF ]!
```

> [!NOTE]
> **Why not do it all in one click?**
> 1. *Separation of Concerns:* Drafting a proposal is an active form-editing task; compiling a legal client proposal is a formal fiduciary sign-off.
> 2. *Macro Diff Inspection:* An advisor cannot easily visualize high-level asset class shifts while typing numbers into raw input boxes. Saving the draft first lets the advisor compare visual charts before locking the plan.
> 3. *Heavy Background Job:* PDF rendering, chart generation, and S3 uploads take 2–5 seconds. Staging the draft ensures you never tie synchronous database saves to third-party file workers.

---

#### Flow Comparison: Manual vs. Agentic AI

| Feature / Step | Manual RM Flow | Agentic AI Flow ("Perform with AI") |
| :--- | :--- | :--- |
| **Trigger Action** | Clicks "Create Recommendation" button | Clicks "Perform with AI" button |
| **API Endpoint** | `POST /portfolio-recommendations` | `POST /agent/run` $\rightarrow$ then `POST /portfolio-recommendations` |
| **Research & Fund Discovery** | RM manually checks holdings, calculates exit amounts, and browses mutual funds | Autonomous AI coordinates 5 tools in backend to analyze holdings, calculate budget, and find matching funds |
| **UI Presentation** | Opens empty `ProposalDrawer` | Opens the **exact same `ProposalDrawer` pre-filled** with AI recommendations |
| **Human Sign-Off** | RM inputs amounts and submits | RM reviews, edits allocations if needed, and approves |
| **Staged Status** | Stored in MongoDB with status `SAVED` | Stored in MongoDB with status `SAVED` |
| **PDF Generation** | RM clicks "Generate PDF" after review | RM clicks "Generate PDF" after review |

> [!NOTE]
> **Key Architecture Insight:** The AI Copilot does **not** bypass the advisor. It acts as an automated research assistant that pre-fills the exact same proposal staging drawer for human fiduciary sign-off. Detailed internal mechanics of the AI agent (LangGraph state machine, tool execution loop, and reasoning nodes) are documented in [`docs/mern/Agentic_AI.md`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/Agentic_AI.md).

---

### 2. Frontend Flow

#### Component Design
The advisory rebalancing module is organized into four main components inside `frontend/src/modules/portfolio-reviews/`:

1. **`AdvisoryTab.tsx` (Parent View & Active Proposal Card):**
   - Renders the primary **Latest Active Proposal Card** (`latestProposal = proposals[0]`).
   - Displays proposal status badge: `Unapproved Draft` (`SAVED`), `Generating...` (`GENERATING`), or `Approved • PDF Ready` (`PDF_GENERATED`).
   - Shows key metrics: total proposed investment amount, strategy flow type (`REPLACE_FUNDS` vs `NEW_PORTFOLIO`), and fund allocation breakdown.
   - Provides an optional collapsible accordion ("View Previous Proposals") to review older historical proposals.
2. **`ProposalDrawer.tsx` (Shared Staging Drawer):**
   - The single drawer used by **both** manual and AI flows.
   - Flow type selector: `REPLACE_FUNDS` (replaces underperforming SELL funds) vs `NEW_PORTFOLIO` (fresh capital investment).
   - Dynamic fund rows: allows adding approved mutual funds from `EligibleFund` catalog, entering investment amounts, and linking to replaced holdings.
   - Auto-calculates total allocated amount vs total investable budget.
3. **`ProposalDetailDrawer.tsx` (Review & PDF Finalization Drawer):**
   - Displays full line-by-line proposal breakdown and replaced holding mappings.
   - Hosts the primary "Generate Proposal Document" action button.
   - Shows live progress spinner during PDF compilation and activates the S3 download button once ready.
4. **`RecommendationDiffModal.tsx` (Side-by-Side Allocation Diff Modal):**
   - Visual comparison dialog comparing:
     - Current vs Proposed Asset Allocation percentages (Equity, Debt, Hybrid).
     - Weighted average expense ratio savings.
     - Risk category suitability match.

---

#### State Management
- **`proposals` List & `latestProposal` Focus:**
  - `const latestProposal = proposals[0]`: UI prioritizes the latest active recommendation card, avoiding cluttered multi-row tables.
- **AI Staging Pre-population (`agentResult`):**
  - When the AI finishes, `setAgentResult(result)` passes proposed allocations directly into `ProposalDrawer` as initial state.
- **Live Status Polling (`useGetRecommendationsByClientQuery`):**
  - When `latestProposal.status === 'GENERATING'`, the query refetches every 2.5 seconds until the status transitions to `PDF_GENERATED` or `PDF_FAILED`.
- **RTK Query Cache Tags:**
  - `providesTags: ['PortfolioRecommendation']` on GET queries.
  - `invalidatesTags: ['PortfolioRecommendation']` on create and PDF trigger mutations, auto-updating the UI.

---

#### API Calls (RTK Query Hooks)
1. **`useGetRecommendationsByClientQuery(clientId)`:** Loads all proposals for the client (`GET /portfolio-recommendations?clientId=...`).
2. **`useCreateRecommendationMutation()`:** Dispatches `POST /portfolio-recommendations` to stage a draft proposal.
3. **`useRunAgentMutation()`:** Dispatches `POST /agent/run` with `{ clientId, portfolioReviewId, flowType, agentMode }` to run the autonomous AI rebalancing agent.
4. **`useTriggerPdfGenerationMutation()`:** Dispatches `POST /portfolio-recommendations/:id/generate-pdf` to begin background PDF compilation.
5. **`useGetRecommendationDownloadUrlQuery(id)`:** Fetches a fresh 15-minute S3 pre-signed download URL on-demand.

---

#### Loading and Error State Handling
- **AI Execution Spinner:** While the AI runs (`isRunningAgent`), the "Perform with AI" button displays a live spinner and is disabled.
- **PDF Background Compilation:** When status is `GENERATING`, the card displays a pulsing badge and spinner. The generate button is disabled to prevent duplicate generation jobs.
- **Form Allocation Guard:** If the sum of proposed fund amounts does not match the investable budget in `ProposalDrawer`, warning banners prevent accidental submission.

---

### 3. Backend Flow

#### Middleware
All recommendation routes pass through three standard middlewares:
1. **`authenticate` (`authMiddleware.ts`):** Verifies the JWT Bearer token and extracts advisor user ID and assigned role.
2. **`requirePermission(...)` (`authMiddleware.ts`):** Fine-grained RBAC permission check:
   - `portfolioreview:read` for viewing proposals, diffs, and downloading documents.
   - `portfolioreview:create` for creating proposals and running the AI agent.
   - `portfolioreview:update` for triggering PDF generation.
3. **`idempotencyMiddleware()` (`idempotencyMiddleware.ts`):** Attached to `POST /portfolio-recommendations` and `POST /:id/generate-pdf` to prevent duplicate writes on network retries.

---

#### Controller Validations (`portfolioController.ts`)
The controller enforces strict request validations before calling the service:

1. **`createRecommendation`:**
   - **Validation 1:** Checks `clientId` exists in `req.body` (throws `AppError('Client ID is required', 400)`).
   - **Validation 2:** Checks `flowType` is valid (`REPLACE_FUNDS` or `NEW_PORTFOLIO`). Throws 400 if invalid.
   - **Validation 3:** Checks `funds` is a non-empty array (`funds.length > 0`). Throws 400 if missing.
2. **`triggerPdfGeneration`:**
   - Checks `id` exists in URL parameters (throws `AppError('Recommendation ID is required', 400)`).
3. **`getRecommendationsByClient`:**
   - Checks `clientId` query parameter is present (throws `AppError('Query parameter clientId is required', 400)`).

---

#### Service Logic & The 3 SEBI Advisory Compliance Gates
Implemented in [`portfolioReviewService.ts#createRecommendation`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/portfolioReviewService.ts#L304-L400):

1. **Gate 1: Mandatory Investor Risk Suitability:**
   - Queries `RiskAssessment.findOne({ client: request.clientId, status: AssessmentStatus.COMPLETED })`.
   - If no completed assessment exists, recommendation creation is immediately blocked with `400 Bad Request` (*"Client must complete a risk assessment before receiving recommendations"*).
2. **Gate 2: Rebalancing Flow Integrity:**
   - **If `REPLACE_FUNDS`:**
     - Requires a valid `portfolioReviewId` belonging to that client.
     - For every holding linked in `replacesEntryId`, verifies that the holding in `PortfolioReview.entries` is explicitly flagged with `action: 'SELL'`.
     - If an advisor attempts to replace a holding marked `HOLD`, throws `400 Bad Request` (*"Holding is marked HOLD - only SELL holdings can be replaced"*).
   - **If `NEW_PORTFOLIO`:**
     - Explicitly forbids `replacesEntryId`. Throws `400 Bad Request` if provided.
3. **Gate 3: Approved Scheme Verification:**
   - Verifies that every proposed fund ID exists and is active (`isActive: true`) in the master `EligibleFund` catalog. Throws `404 Not Found` if an unauthorized fund is passed.

---

#### Atomic CAS Lock for Background PDF Generation
Implemented in [`portfolioReviewService.ts#triggerPdfGeneration`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/portfolioreview/services/portfolioReviewService.ts#L424-L460):
- Uses an atomic **Compare-And-Swap (CAS)** query:
  ```typescript
  const lockedRecommendation = await PortfolioRecommendation.findOneAndUpdate(
    {
      _id: recObjectId,
      status: { $nin: [RecommendationStatus.GENERATING, RecommendationStatus.PDF_GENERATED] },
    },
    { $set: { status: RecommendationStatus.GENERATING } },
    { new: true }
  );
  ```
- If status is already `GENERATING` or `PDF_GENERATED`, the query matches nothing (`null`). This ensures only **one background PDF worker** is ever spawned, preventing race conditions and duplicate S3 uploads.

---

#### Trade-offs & Interview Defense
These trade-offs directly mirror Section 7, Section 9, and Section 10.3.4 of [`Interview_Prepations_NodeJs.md`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/Interview_Prepations_NodeJs.md):

##### Why This? (Architectural Choices)

1. **Staged Draft (`SAVED`) vs. Instant PDF Generation:**
   - *Choice:* Both manual and AI flows save as an unapproved draft (`status: 'SAVED'`) first; PDF generation is a separate step.
   - *Defense:* Financial regulations require fiduciary human-in-the-loop oversight. Staging the proposal allows the advisor to review allocations, check diffs in [`RecommendationDiffModal.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/portfolio-review/modals/RecommendationDiffModal.tsx), and adjust numbers before generating the legally binding client PDF.
2. **Atomic CAS Lock vs. Distributed Message Queues (PDF Compilation):**
   - *Choice:* Single-query atomic CAS lock (`findOneAndUpdate` with `$nin`) triggering an asynchronous worker.
   - *Defense:* Avoids the operational overhead of running Redis/RabbitMQ while strictly guaranteeing that double-clicks on "Generate PDF" never run duplicate PDF jobs or corrupt S3 keys.
3. **Pre-signed S3 URLs vs. Public Buckets or Streaming Files Through Node.js:**
   - *Choice:* Generate 15-minute temporary download URLs on demand; store only the permanent S3 key in MongoDB.
   - *Defense:* eCAS statements contain complete personal financial histories (demat accounts, folio numbers, bank accounts, PAN). Storing them in a 100% private S3 bucket and issuing 15-minute signed URLs ensures links cannot be reused if leaked. Furthermore, having the browser download directly from S3 eliminates Node.js event-loop memory congestion from streaming 15MB PDF files through backend RAM.
4. **Enforcing `action === SELL` in Backend Code Rather Than Trusting Frontend State:**
   - *Choice:* Server-side validation loop checking `entry.action === EntryAction.SELL` for every `replacesEntryId`.
   - *Defense:* If an advisor's UI has a stale cache or an API call is manipulated, sending a holding marked `action: 'HOLD'` to be replaced could liquidate a client's highest-performing fund. The backend verifies every single `replacesEntryId` against the review entries, immediately throwing HTTP 400 if `entry.action !== EntryAction.SELL`.
5. **Fail-Fast on Mandatory Risk Assessment Gate at the Service Level:**
   - *Choice:* First line of execution in `createRecommendation()` queries `RiskAssessment.findOne({ client, status: 'COMPLETED' })`.
   - *Defense:* Under SEBI (Investment Advisers) Regulations, recommending mutual funds to an unassessed client carries severe regulatory penalties and license revocation. Enforcing this at the service layer guarantees that no controller, agent tool, or batch script can ever bypass SEBI risk suitability rules.

##### What If It Breaks? (Edge Cases & Failure Handling)

1. **S3 or LocalStack Unreachable on Server Boot:**
   - *What happens:* The server boots up before the AWS S3 endpoint or LocalStack Docker container is fully ready.
   - *How it is handled:* `ensureBucketExists()` catches the connection error and logs a warning with the configured endpoint instead of crashing the Node.js process, allowing the app to start while retry wrappers (`withRetryAndBackoff`) protect subsequent upload requests.
2. **Replaced Entry Belongs to a Different Review Session:**
   - *What happens:* An advisor accidentally submits a holding ID from a previous year's review or another client's portfolio.
   - *How it is handled:* The service searches for `item.replacesEntryId` strictly inside `review.entries`. If not found, it immediately throws `AppError(404, 'Holding does not belong to review')`.
3. **Empty S3 Key Passed to Pre-signed URL Generator:**
   - *What happens:* A review record exists without an uploaded PDF file key (`ecasFileKey = ''`).
   - *How it is handled:* `getPresignedDownloadUrl()` validates `!key || key.trim().length === 0`, logs a warning, and returns an empty string `''` rather than sending a broken request to AWS S3.
4. **Advisor Double-Clicks "Generate PDF":**
   - *What happens:* Advisor rapidly clicks the generate button multiple times.
   - *How it is handled:* The atomic query `{ _id: recId, status: { $nin: ['GENERATING', 'PDF_GENERATED'] } }` updates the document to `GENERATING` for the first click and spawns `generatePdfAsync`. The second click matches zero documents, skips spawning a worker, and safely returns the existing in-flight state.


---

### 4. Schema
The database schemas for this feature are documented in [docs/mern/MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md):
- **`PortfolioRecommendation` & `funds` subdocuments:** [Section C.7 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#7-portfoliorecommendation-collection-portfoliorecommendations)
- **`PortfolioReview` & embedded `entries`:** [Section C.5 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#5-portfolioreview-collection-portfolioreviews)
- **`EligibleFund` Catalog:** [Section C.6 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#6-eligiblefund-collection-eligiblefunds)

---

### 5. Unit Tests (Most Important Tests)

Located in [`backend-nodejs/tests/unit/portfolioReviewService.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/portfolioReviewService.test.ts):

#### Test 1: Mandatory Risk Assessment Compliance Gate (`createRecommendation`)
* **Checks regulatory rule:** Rejects proposal creation with `400 Bad Request` if the client does not have a completed risk assessment on record.
* **Why it matters:** Enforces SEBI investor suitability compliance before any financial recommendation can be drafted.

#### Test 2: Rebalancing Flow Integrity (`createRecommendation`)
* **Checks HOLD vs. SELL rule:** Rejects replacing any holding marked `HOLD` in the `REPLACE_FUNDS` flow (only `SELL` holdings can be liquidated).
* **Why it matters:** Prevents advisors or AI algorithms from accidentally liquidating performing portfolio assets.

#### Test 3: Atomic CAS Lock for Background PDF Worker (`triggerPdfGeneration`)
* **Checks double-clicking:** Uses an atomic query to set status to `GENERATING` in one database step, ensuring duplicate clicks skip spawning a second PDF worker.
* **Why it matters:** Protects server CPU and prevents race conditions during file generation.
