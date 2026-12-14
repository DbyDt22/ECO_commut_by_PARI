// Thin wrapper around the exact fetch() pattern already used in
// index.tsx/profile.tsx (same base URL env var, same Bearer header, same
// "Cannot connect to the backend..." message) so every new M1/M2 screen
// doesn't re-type that boilerplate. Still a plain fetch underneath —
// nothing about the underlying request pattern changes.
export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | {
      ok: false;
      status: number;
      message: string;
      unauthorized: boolean;
      code?: string;
      // The rest of the error body (e.g. retryAfterSeconds, attemptsRemaining).
      details?: Record<string, unknown>;
    };

type ApiRequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  token?: string | null;
  body?: unknown;
};

export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<ApiResult<T>> {
  const apiUrl = process.env.EXPO_PUBLIC_API_URL;

  if (!apiUrl) {
    return {
      ok: false,
      status: 0,
      message: 'The API address has not been configured.',
      unauthorized: false,
    };
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  try {
    const response = await fetch(`${apiUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const message =
        typeof (data as { message?: unknown }).message === 'string'
          ? (data as { message: string }).message
          : 'Something went wrong. Please try again.';

      const code = (data as { code?: unknown }).code;

      return {
        ok: false,
        status: response.status,
        message,
        unauthorized: response.status === 401,
        // Machine-readable reason, when the backend sends one (e.g. 'wallet_negative').
        code: typeof code === 'string' ? code : undefined,
        details: data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined,
      };
    }

    return { ok: true, status: response.status, data: data as T };
  } catch (requestError) {
    console.error(`API request failed (${path}):`, requestError);

    return {
      ok: false,
      status: 0,
      message:
        'Cannot connect to the backend. Check your Wi-Fi, API address and backend server.',
      unauthorized: false,
    };
  }
}

// Shared shapes used across several new screens.
export type GeoPoint = { lat: number; lng: number };

export type AuthUser = {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  company: string;
  emailVerified: boolean;
  role: 'rider' | 'driver' | 'admin';
  createdAt: string;
};
