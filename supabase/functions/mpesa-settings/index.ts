declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Response | Promise<Response>): void };

const corsHeaders = (origin: string | null) => {
  const configured = (Deno.env.get('CLOUDFLARE_PAGES_ORIGIN') || Deno.env.get('MPESA_ALLOWED_ORIGINS') || '')
    .split(',').map((value) => value.trim()).filter(Boolean);
  const allowed = origin === 'http://localhost:3001' || origin === 'http://localhost:3000' ||
    (!!origin && /^https:\/\/[^/]+\.pages\.dev$/.test(origin)) ||
    (!!origin && configured.includes(origin));
  return {
    'Access-Control-Allow-Origin': allowed ? (origin as string) : 'null',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cloudstack-branch-id',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
};

const json = (body: unknown, status = 200, headers: Record<string,string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });

const mask = (value: string) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const tail = raw.slice(-4);
  return `****${tail}`;
};

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  const cors = corsHeaders(origin);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) return json({ error: 'Supabase configuration is missing.' }, 500, cors);

  const branchId = req.headers.get('x-cloudstack-branch-id') || 'default';
  const rest = `${supabaseUrl}/rest/v1/mpesa_settings`;

  const authorization = req.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!token) return json({ error: 'Authentication required.' }, 401, cors);
  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${token}` },
  });
  if (!userResponse.ok) return json({ error: 'Invalid or expired Supabase session.' }, 401, cors);

  if (req.method === 'GET') {
    const response = await fetch(`${rest}?branch_id=eq.${encodeURIComponent(branchId)}&select=*`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    });
    if (!response.ok) return json({ error: await response.text() }, response.status, cors);
    const rows = await response.json();
    const row = rows[0] || null;
    if (!row) return json({ enabled: false, environment: 'sandbox', shortcodeType: 'paybill', businessShortcode: '', tillNumber: '', callbackUrl: '', consumerKeyConfigured: false, consumerSecretConfigured: false, passkeyConfigured: false }, 200, cors);
    return json({
      enabled: row.enabled,
      environment: row.environment,
      shortcodeType: row.shortcode_type,
      shortcode_type: row.shortcode_type,
      businessShortcode: row.business_shortcode,
      business_shortcode: row.business_shortcode,
      tillNumber: row.till_number,
      till_number: row.till_number,
      callbackUrl: '',
      consumerKeyMasked: mask(row.consumer_key),
      consumerSecretMasked: mask(row.consumer_secret),
      passkeyMasked: mask(row.passkey),
      consumerKeyConfigured: Boolean(row.consumer_key),
      consumerSecretConfigured: Boolean(row.consumer_secret),
      passkeyConfigured: Boolean(row.passkey),
    }, 200, cors);
  }

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, cors);

  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON body.' }, 400, cors); }

  const existingResponse = await fetch(`${rest}?branch_id=eq.${encodeURIComponent(branchId)}&select=*`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
  });
  if (!existingResponse.ok) return json({ error: await existingResponse.text() }, existingResponse.status, cors);
  const existing = (await existingResponse.json())[0] || {};

  const environment = String(body.environment || existing.environment || 'sandbox').trim();
  const shortcodeType = String(body.shortcodeType || body.shortcode_type || existing.shortcode_type || 'paybill').trim();
  const businessShortcode = String(body.businessShortcode || body.business_shortcode || existing.business_shortcode || '').trim();
  const tillNumber = String(body.tillNumber || body.till_number || existing.till_number || '').trim();

  if (!['sandbox', 'production'].includes(environment)) return json({ error: 'Environment must be sandbox or production.' }, 400, cors);
  if (!['paybill', 'till'].includes(shortcodeType)) return json({ error: 'Shortcode type must be paybill or till.' }, 400, cors);

  const record = {
    branch_id: branchId,
    enabled: body.enabled === true,
    environment,
    shortcode_type: shortcodeType,
    business_shortcode: businessShortcode,
    till_number: tillNumber,
    consumer_key: String(body.consumerKey || body.consumer_key || '').trim() || existing.consumer_key || '',
    consumer_secret: String(body.consumerSecret || body.consumer_secret || '').trim() || existing.consumer_secret || '',
    passkey: String(body.passkey || '').trim() || existing.passkey || '',
    updated_at: new Date().toISOString(),
  };

  const response = await fetch(`${rest}?on_conflict=branch_id`, {
    method: 'POST',
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify(record),
  });
  if (!response.ok) return json({ error: await response.text() }, response.status, cors);

  const savedRows = await response.json();
  const saved = savedRows[0] || record;

  if (body.test === true) {
    if (!saved.consumer_key || !saved.consumer_secret) return json({ error: 'Consumer key and secret are required.' }, 400, cors);
    const originUrl = environment === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
    const tokenResponse = await fetch(`${originUrl}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${btoa(`${saved.consumer_key}:${saved.consumer_secret}`)}` },
    });
    if (!tokenResponse.ok) return json({ error: 'Could not authenticate with Safaricom.' }, 502, cors);
    const token = await tokenResponse.json();
    if (!token.access_token) return json({ error: 'Safaricom did not return an access token.' }, 502, cors);
    return json({ authenticated: true }, 200, cors);
  }

  return json({
    enabled: saved.enabled,
    environment: saved.environment,
    shortcodeType: saved.shortcode_type,
    businessShortcode: saved.business_shortcode,
    tillNumber: saved.till_number,
    consumerKeyConfigured: Boolean(saved.consumer_key),
    consumerSecretConfigured: Boolean(saved.consumer_secret),
    passkeyConfigured: Boolean(saved.passkey),
  }, 200, cors);
});

export {};
