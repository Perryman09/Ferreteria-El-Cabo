-- =====================================================================================
-- MÓDULO DE GASTOS — Ferretería El Cabo
-- Idempotente: se puede correr más de una vez. Pegar TODO en Supabase → SQL Editor y Run.
--
-- · expense_categories: categorías de gasto (con un conjunto inicial).
-- · expenses: gastos. Nunca se borran: se ANULAN con motivo.
-- · Gasto en EFECTIVO pagado desde la caja abierta: registra una SALIDA en cash_movements
--   (tipo «withdrawal»), así el efectivo esperado y el cierre de caja lo reflejan.
--   Al anularlo con la caja aún abierta se registra el reingreso («deposit»).
-- · Permiso nuevo: expenses.manage (el administrador lo tiene siempre; se puede dar a otros
--   roles desde Configuración → Roles y permisos).
-- =====================================================================================

create table if not exists public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  name text not null,
  color text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists expense_categories_name_uq on public.expense_categories(branch_id, lower(btrim(name)));

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  category_id uuid references public.expense_categories(id),
  expense_date timestamptz not null default now(),
  description text not null,
  amount numeric(14,2) not null check (amount > 0),
  payment_method text not null default 'cash' check (payment_method in ('cash', 'card', 'transfer', 'other')),
  paid_from_register boolean not null default false,
  session_id uuid references public.cash_sessions(id),
  cash_movement_id bigint references public.cash_movements(id),
  supplier_id uuid references public.suppliers(id),
  payee text,
  reference text,
  notes text,
  status text not null default 'active' check (status in ('active', 'voided')),
  void_reason text,
  voided_at timestamptz,
  voided_by uuid references public.profiles(id),
  user_id uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists expenses_branch_date_idx on public.expenses(branch_id, expense_date desc);
create index if not exists expenses_category_idx on public.expenses(category_id);
create index if not exists expenses_session_idx on public.expenses(session_id) where session_id is not null;

-- Seguridad (RLS): lectura por sucursal; escritura solo con expenses.manage (las RPC hacen el resto)
alter table public.expense_categories enable row level security;
alter table public.expenses enable row level security;

drop policy if exists expense_categories_read on public.expense_categories;
create policy expense_categories_read on public.expense_categories for select to authenticated
  using (branch_id = public.current_branch_id());
drop policy if exists expense_categories_write on public.expense_categories;
create policy expense_categories_write on public.expense_categories for all to authenticated
  using (branch_id = public.current_branch_id() and public.has_permission('expenses.manage'))
  with check (branch_id = public.current_branch_id() and public.has_permission('expenses.manage'));

drop policy if exists expenses_read on public.expenses;
create policy expenses_read on public.expenses for select to authenticated
  using (branch_id = public.current_branch_id()
         and (public.has_permission('expenses.manage') or public.has_permission('reports.view')));

-- Permiso (documenta el catálogo; el admin ya lo tiene por rol)
insert into public.role_permissions (role, permission) values ('admin', 'expenses.manage')
on conflict do nothing;

-- Categorías iniciales para cada sucursal
insert into public.expense_categories (branch_id, name, color)
select b.id, c.name, c.color
from public.branches b
cross join (values
  ('Servicios básicos', '#2563eb'), ('Alquiler', '#7c3aed'), ('Salarios', '#059669'),
  ('Transporte y combustible', '#d97706'), ('Mantenimiento', '#0891b2'), ('Papelería y útiles', '#64748b'),
  ('Impuestos', '#dc2626'), ('Otros', '#475569')
) as c(name, color)
where not exists (
  select 1 from public.expense_categories e where e.branch_id = b.id and lower(btrim(e.name)) = lower(c.name)
);

-- ─── Registrar gasto ─────────────────────────────────────────────────────────────────
create or replace function public.register_expense(p_payload jsonb)
returns public.expenses
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('expenses.manage');
  v_id uuid := coalesce(nullif(p_payload->>'id', '')::uuid, gen_random_uuid());
  v_amount numeric := round(coalesce((p_payload->>'amount')::numeric, 0), 2);
  v_method text := coalesce(nullif(p_payload->>'payment_method', ''), 'cash');
  v_from_register boolean := coalesce((p_payload->>'paid_from_register')::boolean, false);
  v_session public.cash_sessions;
  v_mov public.cash_movements;
  v_row public.expenses;
begin
  perform public.rpc_write_begin();

  -- Idempotente: si el mismo gasto ya se registró (reintento sin conexión), se devuelve tal cual
  select * into v_row from public.expenses where id = v_id;
  if v_row.id is not null then return v_row; end if;

  if v_amount <= 0 then raise exception 'El monto del gasto debe ser mayor a cero'; end if;
  if coalesce(btrim(p_payload->>'description'), '') = '' then raise exception 'La descripción del gasto es obligatoria'; end if;
  if v_method not in ('cash', 'card', 'transfer', 'other') then raise exception 'Forma de pago inválida'; end if;
  if v_from_register and v_method <> 'cash' then raise exception 'Solo los gastos en efectivo pueden salir de la caja'; end if;

  if v_from_register then
    select * into v_session from public.cash_sessions
     where id = nullif(p_payload->>'session_id', '')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' then
      raise exception 'La caja no está abierta: registre el gasto como «fuera de caja» o abra la caja';
    end if;
    if v_session.branch_id <> v_profile.branch_id then raise exception 'Caja de otra sucursal'; end if;
  end if;

  insert into public.expenses(id, branch_id, category_id, expense_date, description, amount, payment_method,
                              paid_from_register, session_id, supplier_id, payee, reference, notes, user_id)
  values (v_id, v_profile.branch_id, nullif(p_payload->>'category_id', '')::uuid,
          coalesce(nullif(p_payload->>'expense_date', '')::timestamptz, now()),
          btrim(p_payload->>'description'), v_amount, v_method, v_from_register,
          case when v_from_register then v_session.id end,
          nullif(p_payload->>'supplier_id', '')::uuid, nullif(btrim(p_payload->>'payee'), ''),
          nullif(btrim(p_payload->>'reference'), ''), nullif(btrim(p_payload->>'notes'), ''), v_profile.id)
  returning * into v_row;

  if v_from_register then
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'withdrawal', -v_amount, '[]'::jsonb,
            'Gasto: ' || v_row.description, v_profile.id)
    returning * into v_mov;
    update public.expenses set cash_movement_id = v_mov.id where id = v_row.id returning * into v_row;
  end if;

  perform public.write_audit('expense.create', 'expenses', v_row.id::text,
                             jsonb_build_object('amount', v_amount, 'method', v_method, 'from_register', v_from_register,
                                                'description', v_row.description),
                             case when v_from_register then v_session.register_id end);
  return v_row;
end $$;

-- ─── Anular gasto ───────────────────────────────────────────────────────────────────
create or replace function public.void_expense(p_expense_id uuid, p_reason text)
returns public.expenses
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('expenses.manage');
  v_row public.expenses;
  v_session public.cash_sessions;
begin
  perform public.rpc_write_begin();
  if coalesce(btrim(p_reason), '') = '' then raise exception 'Indique el motivo de la anulación'; end if;

  select * into v_row from public.expenses where id = p_expense_id for update;
  if v_row.id is null or v_row.branch_id <> v_profile.branch_id then raise exception 'Gasto no encontrado'; end if;
  if v_row.status = 'voided' then return v_row; end if;

  -- Si salió de una caja que sigue abierta, el efectivo vuelve a la caja
  if v_row.paid_from_register and v_row.session_id is not null then
    select * into v_session from public.cash_sessions where id = v_row.session_id for update;
    if v_session.status = 'open' then
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'deposit', v_row.amount, '[]'::jsonb,
              'Anulación de gasto: ' || v_row.description, v_profile.id);
    end if;
  end if;

  update public.expenses
     set status = 'voided', void_reason = btrim(p_reason), voided_at = now(), voided_by = v_profile.id
   where id = v_row.id
  returning * into v_row;

  perform public.write_audit('expense.void', 'expenses', v_row.id::text,
                             jsonb_build_object('amount', v_row.amount, 'reason', p_reason,
                                                'cash_returned', coalesce(v_session.status = 'open', false)),
                             v_session.register_id);
  return v_row;
end $$;

grant execute on function public.register_expense(jsonb) to authenticated;
grant execute on function public.void_expense(uuid, text) to authenticated;

-- Para que la API vea las tablas y funciones nuevas de inmediato
notify pgrst, 'reload schema';

-- Resultado
select (select count(*) from public.expense_categories) as categorias_de_gasto,
       (select count(*) from public.expenses) as gastos;
