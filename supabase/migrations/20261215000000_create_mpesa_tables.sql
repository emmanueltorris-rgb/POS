create table if not exists public.mpesa_settings (
  id uuid primary key default gen_random_uuid(),
  branch_id text not null unique,
  enabled boolean not null default false,
  environment text not null default 'sandbox' check (environment in ('sandbox', 'production')),
  shortcode_type text not null default 'paybill' check (shortcode_type in ('paybill', 'till')),
  business_shortcode text not null default '',
  till_number text not null default '',
  consumer_key text not null default '',
  consumer_secret text not null default '',
  passkey text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.mpesa_transactions (
  id uuid primary key default gen_random_uuid(),
  branch_id text not null,
  sale_id text,
  checkout_request_id text not null unique,
  merchant_request_id text,
  amount integer not null,
  phone text not null,
  status text not null default 'pending' check (status in ('pending', 'completed', 'failed')),
  mpesa_receipt_number text,
  result_desc text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.mpesa_settings enable row level security;
alter table public.mpesa_transactions enable row level security;

create policy "mpesa_settings_anon_read" on public.mpesa_settings
  for select to anon, authenticated using (true);

create policy "mpesa_transactions_anon_read" on public.mpesa_transactions
  for select to anon, authenticated using (true);

alter table public.mpesa_transactions replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'mpesa_transactions'
  ) then
    alter publication supabase_realtime add table public.mpesa_transactions;
  end if;
end $$;
