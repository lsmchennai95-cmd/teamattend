// Shared server-side helpers for TeamAttend privileged Supabase Edge Functions.
import { createClient, type SupabaseClient, type User } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS_ALLOW_HEADERS =
  'authorization, x-client-info, apikey, content-type, x-region, x-supabase-api-version';
const CORS_ALLOW_METHODS = 'POST, OPTIONS';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

const BUILTIN_ALLOWED_ORIGINS = [
  'https://teamattend.pages.dev',
  'http://localhost:5173',
  'http://localhost:3000',
];

export function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const allowed = new Set<string>(BUILTIN_ALLOWED_ORIGINS);
  const combined = [raw ?? '', Deno.env.get('SITE_URL') ?? ''].join(',');
  for (const token of combined.split(',')) {
    const trimmed = token.trim();
    if (!trimmed || trimmed === '*') continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        allowed.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origins
    }
  }
  return allowed;
}

export function resolveCors(req: Request): { allowed: boolean; origin?: string; headers: Record<string, string> } {
  const requestOrigin = req.headers.get('Origin')?.trim() ?? '';
  const allowedOrigins = parseAllowedOrigins(Deno.env.get('ALLOWED_ORIGIN'));
  const baseHeaders: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
    'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
    'Access-Control-Max-Age': '86400',
  };

  if (!requestOrigin) {
    return { allowed: req.method !== 'OPTIONS', headers: baseHeaders };
  }

  let normalizedOrigin = '';
  try {
    normalizedOrigin = new URL(requestOrigin).origin;
  } catch {
    return { allowed: false, headers: baseHeaders };
  }

  if (!allowedOrigins.has(normalizedOrigin)) {
    return { allowed: false, headers: baseHeaders };
  }

  return {
    allowed: true,
    origin: normalizedOrigin,
    headers: {
      ...baseHeaders,
      'Access-Control-Allow-Origin': normalizedOrigin,
    },
  };
}

export function corsPreflightResponse(headers: Record<string, string>): Response {
  return new Response('ok', { status: 200, headers });
}

/**
 * Resolves the strict server-configured `SITE_URL` for invitation & recovery links.
 * Never falls back to request `Origin`; rejects localhost when targeting hosted Supabase.
 */
export function resolveConfiguredSiteUrl(supabaseUrl: string): string {
  const raw = (Deno.env.get('SITE_URL') ?? '').trim().replace(/\/+$/, '');
  if (!raw || raw === '*') {
    throw new Error('SITE_URL secret is not configured.');
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('SITE_URL secret must be a valid URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('SITE_URL secret must use http or https.');
  }

  const supabaseHost = new URL(supabaseUrl).hostname.toLowerCase();
  const isRemoteSupabase = !LOCAL_HOSTS.has(supabaseHost) && !supabaseHost.endsWith('.local');
  const siteHost = parsed.hostname.toLowerCase();
  const isLocalSite = LOCAL_HOSTS.has(siteHost) || siteHost.endsWith('.local');

  if (isRemoteSupabase && (parsed.protocol !== 'https:' || isLocalSite)) {
    throw new Error('SITE_URL must be a public HTTPS URL (localhost is not allowed in production/staging).');
  }

  return parsed.origin;
}

export interface VerifiedCaller {
  user: User;
  adminClient: SupabaseClient;
  supabaseUrl: string;
  role: 'super_admin' | 'admin' | 'employee';
  isActive: boolean;
  isAdmin: boolean;
  isSuperAdmin: boolean;
}

export async function verifyCaller(
  req: Request,
): Promise<{ ok: true; caller: VerifiedCaller } | { ok: false; status: number; code: string; error: string }> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceKey) {
    return {
      ok: false,
      status: 500,
      code: 'SERVER_CONFIG_ERROR',
      error: 'Missing Supabase server environment configuration.',
    };
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Missing or invalid Authorization bearer token.',
    };
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userRes, error: authErr } = await userClient.auth.getUser();
  if (authErr || !userRes.user) {
    return { ok: false, status: 401, code: 'UNAUTHORIZED', error: 'Invalid or expired session.' };
  }

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: callerRole } = await adminClient
    .from('user_roles')
    .select('role')
    .eq('user_id', userRes.user.id)
    .maybeSingle();

  const { data: callerEmp } = await adminClient
    .from('employees')
    .select('account_status')
    .eq('profile_id', userRes.user.id)
    .maybeSingle();

  const role = (callerRole?.role as VerifiedCaller['role'] | undefined) ?? 'employee';
  const isActive = !callerEmp || callerEmp.account_status === 'active';
  const isAdmin = isActive && (role === 'admin' || role === 'super_admin');
  const isSuperAdmin = isActive && role === 'super_admin';

  return {
    ok: true,
    caller: {
      user: userRes.user,
      adminClient,
      supabaseUrl,
      role,
      isActive,
      isAdmin,
      isSuperAdmin,
    },
  };
}
