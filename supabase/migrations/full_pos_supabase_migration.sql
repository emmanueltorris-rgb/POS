-- Static POS baseline for tables accessed through
-- frontend/static/script/js/core/supabase-api.js and store-tax-settings.js.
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

create table if not exists public.categories (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  image text not null default '',
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.customers (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  phone text not null default '',
  email text not null default '',
  address text not null default '',
  balance numeric not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.branches (
  id text primary key,
  name text not null default 'Main Branch',
  cash_register_enable boolean not null default false,
  register_data jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.items add column if not exists category_id text;

create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  sales_id text not null unique,
  idempotency_key text not null unique,
  branch_id text not null default '',
  customer_id text,
  customer_name text not null default '',
  customer_address text not null default '',
  customer_phone text not null default '',
  customer_email text not null default '',
  sales_total numeric not null default 0,
  sales_sub_total numeric not null default 0,
  tax numeric not null default 0,
  discount numeric not null default 0,
  payment_mode text not null default '',
  payment_method text not null default '',
  payment_amount numeric not null default 0,
  cash_received numeric not null default 0,
  change_due numeric not null default 0,
  payment_description text not null default '',
  payment_status text not null default 'recorded',
  mpesa_receipt_number text,
  checkout_request_id text,
  unpaid text not null default 'false',
  multi_payment jsonb not null default '{}'::jsonb,
  register_id text not null default '',
  tip_amount numeric not null default 0,
  sale_date text not null default '',
  sale_process text not null default '',
  table_number text not null default '',
  person_count text not null default '',
  dine_type text not null default '',
  source_quote_id text not null default '',
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.sales add column if not exists mpesa_receipt_number text;
alter table public.sales add column if not exists checkout_request_id text;
alter table public.sales add column if not exists payment_method text not null default '';
alter table public.sales add column if not exists payment_amount numeric not null default 0;
alter table public.sales add column if not exists cash_received numeric not null default 0;
alter table public.sales add column if not exists change_due numeric not null default 0;

create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  item_id uuid,
  line_id text,
  item_name text not null default '',
  item_quantity numeric not null check (item_quantity > 0),
  item_price numeric not null default 0,
  item_unit text not null default '',
  item_discount numeric not null default 0,
  item_discount_percentage numeric not null default 0,
  total_amount numeric not null default 0,
  item_available_quantity numeric not null default 0,
  track_inventory boolean not null default false,
  barcode_id text not null default '',
  category_id text not null default '',
  category_name text not null default '',
  supplier_id text not null default '',
  supplier_name text not null default '',
  gst numeric not null default 0,
  item_price_total numeric not null default 0,
  item_description text not null default '',
  modifiers jsonb not null default '[]'::jsonb,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.inventory_operations (
  id text primary key,
  client_id text not null unique,
  branch_id text not null default '',
  mode text not null check (mode in ('count', 'receive', 'damage', 'loss')),
  state text not null default 'prepared' check (state in ('prepared', 'applying', 'complete', 'cancelled', 'conflict')),
  reason text not null,
  actor text not null default '',
  created_by uuid default auth.uid(),
  lines jsonb not null default '[]'::jsonb,
  applied jsonb not null default '[]'::jsonb,
  conflicts jsonb not null default '[]'::jsonb,
  approval_required boolean not null default false,
  cancellation jsonb,
  created_at timestamptz not null default now(),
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

create or replace function public.create_pos_sale(p_payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_existing public.sales%rowtype;
  v_sale public.sales%rowtype;
  v_line jsonb;
  v_sale_uuid uuid := gen_random_uuid();
  v_customer_id text := nullif(v_payload->>'customer_id', '');
  v_item_id uuid;
  v_quantity numeric;
  v_stock numeric;
  v_track_stock boolean;
  v_payment_mode text := coalesce(v_payload->>'payment_mode', '');
  v_payment_method text := coalesce(nullif(v_payload->>'payment_method', ''), '');
  v_payment_amount numeric := coalesce(nullif(v_payload->>'payment_amount', '')::numeric, 0);
  v_cash_received numeric := coalesce(nullif(v_payload->>'cash_received', '')::numeric, 0);
  v_change_due numeric := coalesce(nullif(v_payload->>'change_due', '')::numeric, 0);
  v_sales_total numeric := coalesce(nullif(v_payload->>'sales_total', '')::numeric, 0);
  v_payment_status text;
  v_key text := nullif(v_payload->>'idempotencyKey', '');
begin
  if auth.uid() is null then
    raise exception 'Authentication is required to save a sale.';
  end if;
  if jsonb_typeof(v_payload->'items') is distinct from 'array' then
    raise exception 'Sale items must be a list.';
  end if;
  if jsonb_array_length(v_payload->'items') = 0 then
    raise exception 'Add at least one item to the sale.';
  end if;
  if v_key is null then
    raise exception 'A sale submission ID is required.';
  end if;

  if v_payment_method = '' then
    v_payment_method := case
      when regexp_replace(lower(v_payment_mode), '[^a-z]', '', 'g') like '%mpesa%' then 'mpesa'
      when regexp_replace(lower(v_payment_mode), '[^a-z]', '', 'g') = 'cash' then 'cash'
      else lower(v_payment_mode)
    end;
  end if;
  if not (v_payload ? 'payment_amount') then
    select coalesce(sum(
      case when value ~ '^[0-9]+([.][0-9]+)?$' then value::numeric else 0 end
    ), 0)
    into v_payment_amount
    from jsonb_each_text(
      case when jsonb_typeof(v_payload->'multi_payment') = 'object'
        then v_payload->'multi_payment' else '{}'::jsonb end
    );
  end if;
  v_payment_status := case
    when v_payment_method = 'mpesa' then 'pending'
    when v_sales_total > 0 and v_payment_amount >= v_sales_total then 'paid'
    when v_payment_amount > 0 then 'partial'
    else 'unpaid'
  end;

  select * into v_existing from public.sales where idempotency_key = v_key;
  if found then
    return to_jsonb(v_existing);
  end if;

  if v_customer_id is null
     and coalesce(v_payload->>'create_customer_on_save', 'false') in ('true', '1')
     and nullif(btrim(v_payload->>'customer_name'), '') is not null then
    insert into public.customers (name, phone, email, address)
    values (
      btrim(v_payload->>'customer_name'),
      coalesce(v_payload->>'customer_phone', ''),
      coalesce(v_payload->>'customer_email', ''),
      coalesce(v_payload->>'customer_address', '')
    )
    returning id into v_customer_id;
  end if;

  insert into public.sales (
    id, sales_id, idempotency_key, branch_id, customer_id, customer_name,
    customer_address, customer_phone, customer_email, sales_total,
    sales_sub_total, tax, discount, payment_mode, payment_method, payment_amount,
    cash_received, change_due, payment_description, payment_status, unpaid,
    multi_payment, register_id, tip_amount, sale_date,
    sale_process, table_number, person_count, dine_type, source_quote_id, payload
  ) values (
    v_sale_uuid, v_sale_uuid::text, v_key, coalesce(v_payload->>'branch_id', ''),
    v_customer_id, coalesce(v_payload->>'customer_name', ''),
    coalesce(v_payload->>'customer_address', ''), coalesce(v_payload->>'customer_phone', ''),
    coalesce(v_payload->>'customer_email', ''),
    coalesce(nullif(v_payload->>'sales_total', '')::numeric, 0),
    coalesce(nullif(v_payload->>'sales_sub_total', '')::numeric, 0),
    coalesce(nullif(v_payload->>'tax', '')::numeric, 0),
    coalesce(nullif(v_payload->>'payment_descriptiondiscount', '')::numeric, 0),
    v_payment_mode, v_payment_method, v_payment_amount, v_cash_received, v_change_due,
    coalesce(v_payload->>'payment_description', ''), v_payment_status,
    coalesce(v_payload->>'unpaid', 'false'),
    coalesce(v_payload->'multi_payment', '{}'::jsonb),
    coalesce(v_payload->>'register_id', ''),
    coalesce(nullif(v_payload->>'tip_amount', '')::numeric, 0),
    coalesce(v_payload->>'date', ''), coalesce(v_payload->>'sale_process', ''),
    coalesce(v_payload->>'table_number', ''), coalesce(v_payload->>'person_count', ''),
    coalesce(v_payload->>'dine_type', ''), coalesce(v_payload->>'source_quote_id', ''),
    v_payload
  ) returning * into v_sale;

  for v_line in select value from jsonb_array_elements(v_payload->'items')
  loop
    v_quantity := nullif(v_line->>'item_quantity', '')::numeric;
    if v_quantity is null or v_quantity <= 0 then
      raise exception 'Sale quantities must be greater than zero.';
    end if;
    v_item_id := nullif(v_line->>'item_id', '')::uuid;
    v_track_stock := false;
    if v_item_id is not null then
      select track_stock, opening_stock into v_track_stock, v_stock
      from public.items where id = v_item_id for update;
      if not found then
        raise exception 'A sale item no longer exists.';
      end if;
      if coalesce(v_track_stock, false) then
        if coalesce(v_stock, 0) < v_quantity then
          raise exception 'Insufficient stock for item %.', coalesce(v_line->>'item_name', v_item_id::text);
        end if;
        update public.items
        set opening_stock = coalesce(opening_stock, 0) - v_quantity
        where id = v_item_id;
      end if;
    end if;

    insert into public.sale_items (
      sale_id, item_id, line_id, item_name, item_quantity, item_price, item_unit,
      item_discount, item_discount_percentage, total_amount, item_available_quantity,
      track_inventory, barcode_id, category_id, category_name, supplier_id,
      supplier_name, gst, item_price_total, item_description, modifiers, payload
    ) values (
      v_sale_uuid, v_item_id, nullif(v_line->>'line_id', ''),
      coalesce(v_line->>'item_name', ''), v_quantity,
      coalesce(nullif(v_line->>'item_price', '')::numeric, 0),
      coalesce(v_line->>'item_unit', ''),
      coalesce(nullif(v_line->>'item_discount', '')::numeric, 0),
      coalesce(nullif(v_line->>'item_discount_percentage', '')::numeric, 0),
      coalesce(nullif(v_line->>'total_amount', '')::numeric, 0),
      coalesce(nullif(v_line->>'item_available_quantity', '')::numeric, 0),
      coalesce(v_track_stock, false), coalesce(v_line->>'barcode_id', ''),
      coalesce(v_line->>'category_id', ''), coalesce(v_line->>'category_name', ''),
      coalesce(v_line->>'supplier_id', ''), coalesce(v_line->>'supplier_name', ''),
      coalesce(nullif(v_line->>'gst', '')::numeric, 0),
      coalesce(nullif(v_line->>'item_price_total', '')::numeric, 0),
      coalesce(v_line->>'item_description', ''),
      coalesce(v_line->'modifiers', '[]'::jsonb), v_line
    );
  end loop;

  return to_jsonb(v_sale);
end;
$$;

create or replace function public.confirm_inventory_operation(p_operation_id text, p_branch_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_operation public.inventory_operations%rowtype;
  v_line jsonb;
  v_item_id uuid;
  v_expected bigint;
  v_quantity bigint;
  v_stock numeric;
  v_track_stock boolean;
  v_conflicts jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required to confirm inventory changes.';
  end if;

  select * into v_operation
  from public.inventory_operations
  where id = p_operation_id and branch_id = coalesce(p_branch_id, '')
  for update;
  if not found then
    raise exception 'Inventory operation not found.';
  end if;
  if v_operation.state in ('complete', 'cancelled') then
    return to_jsonb(v_operation);
  end if;
  if v_operation.state not in ('prepared', 'conflict') then
    raise exception 'This inventory operation cannot be confirmed.';
  end if;

  for v_line in
    select value from jsonb_array_elements(v_operation.lines)
    order by value->>'itemId'
  loop
    v_item_id := (v_line->>'itemId')::uuid;
    v_expected := coalesce((v_line->>'expected')::bigint, 0);
    v_quantity := coalesce((v_line->>'quantity')::bigint, 0);
    select opening_stock, track_stock into v_stock, v_track_stock
    from public.items where id = v_item_id for update;
    if not found
       or coalesce(v_track_stock, false) is not true
       or round(coalesce(v_stock, 0) * 1000)::bigint <> v_expected
       or (v_operation.mode in ('damage', 'loss') and coalesce(v_stock, 0) * 1000 < v_quantity) then
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('itemId', v_item_id::text));
    end if;
  end loop;

  if jsonb_array_length(v_conflicts) > 0 then
    update public.inventory_operations
    set state = 'conflict', conflicts = v_conflicts, updated_at = now()
    where id = p_operation_id and branch_id = coalesce(p_branch_id, '')
    returning * into v_operation;
    return to_jsonb(v_operation);
  end if;

  for v_line in select value from jsonb_array_elements(v_operation.lines)
  loop
    v_item_id := (v_line->>'itemId')::uuid;
    v_quantity := (v_line->>'quantity')::bigint;
    update public.items
    set opening_stock = case v_operation.mode
      when 'count' then v_quantity::numeric / 1000
      when 'receive' then coalesce(opening_stock, 0) + v_quantity::numeric / 1000
      else coalesce(opening_stock, 0) - v_quantity::numeric / 1000
    end
    where id = v_item_id;
  end loop;

  update public.inventory_operations
  set state = 'complete',
      applied = coalesce((select jsonb_agg(value->>'itemId') from jsonb_array_elements(lines)), '[]'::jsonb),
      conflicts = '[]'::jsonb,
      updated_at = now()
  where id = p_operation_id and branch_id = coalesce(p_branch_id, '')
  returning * into v_operation;
  return to_jsonb(v_operation);
end;
$$;

create or replace function public.cancel_inventory_operation(
  p_operation_id text,
  p_branch_id text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_operation public.inventory_operations%rowtype;
  v_reason text := nullif(btrim(p_reason), '');
begin
  if auth.uid() is null then
    raise exception 'Authentication is required to cancel inventory changes.';
  end if;
  select * into v_operation
  from public.inventory_operations
  where id = p_operation_id and branch_id = coalesce(p_branch_id, '')
  for update;
  if not found then
    raise exception 'Inventory operation not found.';
  end if;
  if v_operation.state = 'cancelled' then
    return to_jsonb(v_operation);
  end if;
  if v_operation.state not in ('prepared', 'conflict') then
    raise exception 'This inventory operation cannot be cancelled.';
  end if;
  if v_reason is not null and length(v_reason) > 500 then
    raise exception 'Cancellation reasons must be 500 characters or fewer.';
  end if;
  update public.inventory_operations
  set state = 'cancelled',
      cancellation = jsonb_build_object(
        'actor', auth.uid()::text,
        'at', now(),
        'reason', coalesce(v_reason, 'Cancelled before confirmation')
      ),
      updated_at = now()
  where id = p_operation_id and branch_id = coalesce(p_branch_id, '')
  returning * into v_operation;
  return to_jsonb(v_operation);
end;
$$;

create or replace function public.complete_pos_mpesa_sale(
  p_sale_id text,
  p_checkout_request_id text,
  p_receipt text
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_sale public.sales%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required to update a sale.';
  end if;
  if not exists (
    select 1
    from public.mpesa_transactions
    where sale_id = p_sale_id
      and checkout_request_id = p_checkout_request_id
      and status = 'completed'
      and mpesa_receipt_number = p_receipt
  ) then
    raise exception 'No completed M-Pesa transaction matches this sale.';
  end if;
  update public.sales
  set payment_status = 'paid',
      payment_method = 'mpesa',
      payment_amount = sales_total,
      mpesa_receipt_number = p_receipt,
      checkout_request_id = p_checkout_request_id
  where id::text = p_sale_id or sales_id = p_sale_id
  returning * into v_sale;
  if not found then
    raise exception 'Sale not found.';
  end if;
  return to_jsonb(v_sale);
end;
$$;

grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.items to authenticated;
grant select, insert, update, delete on table public.store_tax_settings to authenticated;
grant select, insert, update, delete on table public.categories to authenticated;
grant select, insert, update, delete on table public.customers to authenticated;
grant select, insert, update, delete on table public.branches to authenticated;
grant select, insert, update, delete on table public.sales to authenticated;
grant select, insert, update, delete on table public.sale_items to authenticated;
grant select, insert, update, delete on table public.inventory_operations to authenticated;
grant select on table public.mpesa_transactions to authenticated;
grant execute on function public.create_pos_sale(jsonb) to authenticated;
grant execute on function public.confirm_inventory_operation(text, text) to authenticated;
grant execute on function public.cancel_inventory_operation(text, text, text) to authenticated;
grant execute on function public.complete_pos_mpesa_sale(text, text, text) to authenticated;

alter table public.items enable row level security;
alter table public.store_tax_settings enable row level security;
alter table public.categories enable row level security;
alter table public.customers enable row level security;
alter table public.branches enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.inventory_operations enable row level security;
alter table public.mpesa_settings enable row level security;
alter table public.mpesa_transactions enable row level security;

drop policy if exists items_authenticated_manage on public.items;
create policy items_authenticated_manage on public.items
  for all to authenticated using (true) with check (true);

drop policy if exists store_tax_settings_authenticated_manage on public.store_tax_settings;
create policy store_tax_settings_authenticated_manage on public.store_tax_settings
  for all to authenticated using (true) with check (true);

drop policy if exists categories_authenticated_manage on public.categories;
create policy categories_authenticated_manage on public.categories
  for all to authenticated using (true) with check (true);

drop policy if exists customers_authenticated_manage on public.customers;
create policy customers_authenticated_manage on public.customers
  for all to authenticated using (true) with check (true);

drop policy if exists branches_authenticated_manage on public.branches;
create policy branches_authenticated_manage on public.branches
  for all to authenticated using (true) with check (true);

drop policy if exists sales_authenticated_manage on public.sales;
create policy sales_authenticated_manage on public.sales
  for all to authenticated using (true) with check (true);

drop policy if exists sale_items_authenticated_manage on public.sale_items;
create policy sale_items_authenticated_manage on public.sale_items
  for all to authenticated using (true) with check (true);

drop policy if exists inventory_operations_authenticated_manage on public.inventory_operations;
drop policy if exists inventory_operations_authenticated_read on public.inventory_operations;
drop policy if exists inventory_operations_authenticated_prepare on public.inventory_operations;
create policy inventory_operations_authenticated_read on public.inventory_operations
  for select to authenticated using (true);
create policy inventory_operations_authenticated_prepare on public.inventory_operations
  for insert to authenticated with check (
    created_by = auth.uid()
    and state = 'prepared'
    and case when jsonb_typeof(lines) = 'array' then jsonb_array_length(lines) > 0 else false end
    and applied = '[]'::jsonb
  );

drop policy if exists mpesa_settings_anon_read on public.mpesa_settings;
drop policy if exists mpesa_settings_authenticated_manage on public.mpesa_settings;
drop policy if exists mpesa_transactions_anon_read on public.mpesa_transactions;
drop policy if exists mpesa_transactions_authenticated_read on public.mpesa_transactions;
create policy mpesa_transactions_authenticated_read on public.mpesa_transactions
  for select to authenticated using (true);

insert into public.store_tax_settings (id, tax_system, apply_default_tax, default_tax_rate_id)
values (1, 'none', false, null)
on conflict (id) do nothing;

insert into public.branches (id, name, cash_register_enable, register_data)
values ('main', 'Main Branch', false, '[]'::jsonb)
on conflict (id) do nothing;
