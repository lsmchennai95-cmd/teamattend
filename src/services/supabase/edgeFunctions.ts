import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js';
import { requireSupabase } from './client';
import { toServiceError } from './realtime';

export class EdgeFunctionCallError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'EdgeFunctionCallError';
    this.status = status;
    this.code = code;
  }
}

interface ParsedFunctionBody {
  error?: string;
  code?: string;
}

async function parseErrorResponse(res: unknown): Promise<{ status: number; body: ParsedFunctionBody }> {
  if (!res || typeof res !== 'object') {
    return { status: 500, body: {} };
  }
  const response = res as { status?: number; clone?: () => Response; json?: () => Promise<unknown> };
  const status = typeof response.status === 'number' ? response.status : 500;
  try {
    const reader = typeof response.clone === 'function' ? response.clone() : response;
    if (typeof reader.json === 'function') {
      const parsed = (await reader.json()) as ParsedFunctionBody | null;
      return { status, body: parsed && typeof parsed === 'object' ? parsed : {} };
    }
  } catch {
    // Non-JSON error body
  }
  return { status, body: {} };
}

function logEdgeError(fnName: string, details: Record<string, unknown>): void {
  if (!import.meta.env.DEV) return;
  console.error(`[supabase][edge-function] ${fnName} failed:`, details);
}

export function formatHttpFunctionError(status: number, body: ParsedFunctionBody, fallback: string): EdgeFunctionCallError {
  const serverMsg = typeof body.error === 'string' ? body.error.trim() : '';
  const serverCode = typeof body.code === 'string' ? body.code : '';

  if (status === 401 || serverCode === 'UNAUTHORIZED') {
    return new EdgeFunctionCallError(
      serverMsg || 'Unauthorized request. Your session may have expired — please sign in again.',
      401,
      serverCode || 'UNAUTHORIZED',
    );
  }
  if (status === 403 || serverCode === 'FORBIDDEN' || serverCode === 'CORS_FORBIDDEN' || serverCode === 'SUPER_ADMIN_PROTECTED') {
    return new EdgeFunctionCallError(
      serverMsg || 'Forbidden: only an active Super Admin can perform this action.',
      403,
      serverCode || 'FORBIDDEN',
    );
  }
  if (status === 404 || serverCode === 'EMPLOYEE_NOT_FOUND') {
    return new EdgeFunctionCallError(
      serverMsg || 'Target employee record was not found.',
      404,
      serverCode || 'EMPLOYEE_NOT_FOUND',
    );
  }
  if (status === 409 || serverCode === 'DATABASE_CONSTRAINT') {
    return new EdgeFunctionCallError(
      serverMsg || 'Database relationship constraint prevented this operation.',
      409,
      serverCode || 'DATABASE_CONSTRAINT',
    );
  }
  if (status >= 500 || serverCode === 'INTERNAL_ERROR') {
    return new EdgeFunctionCallError(
      serverMsg ? `Edge Function internal error (${status}): ${serverMsg}` : `Edge Function internal error (${status}).`,
      status,
      serverCode || 'INTERNAL_ERROR',
    );
  }

  return new EdgeFunctionCallError(serverMsg || fallback, status, serverCode || 'BAD_REQUEST');
}

/**
 * Invokes a Supabase Edge Function with an explicit verified session access token
 * and structured network / CORS / HTTP error classification.
 */
export async function invokeAdminEdgeFunction<T = unknown>(
  fnName: string,
  body: Record<string, unknown>,
  fallbackError: string,
): Promise<T> {
  const client = requireSupabase();

  let invokeOptions: { body: Record<string, unknown>; headers?: Record<string, string> } = { body };
  if (client.auth && typeof client.auth.getSession === 'function') {
    const sessionRes = await client.auth.getSession();
    if (sessionRes && typeof sessionRes === 'object' && 'data' in sessionRes) {
      const token = sessionRes.data?.session?.access_token;
      if (sessionRes.error || !token) {
        throw new EdgeFunctionCallError(
          'Unauthorized request: no active session found. Please sign in again.',
          401,
          'UNAUTHORIZED',
        );
      }
      invokeOptions = {
        body,
        headers: { Authorization: `Bearer ${token}` },
      };
    }
  }

  const { data, error } = await client.functions.invoke(fnName, invokeOptions);

  if (error) {
    const errName = (error as { name?: string }).name ?? '';
    const errMessage = (error as { message?: string }).message ?? '';

    if (
      error instanceof FunctionsFetchError ||
      errName === 'FunctionsFetchError' ||
      /Failed to send a request to the Edge Function/i.test(errMessage)
    ) {
      logEdgeError(fnName, { type: 'FunctionsFetchError', message: errMessage });
      throw new EdgeFunctionCallError(
        `Network or CORS error calling "${fnName}". Confirm the Edge Function is deployed and CORS allows this origin.`,
        0,
        'NETWORK_OR_CORS',
      );
    }

    if (error instanceof FunctionsRelayError || errName === 'FunctionsRelayError') {
      const { status, body: parsed } = await parseErrorResponse((error as { context?: unknown }).context);
      logEdgeError(fnName, { type: 'FunctionsRelayError', status, body: parsed });
      throw new EdgeFunctionCallError(
        parsed.error || `Supabase Edge Function relay error while calling "${fnName}". Try again shortly.`,
        status,
        'RELAY_ERROR',
      );
    }

    if (error instanceof FunctionsHttpError || errName === 'FunctionsHttpError' || 'context' in (error as object)) {
      const { status, body: parsed } = await parseErrorResponse((error as { context?: unknown }).context);
      logEdgeError(fnName, { type: 'FunctionsHttpError', status, body: parsed });
      throw formatHttpFunctionError(status, parsed, fallbackError);
    }

    logEdgeError(fnName, { type: errName || 'UnknownError', message: errMessage });
    throw toServiceError(error, fallbackError);
  }

  if (data && typeof data === 'object' && 'error' in data && data.error) {
    const obj = data as ParsedFunctionBody;
    throw formatHttpFunctionError(400, obj, String(obj.error));
  }

  return data as T;
}
