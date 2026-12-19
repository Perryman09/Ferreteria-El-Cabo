-- Entradas y retiros de efectivo solo con el monto (sin exigir denominaciones).
-- Si el desglose viene vacío, se usa p_amount y no se tocan las piezas de la gaveta.
-- Ejecutar una vez en el SQL Editor de Supabase.

drop function if exists public.register_cash_movement(uuid, text, jsonb, text);

create or replace function public.register_cash_movement(
  p_session_id uuid, p_type text, p_breakdown jsonb, p_reason text, p_amount numeric default null
) returns public.cash_movements
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('cash.movements');
  v_session public.cash_sessions;
  v_pieces numeric := coalesce(public.breakdown_total(coalesce(p_breakdown, '[]'::jsonb)), 0);
  v_amount numeric;
  v_breakdown jsonb := coalesce(p_breakdown, '[]'::jsonb);
  v_row public.cash_movements;
begin
  if p_type not in ('deposit', 'withdrawal') then raise exception 'Tipo de movimiento inválido'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'El motivo es obligatorio'; end if;

  if v_pieces > 0 then
    v_amount := v_pieces;
  else
    v_amount := round(coalesce(p_amount, 0), 2);
    v_breakdown := '[]'::jsonb;
  end if;
  if v_amount <= 0 then raise exception 'Indique el monto del movimiento'; end if;

  select * into v_session from public.cash_sessions where id = p_session_id for update;
  if v_session.id is null or v_session.status <> 'open' then raise exception 'La sesión de caja no está abierta'; end if;
  if v_session.branch_id <> v_profile.branch_id then raise exception 'Sesión de otra sucursal'; end if;

  -- Solo se mueven piezas de la gaveta cuando el movimiento trae desglose
  if v_pieces > 0 then
    perform public.apply_drawer_breakdown(v_session, v_breakdown, case when p_type = 'deposit' then 1 else -1 end);
  end if;

  insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
  values (v_session.id, v_session.branch_id, v_session.register_id, p_type::public.cash_movement_type,
          case when p_type = 'deposit' then v_amount else -v_amount end, v_breakdown, p_reason, v_profile.id)
  returning * into v_row;

  perform public.write_audit('cash.' || p_type, 'cash_movements', v_row.id::text,
                             jsonb_build_object('amount', v_amount, 'reason', p_reason, 'breakdown', v_breakdown),
                             v_session.register_id);
  return v_row;
end $$;

grant execute on function public.register_cash_movement(uuid, text, jsonb, text, numeric) to authenticated;

notify pgrst, 'reload schema';
