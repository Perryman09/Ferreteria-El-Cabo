-- =====================================================================================
-- BORRAR VENTAS IMPORTADAS — Ferretería El Cabo
-- Elimina SOLO las ventas que entraron por «Importar ventas» (nota «Importada: …»), con sus
-- líneas, pagos y la caja histórica de importación. NO toca las ventas hechas en el POS.
-- Si al importar se marcó «descontar stock», el stock se devuelve con un movimiento de ajuste
-- (el kardex no se puede borrar: queda el historial de salida y la entrada que la revierte).
--
-- Pegar TODO el archivo en Supabase → SQL Editor y Run. Al final muestra el resumen.
-- Para revisar antes sin borrar nada, corre solo el bloque «VISTA PREVIA».
-- =====================================================================================

-- VISTA PREVIA (solo lectura)
select
  (select count(*) from public.sales where notes like 'Importada:%')                         as ventas_importadas_a_borrar,
  (select coalesce(sum(total), 0) from public.sales where notes like 'Importada:%')         as total_c$,
  (select count(*) from public.sales where notes is null or notes not like 'Importada:%')   as ventas_pos_que_se_conservan,
  (select count(*) from public.kardex_movements k
     where k.reference_type = 'sale'
       and k.reference_id in (select id from public.sales where notes like 'Importada:%'))  as movimientos_stock_a_revertir,
  (select count(*) from public.sale_returns r
     where r.sale_id in (select id from public.sales where notes like 'Importada:%'))       as devoluciones_relacionadas;

-- BORRAR
do $$
declare
  k record;
  v_sales int;
begin
  perform set_config('app.rpc', 'on', true);

  -- 1) Devolver el stock si la importación lo había descontado
  for k in
    select km.product_id, sum(km.quantity) as qty
    from public.kardex_movements km
    where km.reference_type = 'sale'
      and km.movement_type = 'sale'
      and km.reference_id in (select id from public.sales where notes like 'Importada:%')
    group by km.product_id
  loop
    perform public.move_stock(k.product_id, abs(k.qty), 'adjustment_in', 'sale_import_undo', null,
                              'Reversión de ventas importadas por error', false);
  end loop;

  -- 2) Devoluciones ligadas (si hubiera)
  delete from public.sale_return_items ri
  using public.sale_returns r
  where ri.return_id = r.id
    and r.sale_id in (select id from public.sales where notes like 'Importada:%');
  delete from public.sale_returns
  where sale_id in (select id from public.sales where notes like 'Importada:%');

  -- 3) Ventas (líneas y pagos se borran en cascada)
  delete from public.sales where notes like 'Importada:%';
  get diagnostics v_sales = row_count;

  -- 4) Caja histórica creada por la importación, si ya no tiene ventas
  begin
    delete from public.cash_sessions cs
    where cs.closing_notes = 'IMPORTACION_VENTAS'
      and not exists (select 1 from public.sales s where s.session_id = cs.id);
  exception when foreign_key_violation then
    raise notice 'La caja histórica de importación se conserva (tiene otros registros ligados).';
  end;

  raise notice 'Ventas importadas eliminadas: %', v_sales;
end $$;

-- RESULTADO
select
  (select count(*) from public.sales where notes like 'Importada:%') as ventas_importadas_restantes,
  (select count(*) from public.sales)                                as ventas_totales_restantes;
