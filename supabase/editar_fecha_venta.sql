-- =====================================================================================
-- EDITAR FECHA DE VENTA — Ferretería El Cabo
-- Idempotente: se puede correr más de una vez. Pegar TODO en Supabase → SQL Editor y Run.
--
-- · Solo el ADMINISTRADOR puede cambiar la fecha de una venta ya registrada
--   (p. ej. una venta que se olvidó ingresar el día que ocurrió).
-- · Cambia sales.created_at y la fecha de sus pagos (sale_payments), así reportes,
--   dashboard e historial la cuentan en la nueva fecha.
-- · NO mueve la venta de sesión de caja: el cierre de caja donde se cobró no cambia.
-- · No se permiten fechas futuras. El motivo es obligatorio y queda en auditoría.
-- =====================================================================================

create or replace function public.update_sale_date(p_sale_id uuid, p_new_date timestamptz, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission(null);
  v_sale public.sales;
begin
  if v_profile.role <> 'admin' then
    raise exception 'Solo el administrador puede cambiar la fecha de una venta' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'El motivo es obligatorio'; end if;
  if p_new_date is null then raise exception 'Fecha inválida'; end if;
  if p_new_date > now() + interval '5 minutes' then raise exception 'La fecha no puede ser futura'; end if;

  select * into v_sale from public.sales where id = p_sale_id and branch_id = v_profile.branch_id for update;
  if v_sale.id is null then raise exception 'Venta no encontrada'; end if;

  perform public.rpc_write_begin();
  update public.sales set created_at = p_new_date where id = v_sale.id;
  update public.sale_payments set created_at = p_new_date where sale_id = v_sale.id;

  perform public.write_audit('sales.date_changed', 'sales', v_sale.id::text,
    jsonb_build_object('folio', v_sale.folio, 'old_date', v_sale.created_at, 'new_date', p_new_date,
                       'reason', btrim(p_reason)),
    v_sale.register_id);

  return public.sale_document(v_sale.id);
end $$;

grant execute on function public.update_sale_date(uuid, timestamptz, text) to authenticated;

notify pgrst, 'reload schema';
