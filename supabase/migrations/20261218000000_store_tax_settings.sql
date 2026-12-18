create table if not exists public.store_tax_settings (
  id integer primary key check (id = 1),
  tax_system text not null default 'none' check (tax_system in ('vat_credit', 'sales_tax', 'none')),
  apply_default_tax boolean not null default false,
  default_tax_rate_id text,
  updated_at timestamptz not null default now()
);

alter table public.store_tax_settings enable row level security;
grant select, insert, update on public.store_tax_settings to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'store_tax_settings'
      and policyname = 'store_tax_settings_authenticated_manage'
  ) then
    create policy "store_tax_settings_authenticated_manage" on public.store_tax_settings
      for all to authenticated using (true) with check (true);
  end if;
end $$;
