// Supabase Edge Function: auto-absent-leave
// Invokes public.run_daily_absent_check() via service_role for scheduled cron jobs
// (00:15 IST = 18:45 UTC daily) or Super Admin manual triggers.
// Secret AUTO_ABSENT_CRON_SECRET lives ONLY in Edge Function secrets.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsPreflightResponse, resolveCors, verifyCaller } from '../_shared/adminCors.ts';

Deno.serve(async (req) => {
  const cors = resolveCors(req);
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors.headers, 'Content-Type': 'application/json' },
    });

  if (req.method === 'OPTIONS') {
    return corsPreflightResponse(req, cors);
  }
  if (!cors.allowed) {
    return json(403, { error: 'Origin not allowed.' });
  }
  if (req.method !== 'POST') {
    return json(405, { error: 'Method not allowed.' });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!supabaseUrl || !serviceRoleKey) {
    return json(500, { error: 'Missing Supabase server configuration.' });
  }

  const cronSecret = Deno.env.get('AUTO_ABSENT_CRON_SECRET')?.trim() ?? '';
  const authHeader = req.headers.get('Authorization') ?? '';
  const isCronAuthorized = cronSecret.length > 0 && authHeader === `Bearer ${cronSecret}`;

  if (!isCronAuthorized) {
    const auth = await verifyCaller(req, cors.headers, true);
    if (!auth.ok) return auth.response;
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await adminClient.rpc('run_daily_absent_check');
  if (error) {
    return json(500, { error: error.message || 'Daily absent check failed.' });
  }

  return json(200, { ok: true, result: data });
});
