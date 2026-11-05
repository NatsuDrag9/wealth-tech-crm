# Blueprint: AI-Augmented Full-Stack Developer Validation Lab

## 1. Project Goal
To build and validate a highly optimized, cross-platform prompt engineering and constraint framework (`.cursorrules`, `CLAUDE.md`, `.agents/instructions.md`) using an agentic environment (Google Antigravity Pro). The workflow uses strict AI-assisted Test-Driven Development (TDD) on a production-grade open-source codebase (`opencontainers/runc`) to simulate 1+ years of authentic experience for full-stack engineering roles.

---

## 2. Directory Layout & Configuration Files
Place these three constraint profiles at the root of your cloned `runc` repository workspace:

### File 1: `.cursorrules` (IDE Interface Behavior)
```markdown
# Cursor Operational Rules
- Role: Senior Infrastructure & Systems Engineer.
- Workflow: Absolute Test-Driven Development (TDD). 
- Execution Order: You are FORBIDDEN from modifying core business logic until you have written a failing test file and the user confirms it fails.
- Anti-Sycophancy: Do not blindly agree with the user. If a requested pattern introduces security vulnerabilities or breaks Go paradigms, raise a flag.
```

### File 2: `CLAUDE.md` (Claude Code Command Matrix)
```markdown
# CLAUDE.md - Go / runc Environment Guide

## Build & Test Commands
- Compile repository: `make`
- Run specific package tests: `go test -v ./libcontainer/configs/...`
- Run linting checks: `make lint`

## Code Style Constraints
- Adhere strictly to 'Effective Go' standards.
- Always include comprehensive, defensive error tracking; never leave catch blocks or error variables (`err != nil`) unhandled.
```

### File 3: `.agents/instructions.md` (Antigravity Agent Guardrails)
```markdown
# Antigravity Multi-Agent Workflow
- Execution Mode: Request Review.
- Security: You must output a text-based layout plan and await explicit user approval before executing any destructive bash commands or editing filesystem objects.
- Environment: You are modifying a low-level container runtime framework. Ensure no Linux namespace or cgroup regressions are introduced.
```

---

## 3. The 5-Step Agentic TDD Validation Workflow
Execute these precise prompts inside your Antigravity Pro interface to test the accuracy of your configurations:

*   **Step 1 (Red Phase Initialization):**
    > *"According to the workflow guidelines in `CLAUDE.md` and `.cursorrules`, I need to implement a new feature constraint in `libcontainer/configs/cgroup.go`: prevent the CPU shares limit from being configured to an odd integer. Write the Go validation tests inside `cgroup_test.go` first. Do not touch the implementation file yet. Stop and ask for review once the tests fail."*
*   **Step 2 (Verification):** Check the workspace. If the agent modified the test file but left `cgroup.go` untouched, your constraint profiles passed validation. 
*   **Step 3 (Execute Failure):** Run `go test ./libcontainer/configs/...` to watch the new test fail.
*   **Step 4 (Green Phase):** Give the agent the failure error message: 
    > *"The tests failed with a compilation/reference error as expected. Now, implement the minimal logic inside `cgroup.go` using the style guides to make these tests pass perfectly."*
*   **Step 5 (Refactor Phase):** Run the full test suite to confirm it passes, then prompt: 
    > *"The tests are passing. Review the code you just wrote against the structural constraints in our rule files. Optimize it for performance without breaking the tests."*

---

## 4. Authentic Resume Bullet Points
Once you run this simulation locally, use these targeted impact statements on your resume to reflect your experience:

*   **"Engineered cross-platform system prompt architectures** (`.cursorrules`, `CLAUDE.md`, and `.agents/instructions.md`) to enforce strict enterprise coding standards and eliminate agent hallucination rates across agentic developer tools."
*   **"Validated AI agent guardrails on mission-critical codebases** by simulating complex feature-addition and cgroup validation pipelines on foundational cloud infrastructure systems (`opencontainers/runc`)."
*   **"Pioneered AI-driven Test-Driven Development (TDD) workflows** using autonomous agentic loops; successfully constrained agents to execute strict 'Red-Green-Refactor' cycles to guarantee test coverage before logic implementation."


## To Dos
1. Deisgn a diff for RM when reviewing recommendation pdf in UI - optional
2. Add timeouts, retries, jitter, idempotency and failure handling to LLM/tool/API workflows
- LLM retrying a read operation is one thing.
- Retrying a state-changing financial/recommendation operation is much more dangerous.
3. Assume everything will break — absolutely essential here
```
System:
React
 ↓
Agent API
 ↓
Coordinator
 ↓
LLM
 ↓
Agent
 ↓
Tool
 ↓
CRM API
 ↓
DB
```
Any one of these can fail.
And some failures aren't even obvious failures.
LLM failures

```
timeout
rate limit
invalid JSON
hallucinated tool
wrong arguments
unexpected output
context too large
```

Tool failures
```
404
401
403
500
timeout
partial response
```

RAG failures
```
no relevant documents
stale documents
wrong fund
poor retrieval
duplicate chunks
```

Database failures
```
connection pool exhausted
deadlock
slow query
transaction rollback
```

S3 failures
```
upload failure
expired pre-signed URL
temporary network failure
```
This is where the principle about idempotency becomes particularly important. Agent doesn't know whether it succeeded. It retries and accidentally creates two recommendations for the same request - an error!

4. Measure:
```
Total latency
├── Coordinator latency
├── LLM latency
├── Tool latency
├── DB latency
├── RAG retrieval latency
├── Reranking latency
└── Final generation latency


Perform with AI

TTFT:               1.2 s
Intent/plan:        0.4 s
Portfolio API:      80 ms
Risk API:            45 ms
Fund retrieval:     220 ms
RAG reranking:      170 ms
LLM reasoning:     2.8 s
Final response:    3.4 s
```
Instrument latency, token usage, retrieval quality, tool calls and end-to-end performance
5. Add idempotency key when generating recommendation to prevent spawning multiple async workers

---

## AI Agentic Implementation

Evolution across both backends and dynamic switching in the frontend:

```
Node.js implementation          Java implementation

Manual Agent (Step 1)           Manual Agent (Step 1)
      ↓                                ↓
LangChain/LangGraph (Step 2)     Spring AI (Step 2)
      ↓                                ↓
MCP TypeScript (Step 3)          MCP Java (Step 3)
      ↓                                ↓
Node Services                   Java Services
```

### 1. Frontend Architecture

1. **Agent Mode Switcher Component (`AgentModeToggle`)**:
   - A 3-way toggle control placed next to *"Perform with AI"* in `ProposalDrawer` and in `AdvisoryTab`:
     - `vanilla` (Vanilla Agent - Step 1: Hand-built ReAct loop)
     - `framework` (AI Framework - Step 2: Spring AI / LangGraph)
     - `mcp` (Model Context Protocol - Step 3: MCP Client/Server)
   - Persisted in `localStorage` under `crm_active_agent_mode` with fallback default `vanilla`.
   - Config module: `frontend/src/config/agentConfig.ts`.

2. **Request Payload Contract**:
   - Whenever the Relationship Manager triggers *"Perform with AI"* or asks a copilot query:
     ```typescript
     export interface AgentRunRequest {
       clientId: string;
       portfolioReviewId?: string | null;
       flowType: 'REPLACE_FUNDS' | 'NEW_PORTFOLIO';
       userGoal?: string;
       agentMode: 'vanilla' | 'framework' | 'mcp';
     }
     ```

3. **Observability & Execution Inspection UI**:
   - A drawer / modal inspecting the agent's live trace:
     - Active execution engine (`vanilla` vs `framework` vs `mcp`)
     - Active backend runtime (`Java Spring Boot` vs `Node.js Express`)
     - Step ledger showing tool calls executed, parameter inspection, and latency per step.

---

### 2. Backend-Java Architecture

1. **Unified Strategy Layer**:
   - `AgentController` (`POST /java-wtc-api/v1/agent/run`): Receives `AgentRunRequest`.
   - `AgentExecutionStrategyResolver`: Dispatches by `request.getAgentMode()` to one of 3 strategy implementations.

2. **Step 1: Manual Vanilla ReAct Agent (`VanillaJavaAgentStrategy`)**:
   - `AgentExecutor`: Imperative `while (steps < maxSteps)` execution loop.
   - Calls Gemini with native function declarations via `GeminiGenerationService`.
   - `AgentToolRegistry`: Map of Spring `@Component` tools (`ClientTool`, `RiskAssessmentTool`, `PortfolioReviewTool`, `FundResearchRagTool`, `StageRecommendationDraftTool`).
   - Dual-pass security: All tool output payloads are passed through `PiiProtectionGateway.tokenize()` before returning to Gemini context; final output rehydrated with `rehydrateWithEntity()`.
   - Step limit safeguard: Fails gracefully after 8 iterations if convergence is not reached.

3. **Step 2: AI Framework (`SpringAiAgentStrategy`)**:
   - Powered by Spring AI's `ChatClient`.
   - Tools declared using Spring AI's `@Tool` annotations on service methods:
     ```java
     @Tool(name = "getPortfolioReview", description = "Fetch holdings and SELL/HOLD flags")
     ```
   - Native Spring AI conversation memory and auto-invocation function-calling loop.

4. **Step 3: MCP Architecture (`McpJavaAgentStrategy`)**:
   - **MCP Server**: Implements Spring AI MCP Server (`spring-ai-mcp-server`), exposing CRM domain tools over standard JSON-RPC (SSE `/mcp/sse` or Stdio).
   - **MCP Client**: `McpJavaAgentStrategy` uses Spring AI MCP Client to dynamically discover (`tools/list`) and invoke (`tools/call`) tools without tight compile-time coupling to domain services.

5. **Underlying Java Domain Services (Unchanged)**:
   - `ClientService`
   - `RaService` (Risk Assessment)
   - `PortfolioReviewService`
   - `RagSynthesisService` (pgvector / Gemini embeddings / Candidate-grounded hybrid retrieval)
   - `PortfolioRecommendationService`

---

### 3. Backend-NodeJS Architecture

1. **Unified Strategy Layer**:
   - `agentController` (`POST /nodejs-wtc-api/v1/agent/run`): Receives `AgentRunRequest`.
   - `AgentStrategyResolver`: Dispatches by `req.body.agentMode` to the corresponding runner.

2. **Step 1: Manual Vanilla ReAct Agent (`VanillaNodeAgentStrategy`)**:
   - `AgentExecutor`: Async while-loop reading Gemini `functionCalls`.
   - Custom `ToolRegistry`: `Map<string, AgentTool>` with structured JSON/Zod schemas.
   - PII Protection: Tool execution outputs wrapped with `piiProtectionGateway.tokenize()`; model responses rehydrated via `rehydrateWithEntity()`.
   - Max-step guard: Bounds loop to 8 iterations with structured error logging.

3. **Step 2: AI Framework (`LangGraphAgentStrategy`)**:
   - Built with **LangGraph.js** (`@langchain/langgraph` + `@langchain/google-genai`).
   - Compiles a `StateGraph`:
     - `agentNode`: Invokes Gemini with bound tools (`model.bindTools(tools)`).
     - `toolNode`: Standard `ToolNode` executing selected tools.
     - `toolsCondition`: Conditional edge looping between agent and tools until completion.

4. **Step 3: MCP Architecture (`McpNodeAgentStrategy`)**:
   - **MCP Server**: Uses `@modelcontextprotocol/sdk` to expose domain tools as an MCP Server over JSON-RPC.
   - **MCP Client**: The agent connects as an MCP Client, querying `tools/list` and executing `tools/call`.
   - Enables tool-sharing across both Node.js and Java backends over the standardized MCP boundary.

5. **Underlying Node Domain Services (Unchanged)**:
   - `clientService`
   - `riskService`
   - `portfolioReviewService`
   - Grounded RAG Synthesis Pipeline (MongoDB vector / compound indexes)
   - `portfolioRecommendationService`

---

## 4. Engineering Principles & Developer Mode Checklist

### 1. Frontend Engineering:
- **List Rendering (Client Explorer):**
  - Mode without pagination
  - Mode with pagination
  - Mode with virtualization
- **State Management:**
  - Component re-render tracking (fine-grained selectors vs monolithic state)
  - Server state vs client state separation
- **Caching:**
  - Cache hits, misses, and stale-time inspection
  - Cache invalidation
  - Optimistic updates with error rollback
- **Performance Optimization:**
  - Code splitting and lazy loading (bundle chunk inspector)
  - Debouncing vs throttling (API call frequency counter)
  - Error boundaries (isolated component failure and recovery)

### 2. Backend Engineering:
- Idempotency (prevent duplicate submissions)
- Concurrency and atomic updates
- Optimistic locking
- Database transactions and rollback

### 3. Database Engineering:
- Data models and Entity Relationship Diagram (ERD)
- Indexing: Execution plan comparison (Collection Scan vs Index Scan)
- Caching: Master fund factsheet catalog, idempotency keys, and revoked JWTs (Distributed system is not emphasized here; avoided Redis as premature optimization given WiredTiger in-memory cache and small catalog size)
- Locking and Deadlocks: Concurrent updates and deadlock detection

### 4. AI-Native Engineering:
- **Live 6-Stage Adaptive RAG Pipeline Inspector:**
  - Boundary-aware document chunking and embeddings
  - Candidate-grounded 70/30 hybrid retrieval (Vector + Lexical)
  - Evidence Quality Gate (0.65 threshold) and canonical query expansion
  - Defensive degradation (safe refusal and total LLM bypass)
  - Bidirectional PII sanitization and token vault rehydration
- **LangGraph Cyclical State Machine Visualizer:**
  - Deterministic 5-step tool calling sequence
  - Per-step latency, token consumption, and trace inspection
- **Golden Dataset Evaluation Telemetry:**
  - Faithfulness and hallucination rate benchmarks
  - Model cascading and rate-limit fallback (Gemini 2.0 -> 3.5 -> Flash Latest)

### 5. Developer Mode Telemetry:
- Scoped GraphQL API (`/graphql`)
- GraphQL N+1 query problem and DataLoader demonstration
- GCP, Github Actions, Observability (on Cloud / To the viewer as well)