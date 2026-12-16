drop policy if exists "mpesa_settings_anon_read" on public.mpesa_settings;
drop policy if exists "mpesa_transactions_anon_read" on public.mpesa_transactions;

create policy "mpesa_transactions_authenticated_read" on public.mpesa_transactions
  for select to authenticated using (true);
