# Authentication and Authorization

## Authentication Flow

1. User submits credentials on the login page
2. Backend validates credentials and returns an `HttpOnly` cookie containing the access token (and a refresh token cookie)
3. RTK Query is configured with `credentials: 'include'` so all subsequent requests automatically send cookies — no manual token handling in JS
4. On success, the backend also returns `user` (`{ username, name }`) and `permissions` (`string[]`), which are stored in Redux via `setUser` and `setPermissions`
5. User is redirected to the dashboard

**Tokens are never stored in JavaScript** (no `localStorage`, no `sessionStorage`). The browser manages cookie storage and transmission automatically.

## Refresh Flow Diagrams

### 1. App Mount — Session Re-hydration (`App.tsx`)

Runs once on every page load/hard refresh to restore Redux auth state from the existing session cookie.

```mermaid
flowchart TD
    A([App mounts]) --> B{Already on /login?}
    B -- Yes --> C[setIsInitialized to true \nPrevents refresh → 401 → reload loop]
    B -- No --> D{Reload counter\n> 5?}
    D -- Yes --> E[Circuit breaker\nredirect /login?error=loop_detected]
    D -- No --> F[Increment counter\nReset to 0 after 10 s of stability]
    F --> G[POST token/refresh/\nbrowser sends refresh cookie]
    G -- Success --> H[dispatch setUser\ndispatch setPermissions]
    H --> I([setIsInitialized · render app])
    G -- 401 --> J[dispatch logout\nshowErrorToast session expired]
    J --> K([setIsInitialized · RoutesWithGuard → /login])
    G -- Other error --> L[logError]
    L --> K
```

> `isInitialized` gates rendering — the app shows a full-page spinner until this flow completes,
> preventing a flash of protected UI or a premature redirect to `/login`.

---

### 2. Mid-Session — 401 Interceptor (`baseApi.ts`)

Runs automatically whenever any API request returns `401` while the user is already in the app.

```mermaid
flowchart TD
    A([API request → 401]) --> B{URL is /login\nor /token/refresh/?}
    B -- Yes --> C([Return error as-is\nno reauth])
    B -- No --> D{refreshPromise\nalready in-flight?}
    D -- Yes --> E[Await existing\nrefreshPromise]
    D -- No --> F[POST token/refresh/\nStore promise in refreshPromise\nClear on settle]
    F --> E
    E --> G{refreshResult\nhas data?}
    G -- Yes --> H[dispatch setUser\ndispatch setPermissions]
    H --> I[Retry original request]
    I --> J([Return retried result])
    G -- No --> K[dispatch logout\nSave path to sessionStorage]
    K --> L([window.location.href\n→ /workflow/login])
```

> The `refreshPromise` dedup prevents concurrent `401`s from each firing their own refresh,
> which would cause the server to reset the connection and erroneously log the user out.

---

## Token Refresh

When any API request returns `401 Unauthorized`, `baseQueryWithReauth` in `baseApi.ts` intercepts it and:

1. Posts to `token/refresh/` — the browser sends the refresh token cookie automatically
2. On success, dispatches `setUser` and `setPermissions` with the response data, then retries the original request
3. On failure, dispatches `logout()`, saves the current path to `sessionStorage` (for post-login redirect), and hard-navigates to `/workflow/login`

### Race Condition Prevention

Multiple simultaneous `401` responses would each independently trigger a refresh. To prevent this, `baseApi.ts` tracks an in-flight refresh via a module-level `refreshPromise`. If a refresh is already in progress, subsequent `401` handlers wait on the same promise rather than issuing a new request.

The login (`users/employee/token/`) and refresh (`token/refresh/`) endpoints are excluded from this reauth logic.

## Redux Auth State

Managed by `authSlice`:

| Field             | Type                                         | Description                        |
| ----------------- | -------------------------------------------- | ---------------------------------- |
| `user`            | `{ username: string; name: string } \| null` | Currently authenticated user       |
| `permissions`     | `Permissions[]`                              | Flat list of permission strings    |
| `isAuthenticated` | `boolean`                                    | Derived from whether `user` is set |

## Permissions

Permissions are typed as the `Permissions` enum from `@constants/authConstants`. They are a flat list of strings returned by the backend on login and token refresh.

```typescript
function ProtectedComponent() {
  const userPermissions = useSelector(selectUserPermissions);
  const canEdit = userPermissions.includes(Permissions.UPDATE_CUSTOMER);

  if (!canEdit) return <div>You don't have permission to edit</div>;
  return <EditForm />;
}
```

## Logout

`logout()` clears `user`, `permissions`, and `isAuthenticated` from Redux. The actual cookie invalidation happens server-side via the `logout/` endpoint. The client hard-navigates to `/workflow/login` after dispatching `logout()`.

## Best Practices

1. Never read or store auth tokens in JavaScript — cookies are `HttpOnly` and managed by the browser
2. Always validate permissions both client-side (UX) and server-side (enforcement)
3. Use `credentials: 'include'` on all fetch calls (already set globally in `baseApi.ts`)
4. The token refresh race condition guard in `baseApi.ts` is load-bearing — do not remove it

---


# Forms and FormBuilder

Dynamic form generation with validation using FormBuilder component.

## FormBuilder Component

The FormBuilder component simplifies creating forms with react-hook-form and Yup validation.

## Basic Setup

Create these files:

- `constants.ts` - Form schema and fields
- `useFormApi.ts` - API hooks for options
- `FormName.tsx` - Main component

## Form Fields

Supported field types:

- text, email, number
- date, textarea
- singleSelect, multiSelect
- targetGroup, file
- checkbox

## Example

```typescript
import { FormBuilder } from '@components/composites/FormBuilder';

export default function MyForm() {
  const handleSubmit = async (data: FormData) => {
    await submitFormData(data);
  };

  return (
    <FormBuilder
      formValidationSchema={formValidationSchema}
      initialData={initialFormData}
      formFields={formFields}
      onSubmit={handleSubmit}
    />
  );
}
```

## Best Practices

1. Validate early with Yup schemas
2. Group related fields
3. Provide clear labels
4. Use placeholders
5. Handle errors gracefully