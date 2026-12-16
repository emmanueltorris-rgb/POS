const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ResultCode: 0, ResultDesc: 'Accepted' }), {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  let callback: any = {};
  try { callback = await req.json(); } catch { /* Safaricom payload is invalid but receipt ack must remain stable. */ }

  const stk = callback?.Body?.stkCallback;
  const checkoutRequestId = String(stk?.CheckoutRequestID || '').trim();
  if (supabaseUrl && serviceKey && checkoutRequestId) {
    const rest = `${supabaseUrl}/rest/v1/mpesa_transactions`;
    const findResponse = await fetch(`${rest}?checkout_request_id=eq.${encodeURIComponent(checkoutRequestId)}&select=*`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    });

    if (findResponse.ok) {
      const rows = await findResponse.json();
      const transaction = rows[0];
      if (transaction) {
        const failed = String(stk.ResultCode) !== '0';
        let receipt = '';
        if (!failed) {
          const items = Array.isArray(stk?.CallbackMetadata?.Item) ? stk.CallbackMetadata.Item : [];
          const receiptItem = items.find((item: any) => item?.Name === 'MpesaReceiptNumber');
          receipt = String(receiptItem?.Value || '').trim();
        }

        await fetch(`${rest}?id=eq.${encodeURIComponent(transaction.id)}`, {
          method: 'PATCH',
          headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
          body: JSON.stringify({
            status: failed ? 'failed' : 'completed',
            mpesa_receipt_number: failed ? null : receipt,
            result_desc: String(stk.ResultDesc || (failed ? 'M-Pesa payment failed.' : 'Payment completed.')),
            updated_at: new Date().toISOString(),
          }),
        });
      }
    }
  }

  return new Response(JSON.stringify({ ResultCode: 0, ResultDesc: 'Accepted' }), {
    status: 200,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
});

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Response | Promise<Response>): void };

export {};
