-- =====================================================================
-- Ferretería El Cabo · CORRECCIONES DE LA AUDITORÍA · PASO 2
--
-- Correr SOLO después de publicar la versión nueva de la app y de recargarla en todos los equipos.
-- Impide que un usuario sin permiso lea costos y ganancias por la API. La app los pide por las
-- funciones *_visible(), que los entregan únicamente a quien tiene permiso.
-- Para deshacerlo: grant select on public.products, public.sales, public.sale_items, public.kardex_movements to authenticated;
-- Si más adelante agrega columnas a estas cuatro tablas, vuelva a correr este archivo.
-- =====================================================================
begin;
do $$
declare
  t record;
  v_cols text;
begin
  if to_regprocedure('public.products_visible()') is null then
    raise exception 'Primero corra correcciones_auditoria_1.sql';
  end if;
  for t in select * from (values
    ('products', array['cost']), ('sales', array['cost_total', 'profit_total']),
    ('sale_items', array['unit_cost', 'cost_total']), ('kardex_movements', array['unit_cost'])) x(name, hidden)
  loop
    select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into v_cols
    from information_schema.columns
    where table_schema = 'public' and table_name = t.name and column_name <> all (t.hidden);
    execute format('revoke select on public.%I from anon, authenticated', t.name);
    execute format('grant select (%s) on public.%I to authenticated', v_cols, t.name);
  end loop;
end $$;
commit;
notify pgrst, 'reload schema';
select 'Costos y ganancias protegidos' as resultado;
