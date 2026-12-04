### Part 1: AI-Era Behavio-Technical Questions

---

### 1. AI in Daily Engineering Workflow & What Changed

#### Question
> **"How do you use AI tools like Claude Code or Anti-Gravity in your daily software engineering workflow, and what has actually changed for you as a full-stack engineer?"**

#### Spoken Answer (Simple English)
> *"In my daily work, AI tools have shifted my role from a **code typist** to an **architect and code reviewer**.
>
> In the past, about 60% of my day was spent writing repetitive boilerplate—scaffolding form schemas, writing standard CRUD controllers, mocking data for tests, and searching documentation for syntax details.
>
> Today, I use AI across all phases of the software development lifecycle:
> 1. **Codebase Exploration & Scaffolding:** When working on an unfamiliar module or SDK, I use Claude Code to trace existing data flows and draft initial TypeScript interfaces.
> 2. **Building Repetitive UI Patterns:** At Savart, when I designed our config-driven FormBuilder using React Hook Form and Yup, I used AI to generate repetitive input wrappers (date pickers, dropdowns, radio groups), while I focused on the core state engine, conditional rendering logic, and dirty-state tracking.
> 3. **Drafting Comprehensive Test Suites:** Writing unit tests in Vitest and React Testing Library used to be time-consuming. Now, I give the AI my service function and ask it to write edge-case tests—like simulating network timeouts, race conditions, and malformed payloads.
>
> **What really changed:** My delivery speed doubled, but more importantly, my focus shifted. Instead of worrying about syntax or boilerplate, I spend my mental energy on **system architecture, data security, concurrency, and verifying that the code solves the business problem cleanly.**"*

---

### 2. Code Quality, Verification & "Never Trust Blindly"

#### Question
> **"With AI generating code so quickly, how do you verify code quality and prevent bugs or security risks? Have you ever had an AI suggest something completely wrong or insecure?"**

#### Spoken Answer (Simple English)
> *"I follow one strict rule: **Treat AI like a fast, enthusiastic junior engineer—never commit code to production that you cannot explain line-by-line.**
>
> AI code often looks clean and confident, but it frequently defaults to naive shortcuts or introduces subtle security and financial logic bugs:
>
> * **Real Security Example:** When working on authentication, AI repeatedly suggested storing JWT tokens in browser `localStorage` because it is simple to implement. But in a wealth management platform, storing tokens in `localStorage` makes them vulnerable to Cross-Site Scripting (XSS) attacks. I rejected that and enforced **short-lived access tokens in Redux RAM and 7-day refresh tokens in `HttpOnly`, `SameSite: strict` browser cookies**.
> * **Real Math Example:** In our WealthTech CRM portfolio review tool, an LLM suggested calculating fund reinvestment amounts using standard floating-point addition in JavaScript. But floating-point math can turn ₹1,00,000 into ₹99,999.99999999. I replaced that with integer-based arithmetic directly in Node.js code.
>
> **My verification process:**
> 1. **Strict TypeScript & Schema Validation:** Every AI-generated output must strictly satisfy our TypeScript interfaces and runtime schema parsers (Yup/Zod).
> 2. **Automated Unit Tests in Vitest:** Any AI-assisted code must pass automated tests with high branch coverage before opening a pull request.
> 3. **Manual Security & Architecture Review:** I manually inspect every database query, authentication check, and authorization middleware (`requirePermission`) to ensure no data-leak or regulatory vulnerabilities exist."*

---

### 3. How AI Changed Testing & Adversarial Edge-Case Discovery

#### Question
> **"How has AI changed the way you approach testing, test coverage, and finding edge cases in your code?"**

#### Spoken Answer (Simple English)
> *"In traditional development, engineers often write 'happy-path' tests—tests where the input is valid, the network is fast, and the database responds immediately. We usually skip edge cases because writing mock databases and fake network errors takes hours of boring boilerplate.
>
> AI completely transformed my testing workflow:
>
> 1. **Adversarial Edge-Case Discovery:**  
>    Instead of asking AI to just write passing tests, I prompt it to act as an **adversary**:  
>    *'Here is my `RiskService.submitAnswer` function. What are 5 ways an impatient or malicious user could break this?'*  
>    This helped me identify and test critical real-world concurrency bugs:
>    * Double-clicking 'Start Assessment' simultaneously (which I resolved with an atomic MongoDB `$setOnInsert` upsert).
>    * Answering questions so quickly that reads and writes race each other (which I resolved with MongoDB's atomic positional `$set` operator).
> 2. **Benchmarking AI Accuracy (Golden Dataset):**  
>    In our WealthTech CRM RAG pipeline, you cannot test an AI with manual 'vibe checks.' I used AI to help structure our **Golden Dataset** ([`goldenDataset.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/goldenDataset.ts)) with 4 distinct test types (Factoids, Multi-hop questions, Comparative questions, and Trick questions). We automated these tests in Vitest to mathematically assert **Recall@5 $\ge 80\%$** and **MRR $\ge 0.75$** on every build.
>
> Today, I write three times more tests than I used to, and our production code is significantly more resilient to race conditions and edge cases."*

---

### 4. Transitioning from Traditional Full-Stack to AI-Native Engineering

#### Question
> **"You transitioned from traditional MERN full-stack development to AI-native systems with RAG pipelines and LangGraph agents. What is fundamentally different about engineering AI-powered software?"**

#### Spoken Answer (Simple English)
> *"The biggest mental shift is moving from **deterministic software** to **probabilistic software**.
>
> * In traditional MERN development (REST APIs, React, MongoDB), software is 100% deterministic. If an advisor submits a form, `2 + 2` is always `4`. If the code fails, there is a clear stack trace with a specific line number.
> * In AI-native applications (like our mutual fund RAG chatbot and LangGraph rebalancing agent), the LLM is probabilistic. The same prompt can return slightly different wording, format the output unpredictably, hallucinate fake numbers, or suddenly hit an HTTP 429 rate limit.
>
> **What I had to change in my engineering design:**
> 1. **Defensive Guardrails Over Trust:** I never let an LLM directly write to the database. In our LangGraph agent, the AI stages proposal drafts in **Node.js RAM memory only**. A licensed human advisor must review the recommendation diff in the UI before anything touches MongoDB or generates a client PDF.
> 2. **Quality Gates & 0ms Fallbacks:** In traditional apps, a failed API call throws an error. In our RAG pipeline, if factsheet chunks score below our **0.65 Quality Gate**, we **completely bypass the LLM** and return an honest safe refusal rather than letting the AI guess financial numbers. If Google Gemini hits a 429 rate limit, our backend cascades in 0ms to a backup model (`gemini-3.5-flash`).
> 3. **Structured Telemetry Over Simple Logs:** In AI systems, monitoring HTTP status 200 is not enough—the API can return 200 OK while outputting complete nonsense. I added Prometheus metrics to track semantic similarity scores, grounding status, and token latency so we can detect model quality degradation immediately."*

---

### 5. The Role of a Full-Stack Engineer in the Age of AI

#### Question
> **"If AI tools can generate React components and Node.js APIs in seconds, why do companies still need full-stack engineers? How do you see your value?"**

#### Spoken Answer (Simple English)
> *"AI is an incredible code multiplier, but **typing code was never the hard part of software engineering**. The hard part has always been:
>
> 1. **Understanding the Real Business & Regulatory Problem:**  
>    An AI model doesn't know SEBI investment adviser regulations, client data privacy laws (DPDP), or why recommending a high-risk equity fund to an unassessed client can result in a legal penalty. Translating real-world business constraints into secure code requires human engineering judgment.
> 2. **System Design & Non-Functional Requirements:**  
>    An AI can write a quick endpoint, but it doesn't think about connection pool saturation, MongoDB index performance (like applying the ESR rule on compound indexes to avoid 32MB sort buffer crashes), or preventing race conditions with atomic CAS locks.
> 3. **Maintenance, Debugging & Long-Term Ownership:**  
>    When production systems go down at 2 AM or an unexpected edge case corrupts financial data, an AI cannot take accountability. A human engineer must trace the system, understand the failure domain, and fix the root architectural flaw.
>
> **My perspective:**  
> AI won't replace software engineers, but **engineers who know how to build with AI, verify AI outputs, and design robust distributed systems will replace those who don't.** I view myself as a problem solver who uses AI to deliver secure, production-ready software in half the time."*

---

### Part 2: Core Engineering Behavio-Technical Questions (Without AI)

---

### 6. Handling Critical Production Incidents & Concurrency Bugs

#### Question
> **"Tell me about a critical production bug or race condition you encountered at Savart or in your projects. How did you diagnose it and fix it?"**

#### Spoken Answer (Simple English)
> *"At Savart, we encountered a critical concurrency issue: **simultaneous 401 token refresh storms**.
>
> **The Incident:**  
> When an advisor opened the CRM dashboard, the frontend fired 5 to 6 parallel API calls (clients list, portfolio alerts, risk profile, recent activity). When the user's 15-minute access token expired, all 6 requests returned `401 Unauthorized` at the exact same millisecond. Each request independently attempted to call `/auth/refresh`, which caused race conditions on the cookie, invalidated tokens, and abruptly logged the advisor out in the middle of their work.
>
> **How I Diagnosed It:**  
> By inspecting browser network waterfalls and server logs, I saw multiple overlapping `POST /auth/refresh` requests. The first request rotated the refresh token, causing the subsequent parallel requests to fail with 'invalid token' errors because they used the old token before the new cookie was set.
>
> **The Solution:**  
> I implemented **asynchronous mutex synchronization** in RTK Query (`baseQueryWithReauth` using `async-mutex`):
> 1. When the first 401 occurs, it acquires a mutex lock.
> 2. All other failing 401 requests pause and wait for the lock to release.
> 3. The first request calls `/auth/refresh`, updates the Redux token in RAM, and releases the lock.
> 4. All waiting requests automatically unpause and retry with the fresh token.
>
> This completely eliminated duplicate refresh calls and fixed the logout issue without requiring any backend changes."*

---

### 7. Technical Disagreement & Architectural Evolution

#### Question
> **"Describe a situation where you had a technical disagreement with a team member or proposed an architectural change that met resistance. How did you handle it?"**

#### Spoken Answer (Simple English)
> *"At Savart, we had a debate regarding **how authentication tokens should be handled in our Next.js application**.
>
> **The Conflict:**  
> The existing application was reading JWT tokens from client-side cookies directly in React components and attaching them manually to API calls. A team member felt this was convenient and quick to build. However, I raised concerns because accessing sensitive tokens via client-side JavaScript exposed our users to Cross-Site Scripting (XSS) risks, and client-side token management created hydration mismatches during Server-Side Rendering (SSR).
>
> **How I Handled It:**  
> 1. **Focused on Data & Standards, Not Opinions:** Instead of arguing abstractly, I created a quick proof-of-concept demonstrating how an injected third-party npm package could read the token via `document.cookie`.
> 2. **Proposed a Phased Migration:** I proposed evolving our auth architecture by moving token storage to **`HttpOnly` cookies** handled strictly on the server side via Next.js Route Handlers and middleware.
> 3. **Demonstrated Developer Experience Benefits:** I showed that server-side cookie handling actually simplified the frontend—React components no longer needed custom cookie-reading logic or manual headers because the browser attaches `HttpOnly` cookies automatically.
>
> **The Outcome:**  
> The team agreed, and we migrated our auth layer to server-side cookies, significantly strengthening our security boundary and eliminating SSR hydration bugs."*

---

### 8. Refactoring for Maintainability & Reducing Technical Debt

#### Question
> **"Tell me about a time you identified technical debt and took the initiative to refactor it. What was the impact on developer velocity?"**

#### Spoken Answer (Simple English)
> *"At Savart, across our CRM and onboarding workflows, we had dozens of complex forms—client registration, KYC identity capture, risk appetite questionnaires, and profile updates.
>
> **The Problem:**  
> Each form was built from scratch. Developers were manually writing separate JSX inputs, custom error spans, and duplicate validation functions. Whenever design updated input styles or compliance changed a validation rule, we had to modify 10 different files. It was error-prone and slowed down feature development.
>
> **The Solution:**  
> I took the initiative to design a **reusable, config-driven `FormBuilder`** component using React Hook Form and Yup:
> 1. Developers now define a form as a plain TypeScript configuration object specifying field types, validation rules, default values, and dynamic conditional rendering (e.g. show PAN field only if country is India).
> 2. The FormBuilder automatically handles dirty-state tracking, touch validation, field arrays, and accessibility attributes.
> 3. I paired it with **Storybook documentation** and Vitest automated tests so team members could preview and test inputs in isolation.
>
> **The Impact:**  
> New form screens that previously took two days to write and test could now be built in two hours. It cut form-related bug reports by more than 50% and established a consistent UI pattern across our applications."*

---

### 9. Asynchronous System Design & Managing Long-Running Workflows

#### Question
> **"How do you design systems when an operation takes several seconds and cannot be handled in a normal request-response cycle?"**

#### Spoken Answer (Simple English)
> *"In our Enterprise WealthTech CRM, compiling a comprehensive portfolio recommendation PDF (fetching NAV data, rendering charts, computing tax diffs, and formatting legal disclosures) takes **4 to 6 seconds**.
>
> **The Anti-Pattern:**  
> If an advisor clicks 'Generate PDF' and the HTTP request stays open for 6 seconds while streaming the file through Node.js, it creates two major problems:
> 1. It blocks the Node.js event-loop memory buffer with large 15MB binary streams.
> 2. If the network blips or the user refreshes the tab, the request fails and the advisor clicks generate again, triggering duplicate compilation jobs.
>
> **The Asynchronous Architecture I Built:**  
> 1. **Immediate Job Staging:** When the advisor clicks generate, the endpoint triggers a single-query atomic Compare-And-Swap (CAS) lock in MongoDB:
>    `PortfolioRecommendation.findOneAndUpdate({ _id, status: { $nin: ['GENERATING', 'PDF_GENERATED'] } }, { $set: { status: 'GENERATING' } })`.
> 2. **Instant HTTP 202 Response:** The server returns immediately with status `GENERATING`, unblocking the frontend in under 50 milliseconds.
> 3. **Background Worker Compilation:** An asynchronous worker builds the PDF, uploads it directly to our private AWS S3 bucket, and marks the document status as `PDF_GENERATED` with the S3 file key.
> 4. **Pre-signed URL Delivery:** The frontend polls the status with exponential backoff. Once completed, the backend issues a **15-minute cryptographically signed S3 download URL**. The browser downloads the PDF directly from S3, completely bypassing Node.js RAM.
>
> This design guarantees zero server CPU waste, prevents duplicate jobs, and keeps client financial PDFs private and secure."*

---

### 10. Working Under Tight Deadlines & Balancing Speed vs. Quality

#### Question
> **"How do you prioritize and make trade-offs when working under tight project deadlines? Give a specific example where you had to balance speed versus architectural quality."**

#### Spoken Answer (Simple English)
> *"In wealth-tech software, you cannot compromise on **financial accuracy, security, or regulatory compliance** to meet a deadline. However, you can make smart architectural trade-offs to deliver business value fast without accumulating messy technical debt.
>
> **Real Example (Building the RAG Chatbot):**  
> When building our CRM chatbot, our initial product vision was ambitious: we wanted the chatbot to do two things:
> 1. Answer general mutual fund questions from factsheets (TER, exit loads, risk ratings).
> 2. Answer natural-language queries about a client's private portfolio balances (*'What is Amit's equity split?'*).
>
> With a tight deadline approaching, attempting to build both would have compromised testing and risked hallucinations on real client money.
>
> **The Trade-Off I Made:**  
> * I recognized that client portfolio balances are already served deterministically on the CRM dashboard in under 15 milliseconds. Querying them via an LLM introduced unnecessary hallucination risks on live financial balances.
> * I scoped the active chatbot strictly to **mutual fund factsheet intelligence (Type 2 queries)**, where verified document chunks and our 0.65 Quality Gate guaranteed 100% grounded answers.
> * I preserved the schema design (`clientId` in `RagConversationTurn`) so the portfolio Q&A feature can be safely enabled in the next milestone.
>
> **The Result:**  
> We delivered a rock-solid, SEBI-compliant factsheet assistant on time with zero hallucination liabilities, while keeping the door open for future enhancements."*
