-- Static POS baseline for tables currently accessed through
-- frontend/static/script/js/core/supabase-api.js and store-tax-settings.js.
-- This does not yet provision the other legacy POS modules; their existing
-- route contracts are not interchangeable with direct table CRUD.
-- The existing public.items table is preserved when present; its current
-- frontend contract uses id, name, item_type, selling_price, track_stock,
-- opening_stock and tax_rate_id.

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  item_type text,
  selling_price numeric not null default 0,
  track_stock boolean not null default true,
  opening_stock numeric not null default 0,
  tax_rate_id text,
  created_at timestamptz not null default now()
);

create table if not exists public.store_tax_settings (
  id integer primary key check (id = 1),
  tax_system text not null default 'none' check (tax_system in ('vat_credit', 'sales_tax', 'none')),
  apply_default_tax boolean not null default false,
  default_tax_rate_id text,
  updated_at timestamptz not null default now()
);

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

grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.items to authenticated;
grant select, insert, update, delete on table public.store_tax_settings to authenticated;
grant select on table public.mpesa_transactions to authenticated;

alter table public.items enable row level security;
alter table public.store_tax_settings enable row level security;
alter table public.mpesa_settings enable row level security;
alter table public.mpesa_transactions enable row level security;

drop policy if exists items_authenticated_manage on public.items;
create policy items_authenticated_manage on public.items
  for all to authenticated using (true) with check (true);

drop policy if exists store_tax_settings_authenticated_manage on public.store_tax_settings;
create policy store_tax_settings_authenticated_manage on public.store_tax_settings
  for all to authenticated using (true) with check (true);

drop policy if exists mpesa_settings_anon_read on public.mpesa_settings;
drop policy if exists mpesa_settings_authenticated_manage on public.mpesa_settings;
drop policy if exists mpesa_transactions_anon_read on public.mpesa_transactions;
drop policy if exists mpesa_transactions_authenticated_read on public.mpesa_transactions;
create policy mpesa_transactions_authenticated_read on public.mpesa_transactions
  for select to authenticated using (true);

insert into public.store_tax_settings (id, tax_system, apply_default_tax, default_tax_rate_id)
values (1, 'none', false, null)
on conflict (id) do nothing;
