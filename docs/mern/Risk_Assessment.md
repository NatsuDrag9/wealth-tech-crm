### 1. End-to-End Flow Diagram (Frontend to Backend)

```mermaid
flowchart TD
    subgraph Frontend ["1. Frontend UI Layer (RiskAppetite.tsx)"]
        SELECT["1. Advisor selects Client in Dropdown"]
        CHECK_RES{"Has Certified Assessment?"}
        
        %% State A: Certified Completed Profile
        RESULTS["AssessmentResultsCard: Category Badge & Total Score"]
        CTA_PORTFOLIO["Proceed to Portfolio Review"]
        RETAKE_BTN["Action: Retake Assessment"]
        
        %% State B: No Assessment on Record
        START_PROMPT["Start Assessment Card"]
        START_BTN["Action: Click Start Assessment"]

        %% State C: Interactive Assessment Wizard
        WIZARD["AssessmentWizard: Questionnaire & Progress Bar"]
        CLICK_OPT["2. Advisor clicks Option Card (Auto-Saves)"]
        OPT_STATE["Optimistic local state update"]
        FINALIZE_BTN["3. Advisor clicks Finalize Assessment"]
    end

    subgraph MiddlewareLayer ["2. Middleware Layer"]
        MW_AUTH["authenticate: Validates JWT access token"]
        MW_PERM["requirePermission: Checks RBAC action rights"]
        MW_IDEMP["idempotencyMiddleware: Request deduplication"]
    end

    subgraph ControllerLayer ["3. Controller Layer"]
        VAL_CHECK["riskController.getLatestCompletedAssessment"]
        VAL_START["riskController.startAssessment"]
        VAL_SUBMIT["riskController.submitAnswer"]
        VAL_COMPLETE["riskController.completeAssessment"]
    end

    subgraph ServiceLayer ["4. Service Layer"]
        SVC_CHECK["RiskService.getLatestCompletedAssessment"]
        SVC_START["RiskService.startOrResumeAssessment"]
        SVC_SUBMIT["RiskService.submitAnswer"]
        SVC_COMPLETE["RiskService.completeAssessment"]
    end

    subgraph DBLayer ["5. MongoDB Atlas (Database Layer)"]
        DB_QUERY[("Query latest completed assessment")]
        DB_UPSERT[("Atomic Upsert: findOneAndUpdate with setOnInsert")]
        DB_UPDATE[("Atomic Positional Update: set answers selectedOption & points")]
        DB_CAS[("Atomic CAS: findOneAndUpdate to COMPLETED with totalScore")]
    end

    %% Downward API request pipelines from UI into Backend
    SELECT --> MW_AUTH
    START_BTN --> MW_AUTH
    RETAKE_BTN --> MW_AUTH
    OPT_STATE --> MW_AUTH
    FINALIZE_BTN --> MW_AUTH

    MW_AUTH --> MW_PERM
    MW_PERM --> MW_IDEMP

    MW_PERM --> VAL_CHECK
    MW_IDEMP --> VAL_START
    MW_PERM --> VAL_SUBMIT
    MW_IDEMP --> VAL_COMPLETE

    VAL_CHECK --> SVC_CHECK --> DB_QUERY
    VAL_START --> SVC_START --> DB_UPSERT
    VAL_SUBMIT --> SVC_SUBMIT --> DB_UPDATE
    VAL_COMPLETE --> SVC_COMPLETE --> DB_CAS

    %% Unified UI lifecycle transitions inside Frontend
    SELECT --> CHECK_RES
    CHECK_RES -- "Yes: Completed" --> RESULTS
    RESULTS --> CTA_PORTFOLIO
    RESULTS --> RETAKE_BTN --> WIZARD

    CHECK_RES -- "No: Not Completed" --> START_PROMPT
    START_PROMPT --> START_BTN --> WIZARD

    WIZARD --> CLICK_OPT --> OPT_STATE
    WIZARD --> FINALIZE_BTN --> RESULTS
```

---

### 2. Frontend Flow

#### Component Design
The Risk Assessment module is organized into three components:

1. **`RiskAppetite.tsx` (Parent Container / Module Page):**
   - Displays client selector dropdown with PAN search.
   - Manages high-level view state:
     - Shows empty placeholder if no client is selected.
     - Shows `AssessmentWizard` if an assessment is active or being retaken.
     - Shows `AssessmentResultsCard` if the client already has a certified `COMPLETED` assessment.
     - Shows "Start Assessment" prompt if no assessment exists for this client.

2. **`AssessmentWizard.tsx` (Questionnaire Step-by-Step Wizard):**
   - Renders one question at a time sorted by `displayOrder`.
   - Displays top progress bar (`Math.round(((currentIndex + 1) / totalQuestions) * 100)`).
   - Renders interactive radio option cards.
   - Provides "Previous" and "Next" navigation controls.
   - Shows "Finalize Assessment" button on the final question once all questions are answered.

3. **`AssessmentResultsCard.tsx` (Certified Result View):**
   - Displays the certified risk category badge: `Very Conservative`, `Conservative`, `Moderate`, `Aggressive`, or `Very Aggressive`.
   - Shows total score, score range, certified date, and regulatory investment philosophy text.
   - **Primary Action:** "Proceed to Portfolio Review" button (`navigate('/portfolio-reviews?clientId=...')`), linking directly to the next advisory workflow step.
   - **Secondary Action:** "Retake Assessment" button to re-evaluate the client's risk tolerance.

---

#### State Management
- **URL Search Parameters (`useSearchParams`):**
  - Keeps `?clientId=...` in the browser address bar.
  - Allows advisors to bookmark, refresh, or share the direct link to a client's risk profile without losing state.
- **Local Optimistic State (`answers` Map in `AssessmentWizard`):**
  - Stored as a plain JavaScript object: `{ [questionId]: optionId }`.
  - When the advisor clicks an option, local state updates immediately so the UI responds with zero lag, while the HTTP call saves in the background.
- **RTK Query Cache (`riskAppetiteApi.ts`):**
  - Caches the question bank (`getRiskQuestions`) and latest client result (`getLatestAssessment`).
  - Uses tag invalidation (`providesTags: ['RiskAssessment']` and `invalidatesTags: ['RiskAssessment']`) so starting or completing an assessment automatically refreshes client data across the CRM.

---

#### API Calls (RTK Query Hooks)
1. **`useGetClientsQuery({ pageSize: 100 })`:** Loads the client list for the selector bar.
2. **`useGetLatestAssessmentQuery(selectedClientId)`:** Fetches the client's latest completed assessment. Skipped while an active questionnaire is open.
3. **`useStartAssessmentMutation()`:** Calls `POST /risk-assessments/start-assessment` with `{ clientId }`. Fetches an existing `IN_PROGRESS` draft or creates a new one.
4. **`useGetRiskQuestionsQuery()`:** Fetches all questions and options from the question bank.
5. **`useSubmitAnswerMutation()`:** Calls `POST /risk-assessments/:raId/submit-answer` on every option click with `{ questionId, optionId }`.
6. **`useCompleteAssessmentMutation()`:** Calls `POST /risk-assessments/:raId/complete-assessment` with `{ raId }` (no body) when the advisor clicks Finalize.

---

#### Loading and Error State Handling
- **Loading States:**
  - Dropdown displays loading state while client records are fetched.
  - Parent page displays `"Loading client risk profile..."` while querying latest assessment status.
  - "Start Assessment" and "Finalize Assessment" buttons show a loading spinner and are disabled (`isLoading={isStarting || isCompleting}`) to prevent duplicate clicks.
- **Error Handling:**
  - **Auto-Save Resilience:** If an individual answer auto-save fails due to network drops, the `catch` block catches the error cleanly. The chosen answer stays in React local state so the advisor can continue without interruption.
  - **Completion Guard:** If the advisor attempts to complete the assessment with unanswered questions, the backend returns `400 Bad Request`, and the wizard remains open so the advisor can finish missing items.

---

#### Start & Resume Assessment Flow (Frontend)
1. **Initiation:** The advisor clicks "Start Risk Assessment" (if the client has no assessment on record) or "Retake Assessment" (to re-evaluate an existing certified profile).
2. **Statuses Handled in Frontend State Machine:**
   - **`No Record` (null / 404):** Shows the initial "Start Assessment Card" explaining the SEBI compliance mandate.
   - **`IN_PROGRESS`:** Active questionnaire draft. Received when calling `startAssessment`. Mounts `<AssessmentWizard />` to display the step-by-step questions and progress bar.
   - **`COMPLETED`:** Certified regulatory profile. Received when calling `getLatestAssessment`. Mounts `<AssessmentResultsCard />` displaying the certified score and risk badge.
3. **Mutation Dispatch:** Dispatches `startAssessment({ clientId: selectedClientId })`.
4. **Response Handling:** The backend returns `{ id, clientId, status: 'IN_PROGRESS', answers: [...] }`.
   - If starting fresh, `answers` is empty `[]`.
   - If resuming an unfinished session, `answers` contains all previously saved `{ questionId, optionId }` entries.
5. **Draft Pre-filling:** `RiskAppetite.tsx` mounts `<AssessmentWizard initialAnswers={activeAssessment.answers} ... />`. The wizard initializes its local state from these answers:
   ```typescript
   const [answers, setAnswers] = useState<Record<string, string>>(() => (
     Object.fromEntries(
       initialAnswers.map((ans) => [String(ans.questionId), String(ans.optionId)]),
     )
   ));
   ```
6. **Immediate UI Restoration:** The wizard opens with previously answered radio buttons already selected and the progress bar reflecting completed questions. The advisor smoothly continues without re-answering earlier questions.

---

#### Additional UX Details
- **Zero Data Loss on Tab Close:** Because each option click auto-saves to MongoDB, an advisor can close the browser or lose internet, and resuming the assessment brings back all previously selected answers.
- **Tamper-Proof UI:** No point values or scoring calculations exist in frontend code; the UI displays only question text, rationale notes, and option letters.

---

### 3. Backend Flow

#### Middleware
All risk assessment endpoints pass through three backend middlewares:
1. **`authenticate` (`authMiddleware.ts`):** Validates the JWT Bearer access token from the `Authorization` header, decodes the staff user ID and role, and attaches it to `req.user`.
2. **`requirePermission(...)` (`authMiddleware.ts`):** Fine-grained RBAC permission check:
   - `riskappetite:read` for fetching questions and results.
   - `riskappetite:create` for starting a new assessment.
   - `riskappetite:update` for submitting answers and completing an assessment.
3. **`idempotencyMiddleware()` (`idempotencyMiddleware.ts`):**
   - Attached to mutating lifecycle endpoints: `POST /start-assessment` and `POST /complete-assessment`.
   - Prevents duplicate assessment creation or double-scoring if a network retry or rapid button click replays the request.
   - *Note:* Excluded from the submit-answer API call on option select to keep it lightweight.

---

#### Controller (`riskController.ts`) & Request Validations
The controller layer wraps every handler in `asyncHandler` and performs strict input checks before passing data to the service:

1. **`startAssessment`:**
   - **Validation:** Checks that `clientId` exists in `req.body`. If missing, logs a warning with client IP and throws `AppError('Client ID is required', 400)`.
   - Calls `riskService.startOrResumeAssessment(clientId)`. Returns HTTP 201 with assessment ID and draft answers.
2. **`submitAnswer`:**
   - **Validation:** Checks that `raId` exists in URL parameters. If missing, throws `AppError('Assessment ID is required', 400)`.
   - **Validation:** Checks that both `questionId` and `optionId` exist in `req.body`. If either is missing, logs warning and throws `AppError('Both questionId and optionId are required', 400)`.
   - Calls `riskService.submitAnswer(raId, { questionId, optionId })`. Returns HTTP 200 `{ message: "Answer saved successfully" }`.
3. **`completeAssessment`:**
   - **Validation:** Checks that `raId` exists in URL parameters. If missing, throws `AppError('Assessment ID is required', 400)`.
   - Calls `riskService.completeAssessment(raId)`. Returns HTTP 200 with final category, score, and certification timestamp.
4. **`getLatestCompletedAssessment`:**
   - **Validation:** Checks that `clientId` exists in URL parameters. If missing, throws `AppError('Client ID is required', 400)`.
   - Calls `riskService.getLatestCompletedAssessment(clientId)`. Returns HTTP 200 with the active certified profile.

---

#### Start & Resume Assessment Flow (Backend Atomic Upsert & Race-Condition Defense)
1. **Endpoint & Middlewares:** `POST /risk-assessments/start-assessment` passes through `authenticate`, `requirePermission('riskappetite:create')`, and `idempotencyMiddleware()`.
2. **Controller Validation:** Verifies `clientId` is present in `req.body` (throws `AppError('Client ID is required', 400)` if missing).
3. **Client Verification:** `RiskService` verifies that the client exists in MongoDB (throws `AppError('Client not found', 404)` if missing).
4. **Assessment Statuses Managed in this Flow:**
   - **`AssessmentStatus.IN_PROGRESS` (`"IN_PROGRESS"`):**
     - Represents an editable, unfinished assessment draft.
     - Targeted by the atomic query `{ client, status: AssessmentStatus.IN_PROGRESS }`.
     - If an `IN_PROGRESS` draft already exists, MongoDB returns it so the advisor can resume.
     - If no active draft exists, MongoDB atomically creates a new draft document initialized with `status: "IN_PROGRESS"` and empty answers `[]`.
   - **`AssessmentStatus.COMPLETED` (`"COMPLETED"`):**
     - Represents a sealed, legally certified risk profile with a calculated score.
     - Explicitly excluded from the `startAssessment` query filter.
     - Existing `COMPLETED` records are **never overwritten or mutated**.
     - When an advisor clicks "Retake Assessment", `startAssessment` creates a *brand-new* `IN_PROGRESS` record while preserving all prior `COMPLETED` assessments for regulatory compliance and audit history.
5. **Atomic Upsert Query:**
   ```typescript
   const assessment = await RiskAssessment.findOneAndUpdate(
     {
       client: clientObjectId,
       status: AssessmentStatus.IN_PROGRESS,
     },
     {
       $setOnInsert: {
         client: clientObjectId,
         status: AssessmentStatus.IN_PROGRESS,
         answers: [],
       },
     },
     {
       upsert: true,
       new: true,
       setDefaultsOnInsert: true,
     }
   );
   ```
6. **Why Atomic Upsert? (TOCTOU Race Condition Defense):**
   - *The Problem (Time-Of-Check to Time-Of-Use):* If an advisor rapidly double-clicks "Start Assessment", two HTTP requests arrive concurrently. If implemented as a separate `findOne()` followed by `create()`, both queries find `null` at the same time, and both create separate in-progress assessments for the same client.
   - *The Solution:* MongoDB's `findOneAndUpdate` with `upsert: true` and `$setOnInsert` executes as a single atomic operation in the WiredTiger engine. If an in-progress draft already exists, it is returned untouched. If not, a new draft is created. Concurrent calls always resolve to the exact same document.

---

#### Service (`RiskService.ts`)
1. **`startOrResumeAssessment(clientId)`:**
   - Validates that the client exists in `Client` collection (throws 404 if missing).
   - Executes an **atomic upsert** on `RiskAssessment` searching for `{ client, status: 'IN_PROGRESS' }`.
   - If an in-progress draft exists, it returns it; if not, it atomically creates a new record initialized with an empty `answers: []` array.
2. **`submitAnswer(raId, data)`:**
   - Checks assessment status; throws `409 Conflict` if the assessment is already `COMPLETED`.
   - Looks up `questionId` and `optionId` in `RiskQuestion` collection (throws 404 if invalid) to retrieve the genuine `points` value. (Anti-cheat: ignores points from the client).
   - Executes an **atomic positional update**:
     - If the question was already answered, updates `answers.$.selectedOption` and `answers.$.points`.
     - If the question was not answered yet, uses conditional `$push` to append the new answer.
3. **`completeAssessment(raId)`:**
   - Checks that all questions have been answered (`assessment.answers.length >= totalQuestions`); throws `400 Bad Request` if incomplete.
   - Sums all points: `answers.reduce((acc, ans) => acc + ans.points, 0)`.
   - Maps total points to an approved regulatory risk category:
     - 14–27: `CONSERVATIVE`
     - 28–49: `MODERATE`
     - 50–70: `AGGRESSIVE`
   - Executes an **atomic Compare-And-Swap (CAS)** update: updates only if `status === 'IN_PROGRESS'`, setting `status: 'COMPLETED'`, `totalScore`, `scoreCategory`, and `completedAt: new Date()`.

---

#### Database Calls
- **Atomic Upsert:**
  ```typescript
  RiskAssessment.findOneAndUpdate(
    { client: clientObjectId, status: AssessmentStatus.IN_PROGRESS },
    { $setOnInsert: { client: clientObjectId, status: AssessmentStatus.IN_PROGRESS, answers: [] } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  ```
- **Positional Element Update (`$`):**
  ```typescript
  RiskAssessment.updateOne(
    { _id: assessmentObjectId, status: AssessmentStatus.IN_PROGRESS, "answers.question": questionObjectId },
    { $set: { "answers.$.selectedOption": optionObjectId, "answers.$.points": option.points, "answers.$.answeredAt": new Date() } }
  );
  ```
- **Conditional Array Push (`$push` with `$ne`):**
  ```typescript
  RiskAssessment.updateOne(
    { _id: assessmentObjectId, status: AssessmentStatus.IN_PROGRESS, "answers.question": { $ne: questionObjectId } },
    { $push: { answers: { question: questionObjectId, selectedOption: optionObjectId, points: option.points, answeredAt: new Date() } } }
  );
  ```
- **Atomic Finalization (Compare-And-Swap):**
  ```typescript
  RiskAssessment.findOneAndUpdate(
    { _id: assessmentObjectId, status: AssessmentStatus.IN_PROGRESS },
    { $set: { status: AssessmentStatus.COMPLETED, totalScore, scoreCategory, completedAt: new Date() } },
    { new: true }
  );
  ```

---

#### Trade-offs & Interview Defense
These trade-offs directly mirror Section 8, Section 9, and Section 10.3.3 of [`Interview_Prepations_NodeJs.md`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/Interview_Prepations_NodeJs.md):

##### Why This? (Architectural Choices & Concurrency Design)

1. **Network Chatter vs. Session Resilience (Incremental Auto-Save):**
   - *Pushback:* *"Why make a network call on every option select instead of submitting the entire form once at the end?"*
   - *Trade-off:* Slightly more network requests vs. zero data loss.
   - *Defense:* A risk assessment often involves in-person or remote advisor-client meetings that can be interrupted (browser tab closed, network disconnection, client hesitation). Incremental per-option persistence guarantees that draft progress is never lost. Because the request body only sends IDs (`questionId`, `optionId`), each payload is minimal (~100 bytes), resulting in negligible database and network overhead.
2. **Server Computational Overhead vs. Regulatory Compliance (Scoring Gate):**
   - *Pushback:* *"Why calculate score and risk category on the backend instead of the frontend?"*
   - *Trade-off:* Server processing & DB point lookups vs. regulatory compliance and security.
   - *Defense:* In wealth management, risk category assignment is a SEBI regulatory mandate that legally dictates what mutual funds can be recommended to an investor. Computing scores on the client side would expose scoring formulas and point thresholds, allowing malicious actors to manipulate inputs or request payloads. Computing strictly server-side ensures auditability and regulatory compliance.
3. **Compound Index Design (`{ client: 1, status: 1, completedAt: -1 }` ESR Rule):**
   - *Pushback:* *"Why not just index `{ client: 1 }`?"*
   - *Trade-off:* Index storage overhead vs. query latency.
   - *Defense:* Downstream advisory services (like AI Copilot and portfolio review) constantly query `RiskAssessment.findOne({ client, status: 'COMPLETED' }).sort({ completedAt: -1 })`. By applying MongoDB's **Equality, Sort, Range (ESR)** indexing principle, both equality filters (`client`, `status`) and the descending sort (`completedAt: -1`) are resolved directly within the B-Tree index scan (`IXSCAN`). This avoids in-memory RAM sorting (`SORT`) and keeps compliance verification latency under 2 milliseconds.
4. **Atomic Upsert on Assessment Initialization (`$setOnInsert`):**
   - *Pushback:* *"Why not use `findOne` then `create` if not found?"*
   - *Trade-off:* Single atomic database command vs. check-then-act race conditions.
   - *Defense:* In a two-step `findOne` then `create`, an advisor double-clicking "Start Assessment" sends two concurrent HTTP requests. Both queries find `null` and both create new documents, resulting in duplicate active assessments for the same client. Using `findOneAndUpdate` with `upsert: true` and `$setOnInsert` executes atomically at the WiredTiger storage level, ensuring only one document is created.
5. **Atomic Positional Operator (`$set` with `answers.$.selectedOption`):**
   - *Pushback:* *"Why not load the document, update the array in JavaScript, and call `assessment.save()`?"*
   - *Trade-off:* Granular database operator vs. read-modify-write lost updates.
   - *Defense:* If an advisor answers questions rapidly, concurrent requests load the document in memory simultaneously. If Request A saves Q1 and Request B saves its stale array, Q1 is completely overwritten. Using MongoDB's positional operator `answers.$.selectedOption` performs the modification directly in the database without in-memory array manipulation.
6. **Atomic Compare-And-Swap (CAS) on Finalization:**
   - *Pushback:* *"Why not check status in an `if` condition before saving `COMPLETED`?"*
   - *Trade-off:* Atomic database conditional update vs. application-level state checks.
   - *Defense:* Checking `if (assessment.status === 'IN_PROGRESS')` in Node.js allows concurrent requests to both pass the check and trigger duplicate score calculations. Applying `findOneAndUpdate({ _id, status: IN_PROGRESS }, { $set: { status: COMPLETED, totalScore } })` acts as a document-level CAS lock. Exactly one request updates the record; any concurrent request matches zero documents and receives `409 Conflict`.

##### What If It Breaks? (Edge Cases & Failure Handling)

1. **Advisor Clicks Options in Rapid Succession (Fast Answering):**
   - *What happens:* Advisor rapidly clicks options across different questions before previous HTTP responses return.
   - *How it is handled:* The frontend updates local state optimistically, while the backend uses atomic positional `$set` for answered questions and conditional `$push` for new questions. Concurrent updates never overwrite adjacent answers.
2. **Advisor Attempts to Submit Answers to an Already Completed Assessment:**
   - *What happens:* A user opens an old browser tab and attempts to change answers on a certified profile.
   - *How it is handled:* `submitAnswer` checks the database status; if `status === COMPLETED`, it throws `AppError(409, 'Cannot submit answers to a completed assessment')`, preserving regulatory immutability.
3. **Advisor Clicks Finalize with Unanswered Questions:**
   - *What happens:* A user skips questions and clicks "Finalize Assessment".
   - *How it is handled:* The completion compliance gate verifies `assessment.answers.length >= totalQuestions`. If any question is unanswered, it immediately rejects the request with `400 Bad Request: All questions must be answered before completing assessment`.
4. **Concurrent Double-Click on "Finalize Assessment":**
   - *What happens:* An advisor accidentally double-clicks the finalize button.
   - *How it is handled:* The atomic CAS query `{ _id, status: IN_PROGRESS }` matches only once. The first request updates status to `COMPLETED` and calculates points; the second request finds 0 matched documents and is rejected with `409 Conflict: Assessment is already completed and scored`.
5. **Downstream Advisory Service Calls Unassessed Client:**
   - *What happens:* An advisor or AI Copilot attempts to generate a portfolio recommendation for a newly onboarded client who has not finished their risk assessment.
   - *How it is handled:* The mandatory SEBI suitability check in `portfolioReviewService.createRecommendation` queries the latest completed assessment. If absent, it immediately rejects creation with `400 Bad Request: Client must complete a risk assessment before receiving recommendations`.


---

### 4. Schema
The database schemas for this feature are documented in [Interview_Preparation_MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/Interview_Preparation_MongoDB.md):
- **`RiskAssessment` & Embedded `RiskAnswer`:** [Section A.3 in Interview_Preparation_MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/Interview_Preparation_MongoDB.md#3-riskassessment-collection-riskassessments)
- **`RiskQuestion` & Subdocument `RiskOption`:** [Section A.4 in Interview_Preparation_MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/Interview_Preparation_MongoDB.md#4-riskquestion-collection-riskquestions)

---

### 5. Unit Tests (2 Most Important Tests)

Both tests are located in [`backend-nodejs/tests/unit/riskService.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/riskService.test.ts):

#### Test 1: Submitting Answers (`submitAnswer`)
* **Checks anti-cheating:** The server looks up the real points from the database, so a user cannot fake their score from the browser.
* **Checks locking:** Once a test is completed, the server blocks any new answers so a certified assessment cannot be changed.

#### Test 2: Finalizing the Assessment (`completeAssessment`)
* **Checks completeness:** Rejects the submission if any question is left unanswered, then sums the points to assign the official risk category (like Conservative or Moderate).
* **Checks double-clicking:** Makes sure that clicking the finalize button twice by mistake will not corrupt data or score the test two times.
