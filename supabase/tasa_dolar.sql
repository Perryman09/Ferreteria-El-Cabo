-- =====================================================================
-- Ferretería El Cabo · TASA DEL DÓLAR AJUSTABLE
--
-- Correr COMPLETO una vez en Supabase → SQL Editor. Requiere cambio_dolares.sql y
-- correcciones_auditoria_1.sql ya instalados. La versión actual de la app sigue funcionando igual.
--   * No cambia ventas, cierres, turnos ni dólares que ya estén en caja.
--   * Se puede repetir sin problema: conserva la tasa que esté configurada.
-- =====================================================================
begin;

do $$ begin
  if to_regprocedure('public.exchange_cash_bills(uuid, jsonb, jsonb, uuid)') is null then
    raise exception 'Primero corra cambio_dolares.sql';
  end if;
end $$;

-- 1. Tasa general (Configuración) y tasa con que se hizo cada venta. En las ventas anteriores queda
--    vacía: se hicieron a C$ 36.60 y así las muestra la app.
alter table public.branches add column if not exists usd_rate numeric(8,4) not null default 36.60;
alter table public.sales add column if not exists usd_rate numeric(8,4);
grant select (usd_rate) on public.sales to authenticated;

-- 2. Registra los 7 billetes con el valor que tienen a esa tasa. Los de tasas anteriores se conservan,
--    porque las gavetas y los cierres guardados los usan. Van active = false, igual que en cambio_dolares.sql.
create or replace function public.register_usd_rate(p_rate numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_rate is null or p_rate < 26 or p_rate > 49 then
    raise exception 'La tasa del dólar debe estar entre 26 y 49';
  end if;
  if exists (select 1 from unnest(array[1, 2, 5, 10, 20, 50, 100]) usd
             where round(usd * p_rate, 2) in (1000, 500, 200, 100, 50, 20, 10, 5, 1)) then
    raise exception 'Con esa tasa un billete de dólares vale igual que uno de córdobas. Use, por ejemplo, 39.99 o 40.01';
  end if;
  insert into public.currency_denominations (value, kind, label, low_threshold, active)
  select round(usd * p_rate, 2), 'bill', 'US$ ' || usd, 0, false
  from unnest(array[1, 2, 5, 10, 20, 50, 100]) usd
  on conflict (value) do nothing;
end $$;
revoke execute on function public.register_usd_rate(numeric) from public, anon, authenticated;

create or replace function public.tg_branch_usd_rate() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.usd_rate is distinct from old.usd_rate then
    perform public.register_usd_rate(new.usd_rate);
    perform public.write_audit('settings.usd_rate', 'branches', new.id::text,
                               jsonb_build_object('before', old.usd_rate, 'after', new.usd_rate));
  end if;
  return new;
end $$;
drop trigger if exists branches_usd_rate on public.branches;
create trigger branches_usd_rate before update of usd_rate on public.branches
  for each row execute function public.tg_branch_usd_rate();

-- 3. Cada venta guarda su tasa: la que ajustó el cajero o, si no la cambió, la general.
create or replace function public.tg_sale_usd_rate() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.usd_rate := coalesce(
    nullif(current_setting('app.usd_rate', true), '')::numeric,
    (select usd_rate from public.branches where id = new.branch_id));
  return new;
end $$;
drop trigger if exists sales_usd_rate on public.sales;
create trigger sales_usd_rate before insert on public.sales
  for each row execute function public.tg_sale_usd_rate();

-- Misma venta de siempre (process_pos_sale), indicando la tasa en p_payload.usd_rate
create or replace function public.process_pos_sale_usd(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_rate numeric := round((p_payload->>'usd_rate')::numeric, 4);
  v_result jsonb;
begin
  perform public.require_permission('pos.sell');
  perform public.register_usd_rate(v_rate);
  perform set_config('app.usd_rate', v_rate::text, true);
  v_result := public.process_pos_sale(p_payload);
  perform set_config('app.usd_rate', '', true);
  return v_result;
end $$;
revoke execute on function public.process_pos_sale_usd(jsonb) from public, anon;
grant execute on function public.process_pos_sale_usd(jsonb) to authenticated;

commit;

notify pgrst, 'reload schema';

select name as sucursal, usd_rate as tasa_del_dolar from public.branches;
