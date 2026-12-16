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
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
};

const json = (body: unknown, status = 200, headers: Record<string,string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });

function normalizePhone(value: unknown) {
  const raw = String(value || '').trim();
  if (!raw || !/^\+?[\d\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('0') && digits.length === 10) digits = `254${digits.slice(1)}`;
  else if (digits.length === 9 && /^[17]/.test(digits)) digits = `254${digits}`;
  return /^254[17]\d{8}$/.test(digits) ? digits : null;
}

function darajaTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${value.year}${value.month}${value.day}${value.hour}${value.minute}${value.second}`;
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  const cors = corsHeaders(origin);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, cors);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) return json({ error: 'Supabase configuration is missing.' }, 500, cors);

  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON body.' }, 400, cors); }

  const branchId = String(body.branchId || body.branch_id || req.headers.get('x-cloudstack-branch-id') || 'default');
  const settingsResponse = await fetch(`${supabaseUrl}/rest/v1/mpesa_settings?branch_id=eq.${encodeURIComponent(branchId)}&select=*`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
  });
  if (!settingsResponse.ok) return json({ error: await settingsResponse.text() }, settingsResponse.status, cors);
  const settingsRows = await settingsResponse.json();
  const config = settingsRows[0];
  if (!config || config.enabled !== true) return json({ error: 'M-Pesa is not enabled for this branch.' }, 409, cors);

  const phone = normalizePhone(body.phone);
  if (!phone) return json({ error: 'Enter a valid Kenyan phone number starting with 07, 01 or 254.' }, 400, cors);

  const amount = Math.round(Number(body.amount));
  if (!Number.isSafeInteger(amount) || amount <= 0) return json({ error: 'M-Pesa requires a positive whole-number KES amount.' }, 400, cors);

  const businessShortcode = String(config.shortcode_type === 'till'
    ? (config.till_number || config.business_shortcode)
    : config.business_shortcode).trim();
  if (!/^\d{5,7}$/.test(businessShortcode)) return json({ error: 'A valid business shortcode or till number is required.' }, 400, cors);
  if (!config.consumer_key || !config.consumer_secret || !config.passkey) return json({ error: 'Complete the Daraja credentials before checkout.' }, 400, cors);

  const authorization = req.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!token) return json({ error: 'Authentication required.' }, 401, cors);
  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${token}` },
  });
  if (!userResponse.ok) return json({ error: 'Invalid or expired Supabase session.' }, 401, cors);

  const darajaOrigin = config.environment === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';

  let tokenResponse;
  try {
    tokenResponse = await fetch(`${darajaOrigin}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${btoa(`${config.consumer_key}:${config.consumer_secret}`)}` },
    });
  } catch {
    return json({ error: 'Could not authenticate with Safaricom.' }, 502, cors);
  }
  if (!tokenResponse.ok) return json({ error: 'Could not authenticate with Safaricom.' }, 502, cors);
  const tokenJson = await tokenResponse.json();
  if (!tokenJson.access_token) return json({ error: 'Safaricom did not return an access token.' }, 502, cors);

  const timestamp = darajaTimestamp();
  const password = btoa(`${businessShortcode}${config.passkey}${timestamp}`);
  const callbackUrl = `${supabaseUrl}/functions/v1/mpesa-callback`;
  const request = {
    BusinessShortCode: businessShortcode,
    Password: password,
    Timestamp: timestamp,
    TransactionType: config.shortcode_type === 'till' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
    Amount: amount,
    PartyA: phone,
    PartyB: businessShortcode,
    PhoneNumber: phone,
    CallBackURL: callbackUrl,
    AccountReference: String(body.saleId || body.sale_id || 'Cloudstack POS').slice(0, 12),
    TransactionDesc: 'Cloudstack POS sale',
  };

  let stkResponse;
  try {
    stkResponse = await fetch(`${darajaOrigin}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenJson.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
  } catch {
    return json({ error: 'Could not confirm the payment request with Safaricom.' }, 502, cors);
  }
  if (!stkResponse.ok) return json({ error: await stkResponse.text() }, 502, cors);
  const result = await stkResponse.json();
  if (String(result.ResponseCode) !== '0' || !result.CheckoutRequestID || !result.MerchantRequestID) {
    return json({ error: result.CustomerMessage || 'Safaricom did not accept the M-Pesa payment request.' }, 502, cors);
  }

  const transaction = {
    branch_id: branchId,
    sale_id: String(body.saleId || body.sale_id || ''),
    checkout_request_id: result.CheckoutRequestID,
    merchant_request_id: result.MerchantRequestID,
    amount,
    phone,
    status: 'pending',
  };
  const insertResponse = await fetch(`${supabaseUrl}/rest/v1/mpesa_transactions`, {
    method: 'POST',
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify(transaction),
  });
  if (!insertResponse.ok) return json({ error: await insertResponse.text() }, insertResponse.status, cors);
  const inserted = (await insertResponse.json())[0] || transaction;

  return json({
    transactionId: inserted.id,
    checkoutRequestId: inserted.checkout_request_id,
    merchantRequestId: inserted.merchant_request_id,
    status: 'pending',
    message: 'M-Pesa request sent. Ask the customer to approve it on their phone.',
  }, 200, cors);
});

export {};
