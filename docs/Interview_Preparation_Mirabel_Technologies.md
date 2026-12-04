# Interview Preparation Guide: Mirabel Technologies
## Role: Full-Stack Developer – AI Prompt Engineer (GraphQL, Prisma ORM, Node.js, TypeScript, AI-Assisted Development)

---

### Migration Context: The 3 Core Architectural Transitions

To transition this WealthTech platform into the modern architecture required by Mirabel Technologies, three foundational layers are migrated:
1. **Database Layer (Mongoose / MongoDB $\longrightarrow$ Prisma ORM & PostgreSQL):** Moving from unstructured document collections to strongly typed relational data modeling, atomic interactive transactions, and zero-downtime database migrations.
2. **API Layer (Express REST $\longrightarrow$ Apollo Server GraphQL):** Moving from rigid endpoint-based REST routing to a type-safe GraphQL schema, batching nested relations with DataLoader to eliminate the N+1 problem, and modeling errors as first-class Result Unions.
3. **AI Development Workflow (Ad-hoc Coding $\longrightarrow$ Constraint-Driven Prompt Engineering):** Moving from unstructured development to design-led AI coding using `.cursorrules` playbooks, step-by-step Chain-of-Thought prompting, and adversarial security audits.

---

# LAYER 1: Database Layer (Prisma ORM & PostgreSQL)

---

### Step 1.1: Schema Modeling — Soft Delete with Audit Trail

* **The Selected Implementation:** Records are never erased from the database. We use a nullable `deletedAt` timestamp, restrict cascade deletes, and track changes in an immutable audit table.

```prisma
model Customer {
  id           String             @id @default(uuid())
  fullName     String
  email        String             @unique
  assignedRmId String
  assignedRm   User               @relation(fields: [assignedRmId], references: [id], onDelete: Restrict)
  holdings     PortfolioHolding[]
  deletedAt    DateTime?          // null = active, timestamp = soft deleted
  auditLogs    CustomerAuditLog[]
  createdAt    DateTime           @default(now())

  @@index([assignedRmId, deletedAt])
}

model CustomerAuditLog {
  id         String   @id @default(uuid())
  customerId String
  customer   Customer @relation(fields: [customerId], references: [id], onDelete: Restrict)
  action     String   // e.g. "REASSIGN_RM", "SOFT_DELETE"
  changedBy  String   // User ID
  timestamp  DateTime @default(now())
}
```

* **Why it's best:** Hard deletes destroy historical financial data and violate statutory compliance (SEBI/SEC 7-year retention rules).
* **Interview Defense:** *"In financial systems, I never use hard deletes. I implement soft deletes (`deletedAt`) with an immutable audit table and use Prisma Client extensions to automatically filter out deleted records from queries."*

---

### Step 1.2: Query Execution — Strict `select` Projections

* **The Selected Implementation:** Explicitly choose only the required fields instead of using `include`.

```typescript
export async function getActiveClients(rmId: string) {
  return await prisma.customer.findMany({
    where: { assignedRmId: rmId, deletedAt: null },
    select: {
      id: true,
      fullName: true,
      email: true,
      assignedRm: {
        select: { fullName: true, email: true }, // Never leaks passwordHash!
      },
      holdings: {
        select: { currentVal: true },
      },
    },
  });
}
```

* **Why it's best:** `include` fetches entire database rows, creating security leaks (like the RM's password hash) and wasting bandwidth.
* **Interview Defense:** *"I always use `select` instead of `include` to enforce the principle of least privilege at the query level, cutting data payload sizes by over 70%."*

---

### Step 1.3: Transactions — Interactive Callback with Pre-Validation

* **The Selected Implementation:** Wrap multi-table operations in `prisma.$transaction(async (tx) => ...)` with business checks inside.

```typescript
export async function reassignClients(clientIds: string[], newRmId: string, adminId: string) {
  return await prisma.$transaction(async (tx) => {
    // 1. Verify target RM is active
    const rm = await tx.user.findUnique({ where: { id: newRmId } });
    if (!rm || !rm.isActive) throw new Error("Target RM is not active");

    // 2. Atomically update all clients
    await tx.customer.updateMany({
      where: { id: { in: clientIds }, deletedAt: null },
      data: { assignedRmId: newRmId },
    });

    // 3. Insert audit log entries
    await tx.customerAuditLog.createMany({
      data: clientIds.map(id => ({
        customerId: id,
        action: "REASSIGN_RM",
        changedBy: adminId,
      })),
    });
  }, { timeout: 10000 });
}
```

* **Why it's best:** If the server or database crashes on client #80 of 100, the entire operation rolls back cleanly, preventing partial updates.
* **Interview Defense:** *"For critical multi-step operations like reassigning portfolios, I use Interactive Transactions so validations and audit logs execute inside a single atomic boundary."*

---

### Step 1.4: Migrations — "Expand-and-Contract" Pattern

* **The Selected Implementation:** Safely update large tables (500k+ rows) without taking exclusive table locks.

```bash
# 1. Create the migration file without applying it
npx prisma migrate dev --create-only --name add_kyc_status
```

```sql
-- migration.sql
-- Step 1 (Expand): Add as nullable first (instant, 0ms lock)
ALTER TABLE "Customer" ADD COLUMN "kycStatus" VARCHAR(32);

-- Step 2: Backfill existing rows
UPDATE "Customer" SET "kycStatus" = 'VERIFIED' WHERE "kycStatus" IS NULL;

-- Step 3 (Contract): Enforce NOT NULL and build index without locking reads/writes
ALTER TABLE "Customer" ALTER COLUMN "kycStatus" SET NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_customer_kyc" ON "Customer"("kycStatus");
```

* **Why it's best:** Direct migrations lock the table, causing HTTP 504 timeouts for active users.
* **Interview Defense:** *"In production, I follow the Expand-and-Contract pattern: add columns as nullable first, backfill data, and use `CREATE INDEX CONCURRENTLY` to achieve zero-downtime deployments."*

---

# LAYER 2: API Layer (GraphQL & Apollo Server)

---

### Step 2.1: Schema Definition — Schema-First with Automated Codegen

* **The Selected Implementation:** Write `.graphql` schema files and compile them into TypeScript types using `@graphql-codegen`.

```graphql
# src/graphql/schema/customer.graphql
type UserSummary {
  id: ID!
  fullName: String!
}

type Customer {
  id: ID!
  fullName: String!
  email: String!
  assignedRm: UserSummary!
}

type Query {
  myClients: [Customer!]!
}
```

* **Why it's best:** The `.graphql` schema serves as a clear contract between frontend (React) and backend developers. Codegen guarantees 100% type safety in resolvers.
* **Interview Defense:** *"I prefer Schema-First because the GraphQL SDL acts as a clear, language-agnostic contract for frontend React engineers, while GraphQL Codegen guarantees our resolvers stay strictly typed."*

---

### Step 2.2: Resolvers — Batching with Facebook's `DataLoader`

* **The Selected Implementation:** Eliminate the N+1 problem by batching individual field lookups during the event loop tick.

```typescript
import DataLoader from 'dataloader';
import { prisma } from '../../common/database/prismaClient';

// Batches 50 separate lookups into ONE: SELECT * FROM User WHERE id IN (...)
export function createUserLoader() {
  return new DataLoader(async (userIds: readonly string[]) => {
    const users = await prisma.user.findMany({
      where: { id: { in: [...userIds] } },
    });
    const map = new Map(users.map(u => [u.id, u]));
    return userIds.map(id => map.get(id) ?? null);
  });
}

// Field Resolver
export const CustomerResolver = {
  assignedRm: (customer, _, { loaders }) => loaders.userLoader.load(customer.assignedRmId),
};
```

* **Why it's best:** Fetching 50 clients drops from **51 database queries down to just 2 queries**, preventing database CPU saturation.
* **Interview Defense:** *"To solve the GraphQL N+1 problem, I use DataLoader in the request context. It collects all individual field calls in that event loop tick and fires a single batched `WHERE IN` query."*

---

### Step 2.3: Mutation Errors — Result Unions

* **The Selected Implementation:** Return typed error unions instead of throwing raw exceptions.

```graphql
type InvalidScoreError {
  message: String!
  allowedRange: String!
}

union UpdateRiskResult = RiskProfile | InvalidScoreError

type Mutation {
  updateRiskScore(customerId: ID!, score: Int!): UpdateRiskResult!
}
```

```typescript
Mutation: {
  updateRiskScore: async (_, { score, customerId }) => {
    if (score < 0 || score > 100) {
      return { __typename: 'InvalidScoreError', message: 'Score invalid', allowedRange: '0-100' };
    }
    const profile = await prisma.riskProfile.update({ where: { customerId }, data: { score } });
    return { __typename: 'RiskProfile', ...profile };
  }
}
```

* **Why it's best:** The React frontend can write type-safe conditionals (`if (data.updateRiskScore.__typename === 'InvalidScoreError')`) instead of parsing untyped error strings.
* **Interview Defense:** *"I use GraphQL Result Unions for business errors. It treats errors as typed data in the schema rather than untyped exceptions."*

---

### Step 2.4: Security — Query Depth Limiter (`depthLimit(5)`)

* **The Selected Implementation:** Add `graphql-depth-limit` to Apollo Server validation rules.

```typescript
import depthLimit from 'graphql-depth-limit';

const server = new ApolloServer({
  typeDefs,
  resolvers,
  validationRules: [
    depthLimit(5), // Automatically rejects queries nested deeper than 5 levels!
  ],
});
```

* **Why it's best:** Prevents attackers from sending recursive circular queries (e.g. `client -> rm -> clients -> rm...`) that trigger database denial-of-service (DoS) crashes.
* **Interview Defense:** *"I add query depth limiting at the Apollo validation stage to reject circular, resource-exhausting queries before any database resolver executes."*

---

# LAYER 3: AI Prompt Engineering & AI-Assisted Development

---

### Step 3.1: Context Steering — Constraint-Driven `.cursorrules`

* **The Selected Implementation:** Give the AI clear negative constraints ("what NOT to do") to prevent bad code generation.

```markdown
# .cursorrules
## Non-Negotiable Coding Rules:
1. NEVER use `any`. Always use explicit TypeScript types.
2. NEVER use Prisma `include` without `select`. Never leak `passwordHash`.
3. ALWAYS wrap multi-step writes in `prisma.$transaction(async (tx) => ...)`.
4. ALWAYS resolve relational GraphQL fields using `DataLoader` to prevent N+1 issues.
5. In mutations, return Result Unions instead of throwing generic errors.
```

* **Why it's best:** General prompts generate messy code. Negative constraints stop the AI from hallucinating anti-patterns.
* **Interview Defense:** *"I manage AI assistants using constraint-driven `.cursorrules` with explicit negative rules ('NEVER do X'). This forces the AI to output secure, idiomatic code on the first attempt."*

---

### Step 3.2: AI Feature Scaffolding — Step-by-Step Chain-of-Thought (CoT) Prompt

* **The Selected Implementation:** Break feature generation into sequential, logical steps.

```markdown
### TASK: Create "Customer Watchlist" Feature
Follow our `.cursorrules` and generate sequentially:
1. `schema.prisma`: Add `CustomerWatchlist` model with composite key `@@unique([customerId, isin])`.
2. GraphQL Schema: Define `WatchlistItem` and Result Union `AddToWatchlistResult = WatchlistItem | DuplicateError`.
3. Resolver: Implement using Prisma, catching the `P2002` duplicate error code.
4. Unit Test: Write a Vitest test covering success and duplicate prevention.
```

* **Why it's best:** One-shot vague prompts produce broken single-file messes; sequential prompts generate clean, production-ready code with tests.
* **Interview Defense:** *"I use Chain-of-Thought prompts that guide the AI through schema design, GraphQL types, error handling, and unit tests in strict sequence."*

---

### Step 3.3: AI-Assisted Debugging — Execution-Plan-Driven (`EXPLAIN ANALYZE`) Prompt

* **The Selected Implementation:** Feed the actual database query execution plan into the AI.

```markdown
### TASK: Optimize Slow Prisma Query
Under 50 users, this query takes 1,800ms.
PostgreSQL EXPLAIN ANALYZE shows:
"Seq Scan on PortfolioHolding (rows=3,500,000) Filter: customerId = 'xyz'"

1. Identify the missing index from the EXPLAIN output.
2. Provide the exact `@@index` syntax for `schema.prisma`.
3. Refactor the resolver to calculate totals using `prisma.portfolioHolding.aggregate` instead of loading all rows into Node.js memory.
```

* **Why it's best:** The AI doesn't have to guess; it sees the exact table scan and immediately generates the correct index and aggregation query.
* **Interview Defense:** *"When debugging query performance with AI, I provide real `EXPLAIN ANALYZE` outputs. The AI can instantly pinpoint table scans and generate exact indexes."*

---

### Step 3.4: Validating AI Code — Automated CI Gate + Adversarial Review Prompt

* **The Selected Implementation:** Run automated type checks followed by a dedicated AI Security Audit Prompt.

```bash
# Automated local check
npm run typecheck # tsc --noEmit (checks for type leaks)
npm test          # Runs automated Vitest tests
```

```markdown
### Adversarial AppSec Prompt:
"Review this AI-generated GraphQL resolver for:
1. IDOR: Can User A modify Client B who belongs to User C?
2. Financial Precision: Are currency calculations using Decimal or floating points?
3. Missing database transactions.
Flag each issue as CRITICAL, HIGH, or MEDIUM."
```

* **Why it's best:** AI coding tools often forget authorization checks (IDOR) and financial rounding rules.
* **Interview Defense:** *"I never merge AI-generated code blindly. I run strict TypeScript compiler checks and use an adversarial security prompt to catch IDOR vulnerabilities and floating-point errors."*

---

### Fast Interview Summary

* **Prisma:** Use **soft deletes (`deletedAt`)**, **strict `select`** projections, **interactive transactions**, and **expand-and-contract safe migrations**.
* **GraphQL:** Use **Schema-First with Codegen**, **DataLoader for N+1 prevention**, **Result Unions for domain errors**, and **`depthLimit(5)` for DoS security**.
* **AI Prompt Engineering:** Use **constraint-driven `.cursorrules`**, **Chain-of-Thought feature prompts**, **`EXPLAIN ANALYZE` debugging prompts**, and **adversarial security reviews**.
