// Supabase Edge Function: auto-checkout
// Invokes public.run_auto_checkout() via service_role for scheduled cron jobs or Super Admin triggers.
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

  const cronSecret = Deno.env.get('AUTO_CHECKOUT_CRON_SECRET')?.trim() ?? '';
  const authHeader = req.headers.get('Authorization') ?? '';
  const isCronAuthorized = cronSecret.length > 0 && authHeader === `Bearer ${cronSecret}`;

  if (!isCronAuthorized) {
    const auth = await verifyCaller(req, cors.headers, true);
    if (!auth.ok) return auth.response;
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await adminClient.rpc('run_auto_checkout');
  if (error) {
    return json(500, { error: error.message || 'Auto check-out failed.' });
  }

  return json(200, { ok: true, result: data });
});
