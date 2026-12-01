import { baseApi } from './baseApi';
import { ENDPOINTS } from '@/constants/endpoints';
import { setCredentials, setAuthInitialized, logout } from '@/store/slices/authSlice';
import type { AuthResponse, LoginPayload } from '@/definitions/authTypes';

function extractCredentials(data: AuthResponse) {
  const token = data.accessToken || data.access_token || '';
  const user = data.user || {
    id: data.email || '1',
    email: data.email || '',
    role: data.role,
  };
  return {
    user,
    accessToken: token,
    permissions: data.permissions || [],
  };
}

export const authApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    login: builder.mutation<AuthResponse, LoginPayload>({
      query: (credentials) => ({
        url: ENDPOINTS.LOGIN,
        method: 'POST',
        body: credentials,
      }),
      async onQueryStarted(_args, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          dispatch(setCredentials(extractCredentials(data)));
        } catch {
          // Failure handled by component / error banner
        }
      },
    }),

    refreshSession: builder.mutation<AuthResponse, void>({
      query: () => ({
        url: ENDPOINTS.REFRESH,
        method: 'POST',
      }),
      async onQueryStarted(_args, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          dispatch(setCredentials(extractCredentials(data)));
        } catch {
          dispatch(setAuthInitialized());
        }
      },
    }),

    logoutServer: builder.mutation<{ message?: string }, void>({
      query: () => ({
        url: ENDPOINTS.LOGOUT,
        method: 'POST',
      }),
      async onQueryStarted(_args, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
        } finally {
          dispatch(logout());
          dispatch(baseApi.util.resetApiState());
        }
      },
    }),
  }),
});

export const {
  useLoginMutation,
  useRefreshSessionMutation,
  useLogoutServerMutation,
} = authApi;
