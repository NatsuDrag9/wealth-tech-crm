# Java Backend — Challenges & Verification Evidence

## Key Engineering Challenges Resolved
1. **Polyglot Request Parameter Mismatch (`clientId` vs `client_id`)**:
   - The React frontend (`portfolioApi.ts`) sent `clientId` in `FormData`, while `PortfolioReviewController.uploadEcas` bound `client_id`, causing `clientId` to arrive as `null`. Fixed to bind `clientId` directly.
2. **Local 768-dim Embeddings Without Gemini Rate Limits**:
   - Added DJL + ONNX Runtime (`BAAI/bge-base-en-v1.5`, 768-dim L2-normalized) as the default `embedding.provider=local` mode, matching Node.js `Xenova/bge-base-en-v1.5` dimensions in `pgvector`, with graceful deterministic SHA-256 fallback in offline/CI environments.
3. **Agent Tool-Calling Cascade Parity**:
   - `GeminiGenerationService.generateGroundedResponse` already cascaded on HTTP 429, but `generateWithTools` previously failed on the first model error. Added the same `FALLBACK_MODEL_CASCADE` loop to `generateWithTools`.
4. **PII-Safe Portfolio Context in RAG**:
   - Client portfolio holdings from `PortfolioReview` are never vectorized into `pgvector`; instead, `RagSynthesisService` builds a structured summary at query time and runs it through `PiiProtectionGateway.tokenize` before sending to the LLM.

## 8-Step Verification Summary

| # | Question | Evidence / Tool | Outcome |
|---|---|---|---|
| 1 | What changed? | `git diff` + Before/After Mermaid flowcharts | Direct parity audit of `backend-nodejs` HEAD + `frontend` HEAD vs `backend-java` HEAD; 4 atomic feature commits. |
| 2 | What components are affected? | `structurizr-mcp` (`workspace.dsl`) | Validated C4 model (`OK`) and exported `Containers` & `JavaBackendComponents` Mermaid diagrams. |
| 3 | How does data flow change? | Mermaid Before/After flowcharts | Documented async eCAS parsing, held-ISIN merging, PII-safe `CLIENT_PORTFOLIO` injection, and tool-calling cascade. |
| 4 | Are dependencies violated? | JDK 17 `jdeps` + `mvn dependency:analyze` | Verified clean JDK module dependencies (`java.base`, `java.desktop`, `java.net.http`). |
| 5 | Are existing behaviours preserved? | JUnit 5 + Mockito + Spring Boot Test | Full `./mvnw test` suite executed with new unit tests (`EcasParserAndSampleTest`, `RagClientPortfolioContextTest`, `GeminiEmbeddingServiceTest`). |
| 6 | Does the application work? | Docker / Actuator / Runtime checks | See Walkthrough for runtime & container verification results. |
| 7 | Are there security implications? | Trivy / Upload & PII audit | PDF extension/MIME validation, `PiiProtectionGateway` tokenization, `@PreAuthorize` on all new endpoints. |
| 8 | What needs human attention? | Risk-based review | Local ONNX model cache on first run (`BAAI/bge-base-en-v1.5`), `pgvector` 768-dim consistency, and `GEMINI_API_KEY` quota limits. |
