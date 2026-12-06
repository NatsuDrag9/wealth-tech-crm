# Java Backend — Agentic AI & Model Fallback Cascade

## Execution Strategies
`AgentExecutionStrategyResolver` routes requests to one of three strategies:
- **`VANILLA`** (`VanillaJavaAgentStrategy` -> `VanillaAgentExecutor`)
- **`FRAMEWORK`** (`SpringAiAgentStrategy` -> `SpringAiChatClientExecutor`)
- **`MCP`** (`McpJavaAgentStrategy` -> `McpAgentExecutor` using official `io.modelcontextprotocol.sdk:mcp`)

## Tool-Calling Fallback Cascade (`GeminiGenerationService.generateWithTools`)

```mermaid
flowchart TD
    A[generateWithTools] --> K{Live GEMINI_API_KEY?}
    K -->|No| L[generateLocalToolsFallback]
    K -->|Yes| M1[Try primary generationModel]
    M1 -->|200 OK| R[Return ToolCall or Text]
    M1 -->|429 / 5xx / Error| M2[Cascade: gemini-3.5-flash -> gemini-flash-latest]
    M2 -->|200 OK| R
    M2 -->|All Failed| L
```

## Registered Agent Tools
- `get_client_profile` (`ClientProfileTool`)
- `get_risk_assessment` (`RiskAssessmentTool` — returns `category_code`, `category_name`, `score_category`)
- `get_portfolio_review` (`PortfolioReviewTool`)
- `get_eligible_funds` (`EligibleFundsTool`)
- `research_funds_rag` (`FundResearchRagTool` — delegates to `RagSynthesisService` with `candidate_isins` and `client_id`)
- `stage_recommendation_proposal` (`StageRecommendationDraftTool` — stages `REPLACE_FUNDS` / `NEW_PORTFOLIO` in `SAVED` status)
