### 1. End-to-End Flow Diagram (Frontend to Backend)

```mermaid
sequenceDiagram
    autonumber
    participant UI as Frontend (UserManager / Drawers)
    participant RTK as RTK Query (userManagerApi)
    participant MW as Middleware (authenticate & requirePermission)
    participant Ctrl as Backend Controllers (Group/Role/Permission/User)
    participant DB as MongoDB (groups, roles, permissions, users)

    Note over UI,DB: Stage 1: Department (Group) Setup
    UI->>RTK: 1. Admin opens DepartmentDrawer & submits { name, code, description }
    RTK->>MW: POST /groups (requires 'crmgroup:create')
    MW->>Ctrl: groupController.createGroup
    Ctrl->>DB: Group.create({ name, code, description })
    DB-->>Ctrl: Return created Group document
    Ctrl-->>UI: HTTP 201 Created (Group added to directory)

    Note over UI,DB: Stage 2: Scoped Role Creation
    UI->>RTK: 2. Admin opens RoleDrawer & selects Group { name, groupId, description }
    RTK->>MW: POST /roles (requires 'role:create')
    MW->>Ctrl: roleController.createRole
    Ctrl->>DB: Verify Group exists & Role.create({ name, group: groupId })
    DB-->>Ctrl: Return created Role document
    Ctrl-->>UI: HTTP 201 Created (Role scoped to Department)

    Note over UI,DB: Stage 3: Granular Permission Matrix Assignment
    UI->>RTK: 3. Admin opens RolePermissionsDrawer (fetches GET /permissions)
    RTK->>MW: POST /roles/:id/set-permissions { permissionIds: [...] } (requires 'rolepermission:update')
    MW->>Ctrl: roleController.setRolePermissions
    Ctrl->>DB: Role.findByIdAndUpdate(roleId, { permissions: permissionIds })
    DB-->>Ctrl: Updated Role with permission ObjectId references
    Ctrl-->>UI: HTTP 200 OK (RBAC capabilities assigned to Role)

    Note over UI,DB: Stage 4: Cascading Dropdowns & User Provisioning
    UI->>RTK: 4. Admin opens UserDrawer -> calls GET /groups/dropdown
    RTK->>DB: Fetch active departments
    UI->>RTK: 5. Admin selects Department -> calls GET /roles/dropdown?groupId=...
    RTK->>DB: Fetch roles scoped strictly to selected Group
    UI->>RTK: 6. Admin submits UserDrawer { email, fullName, roleId, groupId, languages }
    RTK->>MW: POST /users (requires 'user:create')
    MW->>Ctrl: userController.createUser -> userService.createUser
    Ctrl->>DB: Check email duplicate & verify role + group exist
    Ctrl->>Ctrl: Auto-generate secure temporary password & hash with bcrypt
    Ctrl->>DB: User.create({ email, fullName, role, group, mustChangePassword: true })
    DB-->>Ctrl: Return provisioned User record
    Ctrl-->>UI: HTTP 201 Created (Employee onboarded with initial login credentials)

    Note over UI,DB: Stage 5: User Directory Management & Status Updates
    UI->>RTK: 7. Admin filters user list or toggles active status
    RTK->>MW: PATCH /users/:id { isActive: false } (requires 'user:update')
    MW->>Ctrl: userController.updateUser
    Ctrl->>DB: User.findByIdAndUpdate(userId, patch, { new: true })
    DB-->>UI: HTTP 200 OK (Cache invalidated via 'User' tag)
```

#### Step-by-Step Flow Breakdown
1. **Organizational Hierarchy Setup (Departments & Groups):**
   - In [`GroupTab.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/user-manager/GroupTab/GroupTab.tsx), an administrator creates operational departments (e.g. *Wealth Advisory Desk*, *Risk & Compliance*, *Operations*) via [`DepartmentDrawer.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/user-manager/GroupTab/DepartmentDrawer.tsx). This posts to `POST /groups` and inserts a [`Group`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/usermanager/models/Group.ts) document in MongoDB.
2. **Department-Scoped Role Definition:**
   - Administrators create functional job titles (e.g. *Senior Portfolio Advisor*, *Compliance Officer*) via [`RoleDrawer.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/user-manager/GroupTab/RoleDrawer.tsx). Every role is explicitly attached to a department (`group` field). MongoDB enforces a compound unique index `{ name: 1, group: 1 }` so different departments can maintain their own specific roles without naming conflicts.
3. **Permission Matrix Configuration:**
   - Clicking a role opens [`RolePermissionsDrawer.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/user-manager/GroupTab/RolePermissionsDrawer.tsx). The frontend loads the master permissions catalogue via `GET /permissions` and displays an interactive matrix categorized by domain (Clients, Portfolios, Risk, Reviews, System).
   - Checking/unchecking permissions dispatches `POST /roles/:id/set-permissions` with `{ permissionIds: [...] }`, updating the role's referenced permissions in MongoDB.
4. **Cascading Dropdowns for Error-Free Assignment:**
   - In [`UserDrawer.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/user-manager/UserTab/UserDrawer.tsx), selecting a department calls `GET /roles/dropdown?groupId=<id>`. This dynamically filters the role dropdown to only display roles belonging to that department, preventing misconfiguration (e.g., assigning a Compliance role to an advisor in the Wealth Advisory Desk).
5. **User Provisioning & First-Time Credential Setup:**
   - Admin submits the employee form (`fullName`, `email`, `roleId`, `groupId`, `languages`).
   - [`userService.createUser`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/usermanager/services/userService.ts) checks for email uniqueness, validates that the chosen role and group exist in MongoDB, auto-generates a secure temporary password, hashes it using `bcrypt` (10 rounds), and saves the user with `mustChangePassword: true`.
6. **User Lifecycle & Audit Maintenance:**
   - Admins can edit profile information, change department/role assignments, or immediately deactivate offboarding employees (`PATCH /users/:id` with `{ isActive: false }`).

---

### 2. Frontend Architecture & State Management

The frontend module is located at [`frontend/src/modules/user-manager/`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/user-manager/):

#### A. Main Navigation Container ([`UserManager.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/user-manager/UserManager.tsx))
- Provides a tabbed navigation interface switching between:
  1. **"Employees & Users" Tab (`UserTab.tsx`):** Employee directory, status filters, search, and user provisioning.
  2. **"Departments & Roles" Tab (`GroupTab.tsx`):** Department directory, department roles, and RBAC permission matrices.

#### B. Employees & Users Management ([`UserTab.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/user-manager/UserTab/UserTab.tsx))
- **`userColumns.tsx`:** Configures table columns displaying full name, email, department badge, role badge, active/inactive status pill, and action buttons (Edit, Toggle Status).
- **`UserDrawer.tsx`:** Slide-out drawer handling user creation and updates. Contains:
  - Form validation for corporate email, names, and phone numbers.
  - Cascading department $\rightarrow$ role selector powered by `useGetGroupsDropdownQuery` and `useGetRolesDropdownQuery`.
  - Multi-select language preference chips (e.g. English, Hindi, Tamil).

#### C. Departments & Roles Management ([`GroupTab.tsx`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/modules/user-manager/GroupTab/GroupTab.tsx))
- **`DepartmentDrawer.tsx`:** Handles creating and editing organizational departments (`name`, `code`, `description`).
- **`RoleDrawer.tsx`:** Handles creating and editing roles scoped to a specific department.
- **`RolePermissionsDrawer.tsx`:** Visual RBAC permission checklist grouped by resource category (e.g., `client:*`, `portfolio:*`, `review:*`, `crmgroup:*`, `role:*`, `user:*`). Allows granular permission toggling and saves via `setRolePermissions` RTK Query mutation.

#### D. RTK Query Data Layer ([`userManagerApi.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/frontend/src/services/api/userManagerApi.ts))
- Injects endpoints into `baseApi` with automated tag-based cache invalidation:
  - Tags: `User`, `Group`, `Role`, `Permission`.
  - Calling `createUser` or `updateUser` automatically invalidates `{ type: 'User', id: 'LIST' }`, causing the table to re-fetch without manual page reloads.
  - Calling `setRolePermissions` invalidates `{ type: 'Role', id }`.

---

### 3. Backend Architecture & Controller Layer

The backend logic resides in [`backend-nodejs/src/modules/usermanager/`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/usermanager/):

#### A. Routing & Granular RBAC Protection ([`userManagerRoutes.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/usermanager/routes/userManagerRoutes.ts))
All routes are guarded with `authenticate` and specific granular permission codenames:
- `GET /groups` $\rightarrow$ `requirePermission('crmgroup:read')`
- `POST /groups` $\rightarrow$ `requirePermission('crmgroup:create')`
- `POST /roles` $\rightarrow$ `requirePermission('role:create')`
- `POST /roles/:id/set-permissions` $\rightarrow$ `requirePermission('rolepermission:update')`
- `GET /users` $\rightarrow$ `requirePermission('user:read')`
- `POST /users` $\rightarrow$ `requirePermission('user:create')`
- `PATCH /users/:id` $\rightarrow$ `requirePermission('user:update')`
- Cascading dropdown routes (`/groups/dropdown`, `/roles/dropdown`, `/users/dropdown`) available to authenticated staff for form population.

#### B. User Service ([`userService.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/usermanager/services/userService.ts))
- **`createUser`:**
  - Validates all required fields (`email`, `fullName`, `groupId`, `roleId`).
  - Checks if a user with the same email already exists (throws `409 Conflict`).
  - Confirms the specified `Group` and `Role` exist in MongoDB (throws `404 Not Found`).
  - Generates a crypto-secure initial password, hashes it using `bcrypt`, and persists the user record with `mustChangePassword: true`.
- **`updateUser`:**
  - Allows patching name, department, role, languages, and active status.
  - Automatically handles case normalization and whitespace trimming.
- **`getAuthenticatedUserProfile`:**
  - Retrieves the currently logged-in user profile with deeply populated `group`, `role`, and `role.permissions`.

#### C. Role & Permission Services ([`roleService.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/usermanager/services/roleService.ts) & [`permissionService.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/usermanager/services/permissionService.ts))
- **`createRole`:** Validates department binding and creates role.
- **`setRolePermissions`:** Validates array of permission ObjectIds and updates `role.permissions` atomically.
- **`getPermissions`:** Returns the full catalogue of permissions grouped by module for UI display.

#### D. Cascading Dropdown Controller ([`dropdownController.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/src/modules/usermanager/controllers/dropdownController.ts))
- **`getRolesDropdown`:** Accepts optional `?groupId=<id>`. If provided, filters roles strictly to that department; otherwise returns all active roles.
- Returns lightweight `{ label, value }` pairs for fast UI rendering.

---

### 4. Schema

The MongoDB schemas supporting User & Access Management are documented in [docs/mern/MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md):
- **`User` Collection (`users`):** [Section C.1 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#1-user-collection-users)
  - Fields: `email` (unique, lowercase, trim), `fullName`, `password` (`select: false`), `isActive`, `mustChangePassword`, `role` (ref `Role`), `group` (ref `Group`), `languages`.
- **`Role` Collection (`roles`):** [Section C.2 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#2-role-collection-roles)
  - Fields: `name`, `group` (ref `Group`), `description`, `permissions` (array of refs to `Permission`).
  - Index: Compound unique `{ name: 1, group: 1 }`.
- **`Permission` Collection (`permissions`):** [Section C.3 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#3-permission-collection-permissions)
  - Fields: `name`, `codename` (unique, e.g. `client:create`, `role:update`), `module`, `description`.
- **`Group` Collection (`groups`):** [Section C.4 in MongoDB.md](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/docs/mern/MongoDB.md#4-group-collection-groups)
  - Fields: `name` (unique), `code` (unique, uppercase), `description`.

---

### 5. Unit Tests (4 Most Important Tests)

Located in [`backend-nodejs/tests/unit/userService.test.ts`](file:///home/rohitimandi/Desktop/Rohit/Personal/Online_Project_Uploads/wealth-tech-crm/backend-nodejs/tests/unit/userService.test.ts):

#### Test 1: Required Field Validation (`createUser`)
* **What it checks:** Confirms that attempting to provision a user without an email, full name, group ID, or role ID immediately throws `AppError(400, 'Email, fullName, groupId, and roleId are required')`.
* **Why it matters:** Prevents corrupted user documents with missing organizational attachments from entering MongoDB.

#### Test 2: Duplicate Email Conflict Detection (`createUser`)
* **What it checks:** Mocks `User.findOne` to return an existing record and verifies that `createUser` throws `AppError(409, "User with email '...' already exists")`.
* **Why it matters:** Enforces business-level uniqueness before hitting the database index, providing user-friendly error messages in the UI.

#### Test 3: Foreign Key Integrity Check on Group & Role (`createUser`)
* **What it checks:** Verifies that if `Group.findById` or `Role.findById` returns `null`, the service throws `AppError(404, 'Specified group/role does not exist')`.
* **Why it matters:** Prevents orphaned references where a user points to non-existent departments or deleted roles.

#### Test 4: Secure Provisioning with Auto-Generated Password (`createUser`)
* **What it checks:** Confirms that when valid data is provided, `User.create` is invoked with an auto-generated password string, languages default to `['English']`, and the created user record is returned.
* **Why it matters:** Guarantees every onboarded employee receives a cryptographically secure initial password without requiring administrators to manually type passwords.

---

### 6. Trade-offs & Interview Defense

These points reflect the core design decisions and failure modes of the User & Access Management module:

#### Why This? (Architectural Choices)

1. **Why Scope Roles to Departments (`{ name: 1, group: 1 }` Compound Index)?**
   - *Autonomous Departmental Administration:* In a wealth management enterprise, different departments often have identical job titles with radically different duties (e.g. an "Associate" in Wealth Advisory needs client and trading rights, whereas an "Associate" in Risk & Compliance only needs audit and read rights). Scoping roles to groups allows department heads to define titles independently without global naming collisions.
2. **Why a Centralized Permission Catalogue Instead of Ad-Hoc Strings?**
   - *Zero Typo Risk & Complete Discoverability:* If developers create authorization checks with arbitrary strings like `"CAN_VIEW_CLIENTS"` in one controller and `"client_read"` in another, permissions become impossible to manage centrally. By enforcing a formal `Permission` catalogue with standardized format (`<module>:<action>`), the UI matrix can dynamically render every capability in the system with zero hardcoded lists.
3. **Why Cascading Dropdowns (`/roles/dropdown?groupId=...`)?**
   - *Defensive Frontend Configuration:* Displaying all 100 enterprise roles in a single dropdown causes cognitive overload and leads administrators to mistakenly assign employees to roles outside their department. Cascading by department guarantees only relevant, valid roles can be selected.
4. **Why Referenced `permissions[]` Array Inside `Role` Document?**
   - *Instant Enterprise-Wide Permission Updates:* Storing permissions on the role rather than duplicating them onto thousands of individual user documents means modifying a role's permissions immediately affects all assigned employees on their next token refresh, without running heavy bulk database updates across the `users` collection.

#### What If It Breaks? (Edge Cases & Failure Handling)

1. **Administrator Attempts to Delete a Department with Active Roles:**
   - *What happens:* Deleting a group could leave roles orphaned without a department.
   - *How it is handled:* The backend checks for child records before deletion; if active roles belong to the group, the request is rejected with `409 Conflict: Cannot delete department with active roles assigned`.
2. **User Account Assigned to a Role That Has Zero Permissions:**
   - *What happens:* An administrator creates a custom role but has not yet checked any boxes in the permission matrix drawer.
   - *How it is handled:* The role's `permissions` array defaults to `[]`. When the user logs in, their flattened permission array is empty. Any protected route they attempt to access returns a clean `403 Forbidden: Missing required permission` without crashing.
3. **Duplicate Email Submitted with Leading/Trailing Spaces or Mixed Case:**
   - *What happens:* Admin enters `" Rohit@wealthtech.com "` while `"rohit@wealthtech.com"` already exists.
   - *How it is handled:* The Mongoose schema enforces `lowercase: true` and `trim: true` on the `email` field, ensuring the query and unique index normalize the string and prevent duplicate account creation.
4. **Administrator Deactivates an Employee Mid-Workday:**
   - *What happens:* An employee is offboarded and admin sets `isActive: false` in `UserDrawer`.
   - *How it is handled:* The user's active access token will expire within 15 minutes. When their browser attempts a silent refresh via `/auth/refresh`, the refresh handler checks `user.isActive === false` in MongoDB and immediately rejects the request with HTTP 401, locking the user out permanently.
5. **Role Selected from Stale Frontend State for Wrong Department:**
   - *What happens:* An admin changes the department dropdown but an API bug passes a previously selected role ID belonging to the old department.
   - *How it is handled:* The backend validation in `userService` verifies that `role.group.toString() === group._id.toString()`. If they do not match, it throws `AppError(400, 'Selected role does not belong to the specified department')`.
