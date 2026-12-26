-- =====================================================================
-- Ferretería El Cabo · BILLETES DE DÓLARES Y CAMBIO DE BILLETES
--
-- Correr COMPLETO una vez en Supabase → SQL Editor, ANTES de usar la versión nueva de la app.
-- La versión actual de la app sigue funcionando igual después de correrlo.
--   * No cambia ventas, turnos ni movimientos ya guardados.
--   * Se puede repetir sin problema, antes o después de correcciones_auditoria_1.sql.
-- =====================================================================
begin;

-- 1. Billetes de dólares, guardados por su valor en córdobas a la tasa de C$ 36.60.
--    Quedan active = false a propósito: la versión anterior de la app no los ve y así no los usa al
--    repartir montos en córdobas. La versión nueva los muestra siempre.
insert into public.currency_denominations (value, kind, label, low_threshold, active) values
  (3660.00, 'bill', 'US$ 100', 0, false),
  (1830.00, 'bill', 'US$ 50',  0, false),
  (732.00,  'bill', 'US$ 20',  0, false),
  (366.00,  'bill', 'US$ 10',  0, false),
  (183.00,  'bill', 'US$ 5',   0, false),
  (73.20,   'bill', 'US$ 2',   0, false),
  (36.60,   'bill', 'US$ 1',   0, false)
on conflict (value) do nothing;

-- 2. Los centavos que no existen como moneda suman al monto sin contarse como piezas. Hace falta porque
--    US$ 1 y US$ 2 traen centavos. Es la misma función de correcciones_auditoria_1.sql.
create or replace function public.apply_drawer_breakdown(p_session public.cash_sessions, p_breakdown jsonb, p_sign int)
returns void
language plpgsql security definer set search_path = public as $$
declare
  e jsonb;
  v_value numeric;
  v_qty int;
  v_current int;
begin
  for e in select * from jsonb_array_elements(coalesce(p_breakdown, '[]'::jsonb)) loop
    v_value := (e->>'value')::numeric;
    v_qty := (e->>'qty')::int;
    if v_qty is null or v_qty < 0 then
      raise exception 'Cantidad inválida para la denominación C$ %', v_value;
    end if;
    continue when v_qty = 0;
    if not exists (select 1 from public.currency_denominations where value = v_value) then
      continue when v_value > 0 and v_value < 1;
      raise exception 'Denominación no registrada: C$ %', v_value;
    end if;
    insert into public.cash_drawer_denominations(session_id, branch_id, register_id, denomination, quantity)
    values (p_session.id, p_session.branch_id, p_session.register_id, v_value, 0)
    on conflict (session_id, denomination) do nothing;

    select quantity into v_current from public.cash_drawer_denominations
    where session_id = p_session.id and denomination = v_value for update;

    if v_current + p_sign * v_qty < 0 then
      raise exception 'No hay suficientes piezas de C$ % en gaveta (disponibles: %, requeridas: %)',
        v_value, v_current, v_qty using errcode = 'P0001';
    end if;

    update public.cash_drawer_denominations
    set quantity = quantity + p_sign * v_qty, updated_at = now()
    where session_id = p_session.id and denomination = v_value;
  end loop;
end $$;

-- 3. Cambio de billetes: entran unas piezas y salen otras por el mismo valor.
--    No es venta, entrada ni retiro; queda en Auditoría como 'cash.exchange'. Si hay centavos de
--    diferencia por la tasa del dólar (menos de C$ 1), se registran para que la caja cuadre.
--    Si la gaveta no tiene registradas las piezas entregadas, no se tocan las piezas.
create or replace function public.exchange_cash_bills(
  p_session_id uuid, p_received jsonb, p_delivered jsonb, p_client_uuid uuid
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('cash.movements');
  v_session public.cash_sessions;
  v_in numeric := public.breakdown_total(p_received);
  v_out numeric := public.breakdown_total(p_delivered);
  v_diff numeric := public.breakdown_total(p_received) - public.breakdown_total(p_delivered);
  v_moved boolean;
  v_prev jsonb;
begin
  if p_client_uuid is null then raise exception 'Falta el identificador del cambio'; end if;

  select * into v_session from public.cash_sessions where id = p_session_id for update;
  if v_session.id is null then raise exception 'La sesión de caja no está abierta'; end if;
  if v_session.branch_id <> v_profile.branch_id then raise exception 'Sesión de otra sucursal'; end if;

  -- Reintento tras un corte de internet: se devuelve lo ya guardado, sin repetir el cambio
  select details into v_prev from public.audit_logs
  where action = 'cash.exchange' and entity_id = p_client_uuid::text limit 1;
  if v_prev is not null then return v_prev; end if;

  if v_session.status <> 'open' then raise exception 'La sesión de caja no está abierta'; end if;

  if exists (
    select 1 from jsonb_array_elements(coalesce(p_received, '[]'::jsonb) || coalesce(p_delivered, '[]'::jsonb)) e
    where coalesce((e->>'qty')::int, 0) <= 0
       or not exists (select 1 from public.currency_denominations d where d.value = (e->>'value')::numeric)
  ) then
    raise exception 'Hay un billete o una cantidad no válida en el cambio';
  end if;
  if v_in <= 0 or v_out <= 0 then raise exception 'Indique los billetes que recibe y los que entrega'; end if;
  if abs(v_diff) >= 1 then
    raise exception 'Lo que recibe (C$ %) y lo que entrega (C$ %) deben valer lo mismo', v_in, v_out;
  end if;

  v_moved := not exists (
    select 1
    from (select (e->>'value')::numeric as value, sum((e->>'qty')::int) as qty
          from jsonb_array_elements(p_delivered) e group by 1) o
    left join public.cash_drawer_denominations c on c.session_id = v_session.id and c.denomination = o.value
    where coalesce(c.quantity, 0) < o.qty
  );
  if v_moved then
    perform public.apply_drawer_breakdown(v_session, p_delivered, -1);
    perform public.apply_drawer_breakdown(v_session, p_received, 1);
  end if;

  if v_diff <> 0 then
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id,
            case when v_diff > 0 then 'deposit' else 'withdrawal' end::public.cash_movement_type,
            v_diff, '[]'::jsonb, 'Redondeo por cambio de billete', v_profile.id);
  end if;

  v_prev := jsonb_build_object('amount', v_in, 'received', p_received, 'delivered', p_delivered,
                               'rounding', v_diff, 'pieces_moved', v_moved);
  perform public.write_audit('cash.exchange', 'cash_sessions', p_client_uuid::text, v_prev, v_session.register_id);
  return v_prev;
end $$;

revoke execute on function public.exchange_cash_bills(uuid, jsonb, jsonb, uuid) from public, anon;
grant execute on function public.exchange_cash_bills(uuid, jsonb, jsonb, uuid) to authenticated;

commit;

notify pgrst, 'reload schema';

-- Debe mostrar 7 filas, de US$ 1 a US$ 100
select label as billete, value as valor_en_cordobas
from public.currency_denominations where label like 'US$%' order by value;
