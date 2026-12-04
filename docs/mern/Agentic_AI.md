### 1. End-to-End Flow (Autonomous Advisory Agent)

#### Overview & Execution Lifecycle Diagram
The Autonomous Advisory Agent is a specialized, task-oriented copilot designed to help Relationship Managers (RMs) rebalance mutual fund portfolios. It is **not** a general conversational chatbot; it executes a strict 5-turn reasoning and tool-execution loop to research client data, check regulatory risk suitability, liquidate underperforming holdings, and stage an editable draft proposal.

```mermaid
flowchart TD
    RM["Relationship Manager (Advisor) clicks 'Perform with AI' in AdvisoryTab.tsx"] --> REQ["POST /api/v1/agent/run<br/>{ clientId, portfolioReviewId, flowType: 'REPLACE_FUNDS' }"]

    REQ --> MW["Middlewares: authenticate, requirePermission('portfolioreview:create'), idempotency"]
    MW --> RESOLVER["AgentStrategyResolver: selects LangGraphAgentStrategy"]

    subgraph StateGraph ["LangGraph Cyclical State Machine"]
        START(["START"]) --> ARN["agentReasoningNode ('The Brain')<br/>Plans next step with Google Gemini 2.0 Flash"]
        ARN --> SC{"shouldContinue()<br/>Check routing"}
        
        SC -- "Tool Call Planned" --> TEN["toolExecutionNode ('The Hands')<br/>Dispatches tool & updates state"]
        TEN --> ARN
        
        SC -- "Proposal Staged OR MAX_STEPS (8) OR Risk Halt" --> END_STATE(["END"])
    end

    RESOLVER --> START

    subgraph Tools ["Tool Registry (5 Specialized Domain Tools)"]
        TEN --> T1["1. getClientDetails (KYC & Profile)"]
        TEN --> T2["2. getRiskProfile (SEBI Risk Band)"]
        TEN --> T3["3. getPortfolioHoldings (SELL vs HOLD & Budget)"]
        TEN --> T4["4. searchEligibleFunds (Hybrid RAG Factsheets)"]
        TEN --> T5["5. stageDraftProposal (Math & Compliance Checks)"]
    end

    subgraph DB ["MongoDB Read-Only Boundary (Node.js Tools)"]
        T1 -.-> M1[("Read: Client & Profile")]
        T2 -.-> M2[("Read: RiskAssessment")]
        T3 -.-> M3[("Read: PortfolioReview")]
        T4 -.-> M4[("Read: EligibleFund & Factsheets")]
    end

    T5 -.-> RAM["In-Memory Only (RAM): Packages RecommendationDraftDto<br/>(ZERO database writes)"]

    END_STATE --> RES["HTTP 200: AgentRunResponseDto (traces, draft, summary)"]
    RES --> DRAWER["AdvisoryTab.tsx opens ProposalDrawer pre-filled with AI draft"]
    DRAWER --> HITL["Human-in-the-Loop Review: RM reviews, adjusts amounts, and clicks 'Create Recommendation Proposal'"]
    HITL --> PERSIST[("MongoDB: PortfolioRecommendation created with status 'SAVED'")]
```

---

#### The 5-Turn Sequential Execution Plan

| Turn # | Node | Tool Dispatched | What Happens Under the Hood | Output to LLM Context |
| :---: | :--- | :--- | :--- | :--- |
| **Turn 1** | `agentReasoningNode` $\rightarrow$ `toolExecutionNode` | [`getClientDetails`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/clientTool.ts) | Reads `Client` & `ClientProfile` from MongoDB. Verifies account is active and KYC is verified. Masks sensitive PII (PAN, phone, email). | `{ found: true, fullName: "Rahul Sharma", kycStatus: "VERIFIED", city: "Mumbai" }` |
| **Turn 2** | `agentReasoningNode` $\rightarrow$ `toolExecutionNode` | [`getRiskProfile`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/riskAssessmentTool.ts) | Queries latest completed `RiskAssessment`. If missing, halts execution immediately for SEBI compliance. | `{ assessed: true, scoreCategory: "MODERATE", totalScore: 40 }` |
| **Turn 3** | `agentReasoningNode` $\rightarrow$ `toolExecutionNode` | [`getPortfolioHoldings`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/portfolioReviewTool.ts) | Reads eCAS line items in `PortfolioReview`. Segregates `SELL` vs `HOLD` funds. Sums current values of `SELL` funds to calculate investable budget. | `{ totalSellProceeds: 60000, sellHoldings: [...], holdHoldings: [...] }` |
| **Turn 4** | `agentReasoningNode` $\rightarrow$ `toolExecutionNode` | [`searchEligibleFunds`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/fundResearchRagTool.ts) | Pre-filters active schemes matching the client's risk category (`MODERATE`). Runs Stage 3 Hybrid RAG retrieval over official mutual fund factsheets. | `{ candidateFunds: [{ fundName: "Parag Parikh Flexi Cap", isin: "INF879O01019", ... }] }` |
| **Turn 5** | `agentReasoningNode` $\rightarrow$ `toolExecutionNode` | [`stageDraftProposal`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/stageRecommendationDraftTool.ts) | Validates allocation math (sum of amounts == budget), links replacements to `replacesEntryId`, and constructs an editable draft proposal. | `{ staged: true, draft: { allocations: [...], totalInvestable: 60000 } }` |
| **Turn 6** | `agentReasoningNode` $\rightarrow$ `END` | *None* | `shouldContinue()` detects `recommendationDraft` is present and flags `isFinished: true`. Terminates StateGraph cleanly. | Returns final `AgentRunResponseDto` to frontend. |

---

#### Step-by-Step Messages Flow Between Node.js and Gemini

Because Google Gemini's API is 100% stateless, it remembers nothing between calls. Our Node.js runtime maintains the full history in LangGraph's state using three standard message types:
1. **`HumanMessage` (`role: 'user'`):** The initial prompt (e.g. *"Rebalance portfolio for client_123"*).
2. **`AIMessage` (`role: 'model'`):** Gemini's response requesting a tool call (`functionCall: { name, args }`).
3. **`ToolMessage` (`role: 'function'`):** Node.js runs the tool in MongoDB and feeds the sanitized JSON result back (`functionResponse`).

##### Execution Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    participant LLM as Google Gemini (Stateless API)
    participant Node as LangGraph (toolExecutionNode)
    participant Registry as toolRegistry.ts
    participant Tool as Tool Implementation
    participant DB as MongoDB

    LLM-->>Node: Returns JSON: { functionCall: { name: "getClientDetails", args: { clientId } } }
    Note over Node: Node.js parses tool name & arguments
    Node->>Registry: toolRegistry.executeTool(name, args, context)
    Registry->>Tool: tool.execute(args, context)
    Tool->>DB: Mongoose Query (e.g. Client.findById)
    DB-->>Tool: Returns Document
    Tool-->>Registry: Cleaned JSON (PII Masked)
    Registry-->>Node: Returns toolResult
    Note over Node: Wraps result into ToolMessage (role: "function")
    Node->>LLM: Sends cumulative messages list back in next turn
```

##### Turn-by-Turn Message History Growth

* **Turn 1 (1 message sent to Gemini):**
  * *Sent:* `[ HumanMessage("Coordinate advisory rebalancing for client_123") ]`
  * *Gemini Returns:* `functionCall: { name: "getClientDetails", args: { clientId: "client_123" } }`
  * *Node.js Action:* Queries MongoDB, masks PAN/phone, creates `ToolMessage`.

* **Turn 2 (3 messages sent to Gemini):**
  * *Sent:*
    1. `HumanMessage` (Initial goal)
    2. `AIMessage` (Tool call request for `getClientDetails`)
    3. `ToolMessage` (Masked KYC data: name, active status, city)
  * *Gemini Returns:* `functionCall: { name: "getRiskProfile", args: { clientId: "client_123" } }`
  * *Node.js Action:* Queries `RiskAssessment` in MongoDB, finds `MODERATE`, creates `ToolMessage`.

* **Turn 3 (5 messages sent to Gemini):**
  * *Sent:* Turns 1 & 2 messages + `ToolMessage` (`scoreCategory: "MODERATE"`)
  * *Gemini Returns:* `functionCall: { name: "getPortfolioHoldings", args: { portfolioReviewId: "rev_001" } }`
  * *Node.js Action:* Reads eCAS holdings, finds ₹60,000 in `SELL` holdings, creates `ToolMessage`.

* **Turn 4 (7 messages sent to Gemini):**
  * *Sent:* All prior messages + `ToolMessage` (`totalSellProceeds: 60000`)
  * *Gemini Returns:* `functionCall: { name: "searchEligibleFunds", args: { scoreCategory: "MODERATE", topK: 5 } }`
  * *Node.js Action:* Runs Hybrid RAG search over approved factsheets, creates `ToolMessage`.

* **Turn 5 (9 messages sent to Gemini):**
  * *Sent:* Full context (Client + MODERATE risk + ₹60,000 budget + Candidate funds)
  * *Gemini Returns:* `functionCall: { name: "stageDraftProposal", args: { totalInvestable: 60000, allocations: [...] } }`
  * *Node.js Action:* Validates allocation math in RAM, populates `state.recommendationDraft`.

* **Turn 6 (Convergence & Clean Termination):**
  * `shouldContinue(state)` checks `state.recommendationDraft`. Since the proposal is staged, it returns `'end'`.
  * Node.js sends the final draft to the frontend with `HTTP 200 OK`. No more LLM calls needed.

---

### 2. Frontend Flow

#### Component Design & Triggering the Agent
The AI Copilot is embedded into the portfolio advisory workflow:

1. **`AdvisoryTab.tsx` (Trigger & Active Proposal Screen):**
   - Renders the primary action button: **"Perform with AI"** (sparkles icon).
   - Clicking this button triggers `runAgentMutation({ clientId, portfolioReviewId, flowType: 'REPLACE_FUNDS' })`.
   - Displays a live loading spinner and disables user actions while the autonomous agent runs.
2. **`ProposalDrawer.tsx` (Pre-Filled Staging Drawer):**
   - When the agent finishes (`agentResult`), the frontend sets local staging state (`setAgentResult(result)`).
   - Opens the **exact same `ProposalDrawer`** used for manual rebalancing, pre-populated with:
     - Proposed mutual funds from the `EligibleFund` catalog.
     - Recommended investment amounts split across candidate schemes.
     - Linked `replacesEntryId` tags pointing to the client's liquidated `SELL` holdings.
     - AI-generated investment rationale citing factsheet disclosures.
   - The advisor can freely modify numbers, replace schemes, or reject the AI's suggestions.
   - Clicking **"Stage Proposal"** submits `POST /portfolio-recommendations`, persisting the draft to MongoDB with status `SAVED`.

---

#### State Management & RTK Query
* **RTK Query Hook:** `useRunAgentMutation()` inside `frontend/src/store/api/agentApi.ts`.
* **Execution State:** Tracks `isLoading` to disable buttons and show progress indicators.
* **Trace Inspection:** Returns full `traces: AgentStepTraceDto[]` so the frontend can optionally render step-by-step reasoning steps (Tool name, duration, and status).

---

#### Loading and Error State Handling
* **Step Budget Protection:** If the backend terminates due to `MAX_STEPS_EXCEEDED`, the frontend displays a warning notification advising the RM to proceed with manual fund selection.
* **Missing Risk Assessment Halt:** If the client has no completed risk profile, the agent halts with status `BLOCKED_MISSING_RISK_PROFILE`. The frontend displays a callout directing the advisor to the Risk Appetite tab first.
* **Network & Timeout Guard:** Displays user-friendly error banners if the 15-second LLM request timeout aborts.

---

### 3. Backend Flow

#### Strategy Pattern & The Agent Strategy Resolver
The backend supports multiple execution implementations via the Strategy Pattern ([`AgentStrategyResolver`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/strategy/agentStrategyResolver.ts)):
* **`AgentMode.FRAMEWORK` (Default):** Runs [`LangGraphAgentStrategy`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/strategy/impl/langGraphAgentStrategy.ts) utilizing LangGraph's cyclical `StateGraph`.
* **`AgentMode.VANILLA`:** Lightweight fallback running a deterministic in-memory ReAct loop without external orchestration libraries.
* **`AgentMode.MCP`:** Runs [`McpAgentStrategy`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/strategy/impl/mcpAgentStrategy.ts) exposing tools over Anthropic's open Model Context Protocol.

---

#### LangChain vs. LangGraph: Core Difference for Interviews

If an interviewer asks: *"What is the difference between LangChain and LangGraph? Why did you use both?"*

* **LangChain (Linear Pipelines / Message Standards):**
  * Originally designed for Directed Acyclic Graphs (DAGs) and linear chains: `Prompt -> LLM -> Output`.
  * It is a **one-way street**. It does not natively handle loops or state machines.
  * *What we use it for:* Standardized message abstractions (`HumanMessage`, `AIMessage`, `ToolMessage`) to communicate cleanly with Google Gemini.
* **LangGraph (Cyclical Workflows / State Machines):**
  * Created by the LangChain team specifically to solve the **loop problem** in autonomous agents.
  * Real-world agents are cyclical: `Think -> Call Tool -> Inspect Tool Observation -> Think -> Call Next Tool...`.
  * LangGraph allows us to define loops, multi-step memory (`State`), and conditional branches (`if-else` routing).
  * *What we use it for:* The execution engine that cycles between reasoning and tool execution until a proposal is ready.

---

#### LangGraph Fundamentals (The 5 Core Building Blocks)

In LangGraph, an agent is modeled as a **State Machine Graph**. It has 5 fundamental building blocks:

```mermaid
flowchart LR
    START(["START (Entry)"]) -->|Normal Edge| N1["Node: agentReasoningNode<br/>(The Brain / Worker)"]
    N1 -->|Conditional Edge: shouldContinue()| ROUTER{"Routing Check"}
    ROUTER -- "'tools'" --> N2["Node: toolExecutionNode<br/>(The Hands / Worker)"]
    N2 -->|Normal Edge (Loop Back)| N1
    ROUTER -- "'end'" --> END_NODE(["END (Terminal)"])
```

##### 1. State (`StateGraph` & `AgentGraphState`)
* **What it is in simple words:** The shared memory notebook passed to every worker node.
* **How it works:** All nodes read from this state and return updates to it.
* **What is an Annotation & Reducer?**
  * By default, LangGraph overwrites a state field when a node returns a value: `(old, new) => new`.
  * For lists (like `messages` or `traces`), you do **not** want to overwrite past messages; you want to **append** them!
  * A **reducer** is a function that defines how old state combines with new state:
    ```typescript
    // Appends new messages to the existing list (Accumulator Reducer)
    messages: Annotation<BaseMessage[]>({
      reducer: (existing, incoming) => existing.concat(incoming),
      default: () => [],
    }),

    // Replaces the value with the latest value (Overwrite Reducer)
    totalInvestable: Annotation<number>({
      reducer: (oldVal, newVal) => newVal ?? oldVal,
      default: () => 100000,
    }),
    ```

##### 2. Nodes (The Workers)
* **What a Node is in simple words:** A node is just an **async JavaScript function** that acts as a worker.
* **Node Contract:**
  * **Input:** Receives the current `state`.
  * **Output:** Returns a **partial patch** of the state (only the fields that changed).
  * Nodes **never mutate the existing state object directly**; they return an update object, and LangGraph merges it into state using the field reducers.
* **Our Two Nodes:**
  * `agentReasoningNode` ("The Brain"): Takes messages, calls Gemini 2.0 Flash, and returns `{ currentToolCall: { name, args } }`.
  * `toolExecutionNode` ("The Hands"): Dispatches the tool via `toolRegistry`, executes the database query, increments step count, and returns `{ traces: [trace], messages: [toolMessage] }`.

##### 3. Edges (The Connections / Roads)
* **What an Edge is in simple words:** An edge is the road connecting one node to the next.
* **Type A: Normal Edge (`.addEdge(source, destination)`):**
  * A fixed, unconditional road. When Node A finishes, always go to Node B.
  * *Example 1:* `.addEdge(START, 'agentReasoningNode')` (Always start by reasoning).
  * *Example 2:* `.addEdge('toolExecutionNode', 'agentReasoningNode')` (After executing a tool, always loop back to reasoning).
* **Type B: Conditional Edge (`.addConditionalEdges(source, routerFunction, destinationMap)`):**
  * A traffic fork in the road (`if/else`).
  * Takes a **router function** (`shouldContinue`) that inspects state and returns a string key (e.g., `'tools'` or `'end'`).
  * LangGraph looks up that key in the **destination map** to decide where to go:
    ```typescript
    .addConditionalEdges('agentReasoningNode', this.shouldContinue.bind(this), {
      tools: 'toolExecutionNode', // If router returns 'tools', go to toolExecutionNode
      end: END,                   // If router returns 'end', stop the machine
    })
    ```
  * **Interview Golden Rule:** A conditional edge is a **read-only decision gate**. It must **never** mutate state or increment step counters!

##### 4. `START` and `END` (Virtual Sentinel Nodes)
* **`START`:** The entry door of the graph. When `graph.invoke(initialState)` is called, execution starts at whatever node `START` points to.
* **`END`:** The exit door. When execution reaches `END`, the state machine halts, and the final state is returned to the caller.

##### 5. Compiling & Invoking the Graph
* **`.compile()`:** Validates the state machine structure (checks for missing start edges or unreachable nodes) and builds a runnable execution engine.
* **`.invoke(initialState)`:**
  * Kicks off the state machine loop:
    1. Executes Node 1 $\to$ applies state patch via reducers.
    2. Evaluates conditional edge $\to$ decides next destination.
    3. Executes Node 2 $\to$ applies state patch via reducers.
    4. Repeats until an edge points to `END`.
  * Returns the completed `finalState`.

---

#### The LangGraph Cyclical State Machine in Our Code
Built with `@langchain/langgraph` inside [`LangGraphAgentStrategy.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/strategy/impl/langGraphAgentStrategy.ts#L167-L179):

```typescript
private buildStateGraph() {
  const workflow = new StateGraph(AgentGraphState)
    // 1. Register the two worker nodes
    .addNode('agentReasoningNode', this.agentReasoningNode.bind(this))
    .addNode('toolExecutionNode', this.toolExecutionNode.bind(this))

    // 2. Fixed edge from START into the reasoning brain
    .addEdge(START, 'agentReasoningNode')

    // 3. Conditional edge branching to tools or termination
    .addConditionalEdges('agentReasoningNode', this.shouldContinue.bind(this), {
      tools: 'toolExecutionNode',
      end: END,
    })

    // 4. Fixed edge looping back from execution to reasoning
    .addEdge('toolExecutionNode', 'agentReasoningNode');

  return workflow.compile();
}
```

##### 1. `agentReasoningNode` ("The Brain" - Cognitive Planning)
* **What it does:** Prepares the cumulative messages array (`HumanMessage`, `AIMessage`, `ToolMessage`) and invokes Google Gemini 2.0 Flash (`POST :generateContent`) along with the tool schema definitions (`tools: [{ functionDeclarations }]`).
* **Tool Call Decision:** If Gemini requests a tool, the node validates the arguments and updates `state.currentToolCall = { name, args }`.
* **Security Isolation:** It has **zero database socket or network access to MongoDB**. It only decides *what* tool should run next based on past observations.

##### 2. `toolExecutionNode` ("The Hands" - Deterministic Sandbox Execution)
* **What it does:** Consumes `state.currentToolCall` and safely dispatches the tool via [`toolRegistry.executeTool(name, args, context)`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/toolRegistry.ts).
* **Database Queries:** Interacts with domain models (`Client`, `RiskAssessment`, `PortfolioReview`, `EligibleFund`).
* **State Mutation:** Increments `state.stepCount = state.stepCount + 1`, logs Prometheus metrics (`agent_tool_calls_total`), records execution time, and appends a `ToolMessage` (role: `"function"`) containing the sanitized JSON output back to the state.
* **Looping Back:** Routes directly back to `agentReasoningNode` so the LLM can review the tool's result in the next turn.

##### 3. `shouldContinue(state)` (Conditional Routing Gate)
A pure read-only routing function in LangGraph that decides whether to branch to `'tools'` or `'end'`:
1. **Workflow Finished:** If `state.isFinished === true` or `state.recommendationDraft` exists $\longrightarrow$ returns `'end'`.
2. **Infinite Loop & Step Cap:** If `state.stepCount >= MAX_STEPS (8)` $\longrightarrow$ returns `'end'` (prevents token burn).
3. **SEBI Compliance Stop:** If `getRiskProfile` reported `assessed === false` $\longrightarrow$ returns `'end'` immediately.
4. **Tool Pending:** If `state.currentToolCall` exists $\longrightarrow$ returns `'tools'`.

---

#### The 5 Core Advisory Tools & Compliance Checks

1. **[`getClientDetails`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/clientTool.ts) (KYC & Identity Verification):**
   * *Checks:* Verifies client exists in MongoDB, has status `ACTIVE`, and KYC is `VERIFIED`.
   * *Data Minimization:* Masks PAN, mobile, and email before returning output to the LLM to comply with India's DPDP Act 2023.
2. **[`getRiskProfile`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/riskAssessmentTool.ts) (SEBI Risk Category Suitability):**
   * *Checks:* Queries `RiskAssessment.findOne({ client, status: 'COMPLETED' })`.
   * *Compliance Halt:* If unassessed, returns `{ assessed: false }`. `shouldContinue` immediately halts the agent rather than guessing or defaulting to an unsuitable category.
3. **[`getPortfolioHoldings`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/portfolioReviewTool.ts) (eCAS Analysis & Rebalance Budget):**
   * *Checks:* Parses holdings in `PortfolioReview.entries`. Filters holdings marked `SELL` vs `HOLD`.
   * *Budget Math:* Sums the current value of `SELL` holdings to compute `totalSellProceeds` (reinvestment capital).
4. **[`searchEligibleFunds`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/fundResearchRagTool.ts) (Grounded RAG Factsheet Discovery):**
   * *Checks:* Restricts candidate mutual funds strictly to active schemes matching the client's SEBI risk category (`scoreCategory`).
   * *RAG Retrieval:* Executes Stage 3 Hybrid Vector + Keyword Retrieval over fund factsheets, providing grounded expense ratios (TER) and portfolio allocations.
5. **[`stageDraftProposal`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/stageRecommendationDraftTool.ts) (Proposal Assembly & Compliance Gate):**
   * *Checks:* Enforces non-empty allocations array; mathematically verifies that the sum of proposed fund amounts matches the investable budget; verifies replacement targets (`replacesEntryId`).
   * *Staging:* Prepares the in-memory `RecommendationDraftDto` for advisor review.

---

#### Database Execution Boundary (Why the AI Never Saves to MongoDB Directly)
* **The AI cannot save to the database:** The AI agent (`POST /agent/run`) **never creates a database record**. Tool 5 ([`stageRecommendationDraftTool.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/stageRecommendationDraftTool.ts#L68-L90)) only checks the math in computer memory (RAM) and returns an in-memory draft object. It sends this draft back to the browser so `ProposalDrawer` can display the pre-filled numbers.
* **Google Gemini has zero database access:** The AI model has no database passwords, no database drivers, and no direct network connection to MongoDB. Node.js is the only gatekeeper.
* **How the Backend Enforces the Two-Touchpoint Double Check:**
  1. **Check 1 (Saving the Draft to Database):** The advisor reviews the AI's numbers in `ProposalDrawer` and clicks "Stage Proposal". This calls `POST /portfolio-recommendations`. The backend runs 3 regulatory checks (risk profile exists, only SELL funds are replaced, funds are valid) and saves the record in MongoDB with `status: 'SAVED'` (Unapproved Draft). **Notice:** No PDF is created at this step.
  2. **Check 2 (Creating the Legal PDF Document):** The advisor reviews the saved draft card and the Asset Allocation Diff modal on the screen. When satisfied, the advisor opens `ProposalDetailDrawer` and clicks "Generate Proposal PDF". This calls `POST /:id/generate-pdf`. The backend locks the record (`status: 'GENERATING'`) so duplicate clicks cannot spawn two workers, and starts a background job to build the official client PDF and upload it to AWS S3.

---

#### Sandboxed Error Isolation (Zero-Throw Architecture)
Implemented in [`toolRegistry.executeTool()`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/tools/toolRegistry.ts#L50-L73):
* Wraps every tool execution in an isolated `try/catch` block.
* If a tool encounters a database timeout or invalid argument, it catches the error and returns `{ error: "Tool 'xyz' failed..." }`.
* **Why it matters:** It **never throws an unhandled exception**. Returning the error as a JSON observation allows the LangGraph state machine to survive, pass the error to the LLM on the next turn, and let the model attempt self-healing or report a graceful failure.

---

### 4. Schema & Data Structures

#### LangGraph Agent State (`AgentGraphState`)
Defined in [`langGraphAgentStrategy.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/strategy/impl/langGraphAgentStrategy.ts#L19-L72):
* `messages`: Accumulator reducer concatenating `BaseMessage[]` across reasoning cycles.
* `traces`: Step ledger array (`AgentStepTraceDto[]`) recording step numbers, tools called, durations, and statuses.
* `recommendationDraft`: The finalized `RecommendationDraftDto` payload containing proposed allocations.
* `currentToolCall`: Stores pending `{ name, args }` when routing from `agentReasoningNode` to `toolExecutionNode`.
* `stepCount`: Current step index (capped at `MAX_STEPS = 8`).
* `isFinished`: Boolean flag triggering clean graph termination.
* `scoreCategory`: Client's SEBI risk category (`CONSERVATIVE`, `MODERATE`, `AGGRESSIVE`).
* `totalInvestable`: Calculated reallocation budget in INR.
* `sellHoldings` & `candidateFunds`: Cached arrays passing intermediate research data between nodes.

---

#### Related Database Schemas in MongoDB
The persistent collections interacted with during the agent workflow are documented in [docs/mern/MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md):
- **`Client` & `ClientProfile`:** [Section C.1 & C.2 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#1-client-collection-clients)
- **`RiskAssessment`:** [Section C.4 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#4-riskassessment-collection-riskassessments)
- **`PortfolioReview` & `entries`:** [Section C.5 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#5-portfolioreview-collection-portfolioreviews)
- **`EligibleFund` Catalog:** [Section C.6 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#6-eligiblefund-collection-eligiblefunds)
- **`PortfolioRecommendation` (Staged Draft):** [Section C.7 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#7-portfoliorecommendation-collection-portfoliorecommendations)

---

### 5. Unit Tests (Most Important Tests)

Located in [`backend-nodejs/tests/unit/agentExecutor.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/agentExecutor.test.ts) and [`backend-nodejs/tests/unit/agentTools.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/agentTools.test.ts):

#### Test 1: Full 5-Step Deterministic StateGraph Workflow (`execute`)
* **What it checks:** Verifies that the agent executes all 5 domain tools in exact sequence (`getClientDetails` $\rightarrow$ `getRiskProfile` $\rightarrow$ `getPortfolioHoldings` $\rightarrow$ `searchEligibleFunds` $\rightarrow$ `stageDraftProposal`) and returns `AgentStatus.SUCCESS`.
* **Why it matters:** Proves the entire cyclical rebalancing workflow runs reliably from client lookup to draft proposal creation with full execution traces.

#### Test 2: Sandboxed Error Isolation & Unknown Tool Handling (`executeTool`)
* **What it checks:** Confirms that requesting an unrecognized tool name or triggering an error inside a tool returns `{ error: '...' }` rather than throwing an exception.
* **Why it matters:** Guarantees that unexpected tool failures cannot crash the Node.js server or abort the LangGraph state machine.

#### Test 3: Hard Step Budget Guardrail (`MAX_STEPS = 8`)
* **What it checks:** Simulates an infinite reasoning loop where the agent fails to converge, verifying that `shouldContinue()` forces termination at step 8 with status `MAX_STEPS_EXCEEDED`.
* **Why it matters:** Prevents runaway LLM API costs and avoids freezing server memory if the AI gets stuck.

#### Test 4: Dynamic Gemini Function Call Parsing
* **What it checks:** Mocks live Gemini API HTTP responses containing structured `functionCall` objects, verifying that arguments are correctly parsed and passed to the target tools.
* **Why it matters:** Proves that live LLM function calling coordinates accurately with real backend domain tools.

---

### 6. Trade-offs & Interview Defense

These are the most important interview questions and answers, explained in simple everyday English:

#### 1. Why send the full chat history on every turn instead of using Redis or cache?
* **Question from Interviewer:** *"On every step, you send the whole conversation back to Gemini. Doesn't that waste time and tokens? Why not use Redis or an external memory tool?"*
* **Simple Answer:**
  * The whole rebalancing job only takes 4 to 6 steps. All the text combined is less than 4,000 tokens, which is tiny for Gemini (it can handle 1,000,000 tokens).
  * Sending the history on every call keeps our Node.js backend completely stateless. Any server instance can take the next step without syncing session data.
  * It avoids cache bugs. Gemini always gets the exact real history with zero memory lag.

#### 2. What happens if Google Gemini is down, rate limits (HTTP 429), or calls a fake tool?
* **Question from Interviewer:** *"What happens if Gemini is down, rate-limited, or invents a tool name that does not exist?"*
* **Simple Answer:**
  * **If Gemini is down:** Our code catches the error and switches to an offline backup runner. It runs the exact same 5 tools in order without needing the AI.
  * **If rate-limited (HTTP 429):** Our backend instantly switches to a backup model (`gemini-3.5-flash`) with zero waiting.
  * **If Gemini calls a fake tool:** The tool registry checks the name against our whitelist. If it is unknown, it returns a safe error text instead of crashing the server.
  * **Step limit:** We stop after 8 steps (`MAX_STEPS = 8`) so it can never get stuck in an endless loop.

#### 3. Why use LangGraph loops instead of a straight LangChain pipeline?
* **Question from Interviewer:** *"Why did you use LangGraph instead of a simple LangChain pipeline (`Prompt -> LLM -> Output`)?"*
* **Simple Answer:**
  * Rebalancing is not a one-way street. It is a loop: the agent must think, run a tool, check the data, and think again.
  * If the human advisor rejects the draft and asks for changes (e.g. *"add more debt funds"*), LangGraph takes that feedback and loops back to adjust the proposal. A straight pipeline cannot loop backward.

#### 4. Why doesn't the AI answer general questions like "What is this client's balance?"
* **Question from Interviewer:** *"Can the advisor chat with the AI to check client balances or account summaries?"*
* **Simple Answer:**
  * No. The CRM dashboard already shows account balances in under 15 milliseconds directly from the database with 100% accuracy.
  * Asking an AI takes 2 seconds, costs money, and risks guessing the wrong number.
  * The AI is used only for the hard job: analyzing bad holdings and finding replacement mutual funds.

#### 5. Why can't the AI finalize recommendations and send the PDF directly to the client?
* **Question from Interviewer:** *"Why does the AI only save a draft? Why can't it approve the plan and email the PDF directly to the client?"*
* **Simple Answer:**
  * By law (SEBI regulations), only a licensed human advisor can give legal financial advice to clients.
  * The AI acts as an assistant (copilot). It prepares the draft with status `SAVED`. The advisor must review the numbers, make any needed changes, and click approve before any client PDF is created.

#### 6. Why do math checks in code instead of trusting the AI's math?
* **Question from Interviewer:** *"Why does your code check the math in `stageDraftProposal`? Can't the AI do basic addition?"*
* **Simple Answer:**
  * AI models are good at writing text, but bad at math. They can easily make small calculation mistakes (like allocating ₹1,05,000 when only ₹1,00,000 was sold).
  * In investing, a ₹5,000 mistake causes bad trades. Our Node.js code adds up the numbers directly in code to make sure they match 100%.

#### 7. Why hide private client info (PAN, phone) inside the tool?
* **Question from Interviewer:** *"Why mask private details (PAN, phone, email) inside the tool instead of using a heavy AI privacy tool like spaCy?"*
* **Simple Answer:**
  * Our tools know the exact database fields where PAN, phone, and email live.
  * Masking them inside the tool takes less than 1 millisecond. We don't need heavy machine-learning tools to hide a phone number.

#### 8. Where does the step counter increase in LangGraph?
* **Question from Interviewer:** *"Where does the step counter increase? Does `shouldContinue()` increase it?"*
* **Simple Answer:**
  * The counter increases inside `toolExecutionNode` every time a tool runs.
  * The `shouldContinue()` function is only a traffic sign. It reads the current state to decide whether to run another tool or stop. It never changes data.

---

#### What If It Breaks? (Edge Cases & Failure Handling)

These failure scenarios directly mirror Section 10.2.1 and Section 10.2.2 of [`Interview_Prepations_NodeJs.md`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/Interview_Prepations_NodeJs.md):

1. **Portfolio Review Has Zero SELL Holdings:**
   - *What happens:* An advisor asks the agent to rebalance a portfolio where all holdings are rated `HOLD` or `BUY`, meaning zero funds were liquidated and available reinvestment proceeds are ₹0.
   - *How it is handled:* `calculateReinvestmentProceeds` detects total sell proceeds are ₹0. It returns an informative advisory message: *"Portfolio is already well-balanced; zero SELL holdings identified. Total reinvestment capital is ₹0."* It prevents the agent from staging dummy allocation orders with ₹0 amounts.
2. **Repetitive Reasoning Loops or Infinite AI Tool Calls:**
   - *What happens:* An unexpected LLM hallucination causes Gemini to repeatedly call the same tool or alternate endlessly between search and staging.
   - *How it is handled:* The LangGraph conditional edge [`shouldContinue`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/agent/strategies/LangGraphAgentStrategy.ts) checks `state.stepCount >= MAX_STEPS (8)`. If the ceiling is reached, it forcibly routes the execution graph to `__end__`, stopping the loop immediately and returning the current draft state without crashing or racking up API costs.
3. **RAG Vector Retrieval Finds Zero Matching Schemes for Niche Category:**
   - *What happens:* A client's profile requests a very narrow investment theme where vector search scores fall below the quality threshold.
   - *How it is handled:* `searchFactsheets` detects an empty candidate set and falls back to a curated, diversified core scheme (e.g. large-cap index or conservative hybrid fund) approved for the client's SEBI risk band, attaching an explicit caveat flag in the proposal notes so the human advisor can inspect the alternative.
4. **Missing or Incomplete Client Risk Profile:**
   - *What happens:* An advisor attempts to trigger agentic rebalancing for a newly registered client who has not finalized their risk assessment.
   - *How it is handled:* When `getClientProfile` runs, it queries MongoDB for a certified assessment. If missing, it immediately returns an alert: *"Client has not completed a certified Risk Assessment. SEBI suitability regulations require a completed assessment before recommendations can be drafted."* The agent aborts subsequent staging tools cleanly.
