### 1. End-to-End Middleware Execution Pipeline

```mermaid
flowchart TD
    REQ["Incoming Client Request"] --> SEC["1. Security Headers (helmet, cors)"]
    SEC --> BODY["2. Body Parser (express.json)"]
    BODY --> AUTH["3. authenticate: JWT Verification & User Population"]
    
    AUTH --> CHECK_AUTH{"Valid Bearer Token?"}
    CHECK_AUTH -- "No / Expired" --> ERR_401["HTTP 401 Unauthorized"]
    CHECK_AUTH -- "Yes" --> FLATTEN["In-Memory Flattening: req.user.permissions"]
    
    FLATTEN --> RBAC["4. requirePermission: Fine-Grained RBAC Guard"]
    RBAC --> CHECK_PERM{"Has Required Codename?"}
    CHECK_PERM -- "No" --> ERR_403["HTTP 403 Forbidden"]
    CHECK_PERM -- "Yes" --> IDEMP["5. idempotencyMiddleware: Request Deduplication"]
    
    IDEMP --> CHECK_IDEMP{"Header 'Idempotency-Key' Present?"}
    CHECK_IDEMP -- "Yes & Cached" --> RET_CACHE["Return Cached HTTP Response (200/201)"]
    CHECK_IDEMP -- "No / Fresh Key" --> CTRL["6. Controller & Service Execution"]
    
    CTRL --> AUDIT["7. Audit & Structured Logging (Pino)"]
```

#### Step-by-Step Request Flow
1. **Security & Parsing Layer:**
   - Every request passes through security middleware (`helmet` for HTTP headers, `cors` configured with allowed origins and credentials support) and `express.json()` for payload parsing.
2. **Bearer Authentication (`authenticate`):**
   - Located in [`backend-nodejs/src/common/middleware/authMiddleware.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/common/middleware/authMiddleware.ts).
   - Validates `Authorization: Bearer <accessToken>`.
   - Decodes and verifies the JWT signature and expiration.
   - Fetches the user from MongoDB with populated `role` and `role.permissions`.
   - Flattens permissions into a plain array of string codenames (`req.user.permissions`) and attaches `req.user` to the Express Request object.
3. **Fine-Grained RBAC Guard (`requirePermission`):**
   - Evaluates the incoming route's required permission codenames against `req.user.permissions` in memory using $O(1)$ array lookup.
   - If missing, immediately returns `HTTP 403 Forbidden` before calling any controller.
4. **Idempotency Deduplication (`idempotencyMiddleware`):**
   - Located in [`backend-nodejs/src/common/middleware/idempotencyMiddleware.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/common/middleware/idempotencyMiddleware.ts).
   - For state-mutating requests (`POST`, `PATCH`, `PUT`), checks the `Idempotency-Key` header against MongoDB `IdempotencyKey` collection.
   - If key exists and response is cached, replays the exact response in single-digit milliseconds without re-executing business logic.
   - Automatically cleans up keys after 24 hours via MongoDB TTL index (`expireAfterSeconds: 86400`).

---

### 2. Authentication & JWT Lifecycle (Dual-Token Architecture)

```mermaid
sequenceDiagram
    autonumber
    participant UI as Frontend (Login / RTK Query)
    participant AuthCtrl as authController.ts
    participant DB as MongoDB (User / Role)

    Note over UI,DB: 1. Login Handshake
    UI->>AuthCtrl: POST /auth/login { email, password }
    AuthCtrl->>DB: User.findOne({ email }).select('+password').populate('role')
    DB-->>AuthCtrl: Return user document with bcrypt password hash
    AuthCtrl->>AuthCtrl: bcrypt.compare(password, user.password)
    AuthCtrl->>AuthCtrl: Generate 15-min Access Token & 7-day Refresh Token
    AuthCtrl-->>UI: Set-Cookie: refreshToken (HttpOnly, SameSite=strict) + JSON { accessToken, user, permissions }

    Note over UI,DB: 2. First-Time Login Password Enforcement
    alt user.mustChangePassword === true
        UI->>UI: Redirect to /change-password (Block dashboard access)
        UI->>AuthCtrl: POST /auth/change-password { oldPassword, newPassword }
        AuthCtrl->>DB: Update password hash & set mustChangePassword = false
        AuthCtrl-->>UI: HTTP 200 OK
    end

    Note over UI,DB: 3. Session Termination
    UI->>AuthCtrl: POST /auth/logout
    AuthCtrl-->>UI: Clear Cookie refreshToken and return HTTP 200 OK
```

- **Short-Lived Access Token:** 15 minutes validity. Transmitted in `Authorization: Bearer` header. Kept strictly in frontend Redux RAM memory (never persisted to `localStorage` or `sessionStorage` to prevent XSS exfiltration).
- **Long-Lived Refresh Token:** 7 days validity. Written to an `HttpOnly`, `SameSite: strict`, `Secure` browser cookie. Physically unreadable by client JavaScript.
- **First Login Password Enforcement (`mustChangePassword`):** Newly invited advisors must change their auto-generated temporary password before accessing customer portfolios.

---

### 3. Silent Re-Authentication Mutex (`baseQueryWithReauth`)

Located in [`frontend/src/services/api/baseApi.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/services/api/baseApi.ts):

- **The Race Condition:** When a dashboard renders, multiple API queries fire in parallel (clients list, portfolio alerts, market indices). When the 15-minute access token expires, all parallel requests receive `401 Unauthorized` simultaneously.
- **The Mutex Fix:** An asynchronous mutex lock (`async-mutex`) ensures that **only the first failing request triggers `/auth/refresh`**. All subsequent 401s pause and await the mutex release:
  ```typescript
  if (result.error && result.error.status === 401) {
    if (!mutex.isLocked()) {
      const release = await mutex.acquire();
      try {
        const refreshResult = await baseQuery('/auth/refresh', api, extraOptions);
        if (refreshResult.data) {
          api.dispatch(setCredentials(refreshResult.data));
          result = await baseQuery(args, api, extraOptions); // Retry original
        } else {
          api.dispatch(logout());
        }
      } finally {
        release();
      }
    } else {
      await mutex.waitForUnlock();
      result = await baseQuery(args, api, extraOptions); // Retry after unlock
    }
  }
  ```

---

### 4. Fine-Grained RBAC Middleware (Codename-Driven)

Located in [`backend-nodejs/src/common/middleware/authMiddleware.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/common/middleware/authMiddleware.ts):

- **Codename-Driven, NOT Role-Name Hardcoded:** Routes are protected using granular action codenames like `requirePermission('client:create')` or `requirePermission('review:approve')`. Routes never hardcode role strings like `if (user.role === 'ADVISOR')`.
- **In-Memory Flattening & Attachment:**
  ```typescript
  // Flatten nested permission documents into string codenames
  const permissions = user.role?.permissions?.map((p: any) => p.codename) || [];
  req.user = {
    ...user.toObject(),
    permissions
  };
  ```
- **High-Performance Guard (`requirePermission`):**
  ```typescript
  export const requirePermission = (...requiredPermissions: string[]) => {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.user) {
        return next(new AppError('Unauthorized: User not authenticated', 401));
      }
      const hasPermission = requiredPermissions.some(perm =>
        req.user.permissions.includes(perm)
      );
      if (!hasPermission) {
        return next(new AppError('Forbidden: Missing required permission', 403));
      }
      next();
    };
  };
  ```

---

### 5. Idempotency Middleware (Distributed Locking & Deduplication)

Located in [`backend-nodejs/src/common/middleware/idempotencyMiddleware.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/common/middleware/idempotencyMiddleware.ts):

- **Mechanism:** Intercepts mutating requests containing `Idempotency-Key` header.
- **Atomic Registration:** Inserts a record into `IdempotencyKey` collection with status `IN_PROGRESS`. If key already exists with status `COMPLETED`, returns cached HTTP response code and body immediately.
- **Automated Eviction:** MongoDB TTL index `{ createdAt: 1 }` with `expireAfterSeconds: 86400` automatically purges expired idempotency records after 24 hours.

---

### 6. Unit Tests (4 Most Important Tests)

Located in [`backend-nodejs/tests/unit/authController.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/authController.test.ts) and [`backend-nodejs/tests/unit/authMiddleware.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/authMiddleware.test.ts):

#### Test 1: Successful Login & Cookie Security Attributes (`authController.test.ts`)
* **What it checks:** Confirms valid credentials return HTTP 200 with an access token in JSON and set an `HttpOnly`, `SameSite: strict` refresh cookie with a 7-day expiration.
* **Why it matters:** Ensures tokens are delivered securely, making refresh tokens immune to JavaScript XSS theft and CSRF attacks.

#### Test 2: Token Refresh Without Cookie or for Deactivated User (`authController.test.ts`)
* **What it checks:** Verifies `/auth/refresh` immediately rejects requests missing the cookie with 401, and also blocks validly signed tokens if the user was deleted or disabled in MongoDB.
* **Why it matters:** Proves immediate revocation works without needing a Redis token blacklist.

#### Test 3: Authenticate Middleware Populates Context (`authMiddleware.test.ts`)
* **What it checks:** Verifies that a valid Bearer token triggers user and role population, flattens permission codenames, and attaches `req.user.permissions`.
* **Why it matters:** Guarantees downstream route handlers receive pre-computed permission arrays without executing duplicate database queries.

#### Test 4: Fine-Grained Permission Guard (`requirePermission`) (`authMiddleware.test.ts`)
* **What it checks:** Confirms a user missing the required codename receives HTTP 403 Forbidden, while a user with the matching codename passes through via `next()`. Also verifies multi-permission OR evaluation.
* **Why it matters:** Enforces zero-trust access control at the individual API route boundary.

---

### 7. Trade-offs & Interview Defense

These points directly mirror Section 1, Section 6, and Sections 10.3.1 and 10.3.2 of [`Interview_Prepations_NodeJs.md`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/Interview_Prepations_NodeJs.md):

#### Why This? (Architectural Choices)

1. **Why `HttpOnly` Cookie for Refresh Tokens Instead of `localStorage`?**
   - *XSS Defense:* Any token stored in browser `localStorage` or `sessionStorage` can be exfiltrated by malicious JavaScript if an attacker exploits a Cross-Site Scripting (XSS) vulnerability or a compromised third-party npm package. Setting `httpOnly: true` makes the cookie physically unreadable to client-side scripts, completely preventing token exfiltration.
2. **Why `SameSite: strict` on the Refresh Cookie?**
   - *CSRF Defense:* Protects against Cross-Site Request Forgery. The browser will never attach the refresh cookie to cross-site requests or external link clicks initiated from third-party websites.
3. **Why Short-Lived Access Tokens (15 min) + Database Check on Refresh?**
   - *Stateless Speed vs. Immediate Revocation:* A pure stateless JWT cannot be revoked before it expires unless you run a distributed token blacklist (like Redis). By keeping access tokens short (15 minutes) and verifying the user in MongoDB during `/auth/refresh`, any deactivated advisor or modified role loses access within 15 minutes at most, without requiring an in-memory Redis cluster.
4. **Why Check Permission Codenames (`client:create`) Instead of Hardcoded Role Names (`ADVISOR`)?**
   - *Prevents Code Refactoring on Organizational Changes:* If you hardcode `if (req.user.role === 'ADVISOR')` across 60 route handlers, adding a new organizational role like `SENIOR_ADVISOR` or `TRAINEE_ADVISOR` forces editing every single route file. With permission codenames, admins can create new custom roles in the UI and toggle permission checkboxes with zero backend code changes.
5. **Why Flatten Permissions to `req.user` in Middleware?**
   - *Eliminates Redundant Database Hits:* A single HTTP request often touches multiple guards and controllers. By querying and flattening permissions on `req.user` during initial authentication, all subsequent authorization checks run in Node.js RAM with zero additional database lookups.

#### What If It Breaks? (Edge Cases & Failure Handling)

1. **User Permissions Changed While Logged In:**
   - *What happens:* An administrator promotes an advisor or revokes client access while the advisor is actively working in a session.
   - *How it is handled:* The existing access token retains old permissions for at most 15 minutes. On the next silent refresh, `/auth/refresh` queries MongoDB (`User.findOne().populate('role')`) and embeds the freshly updated permission list into the new access token.
2. **Attacker Forges or Modifies the Refresh Token Cookie:**
   - *What happens:* A malicious user tampers with the cookie signature or alters payload values in the browser.
   - *How it is handled:* `jwt.verify(token, refreshSecret)` detects the cryptographic signature mismatch and immediately throws a `JsonWebTokenError`. The refresh handler catches this and returns HTTP 401 without querying the database.
3. **Expired Refresh Token (User Inactive for > 7 Days):**
   - *What happens:* An advisor returns from vacation after 8 days and opens the dashboard tab.
   - *How it is handled:* `jwt.verify()` detects token expiration (`TokenExpiredError`). The backend returns HTTP 401. The frontend `baseQueryWithReauth` detects the failed refresh, purges the Redux auth slice, and cleanly redirects the advisor to the login screen.
4. **User Account Has No Role Assigned (`user.role = null`):**
   - *What happens:* A newly invited user was created in the database without selecting a role.
   - *How it is handled:* Safe optional chaining `role?.permissions?.map(...) || []` cleanly defaults `permissions` to an empty array `[]`. Protected routes safely reject the request with HTTP 403 rather than throwing null-pointer crashes.
5. **Role Document Exists but Has Zero Permissions:**
   - *What happens:* An admin creates a brand new custom role in the dashboard but has not checked any permission boxes yet.
   - *How it is handled:* The user logs in with `permissions: []`. Every `requirePermission` guard evaluates to `false` and returns a clean HTTP 403 Forbidden response explaining which permission codename was missing.
6. **Client Submits Malformed Authorization Header:**
   - *What happens:* Request header contains `Basic dXNlcjpwYXNz` or a plain string without `Bearer `.
   - *How it is handled:* The prefix check `if (!authHeader || !authHeader.startsWith('Bearer '))` immediately throws HTTP 401 before running any JWT verification or MongoDB lookups.
