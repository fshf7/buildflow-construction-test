-- =====================================================================================
-- R1, пункт 1: права управляющего на деньги (D1, В-2) и прораба на бригады (D4, В-3).
-- ТЗ 1.0: FR-CASH-08, FR-ACT-01, FR-ACT-03; решения владельца 05.12.2026 (Д-115).
--
-- D1: управляющий видел кассы, распределения оплат и отчёт касс всей организации (политики
--     смотрели только право, не объект), а строки без объекта (project_id is null) проходили
--     проверку private.can() для любого. Теперь строки без объекта видит только тот, у кого есть
--     право finance.view_unassigned (бухгалтер, кассир, администратор; владелец — в пункте 4),
--     строки объекта — только участник этого объекта.
-- D4: прораб создавал и правил любую бригаду организации и выбирал любую бригаду в акте. Теперь
--     прораб — только бригады, где он ответственный (crews.foreman_member_id); управляющий
--     (право crews.manage_all) — все. Массовый импорт бригад — только с crews.manage_all.
-- =====================================================================================

-- -------------------------------------------------------------------------------------
-- 1. Каталог прав: + finance.view_unassigned, + crews.manage_all (остальное — как было)
-- -------------------------------------------------------------------------------------
create or replace function private.permission_catalog()
returns table (role_code text, role_name text, perm_code text)
language sql immutable set search_path = '' as $$
  with roles(code, name) as (values
    ('accountant', 'Материальный бухгалтер'),
    ('warehouse', 'Заведующий складом'),
    ('cashier', 'Кассир'),
    ('foreman', 'Прораб'),
    ('project_manager', 'Управляющий проектом'),
    ('org_admin', 'Администратор организации')
  ), grants(role_code, perm) as (values
    ('accountant', 'projects.view'), ('accountant', 'catalog.manage'),
    ('accountant', 'purchase_requests.view'), ('accountant', 'purchase_requests.review'),
    ('accountant', 'prices.view'), ('accountant', 'supplier_invoices.view'),
    ('accountant', 'supplier_invoices.manage'), ('accountant', 'stock.view'),
    ('accountant', 'goods_receipts.approve_correction'), ('accountant', 'payables.view'),
    ('accountant', 'payment_requests.view'), ('accountant', 'payment_requests.approve'),
    ('accountant', 'cash.view'), ('accountant', 'finance.view_unassigned'), ('accountant', 'crews.view'), ('accountant', 'work_acts.view'),
    ('accountant', 'tasks.view'), ('accountant', 'reports.view'), ('accountant', 'audit.view'),
    ('accountant', 'opening_balances.manage'),
    ('accountant', 'cash.reverse_approve'), ('accountant', 'cash.reversals_report'),

    ('warehouse', 'projects.view'), ('warehouse', 'purchase_requests.view'),
    ('warehouse', 'purchase_requests.manage'),
    ('warehouse', 'supplier_invoices.view'), ('warehouse', 'stock.view'),
    ('warehouse', 'goods_receipts.post'), ('warehouse', 'material_issues.post'),
    ('warehouse', 'tasks.execute'),
    -- Д-111: заявка на услугу (необязательная) — склад и прораб, согласует управляющий.
    ('warehouse', 'service_requests.create'),

    ('cashier', 'projects.view'), ('cashier', 'supplier_invoices.view'), ('cashier', 'payables.view'),
    ('cashier', 'payment_requests.view'), ('cashier', 'payment_requests.create'),
    ('cashier', 'cash.view'), ('cashier', 'finance.view_unassigned'), ('cashier', 'cash.post'), ('cashier', 'cash.reverse'),
    ('cashier', 'cash_accounts.manage'), ('cashier', 'crews.view'), ('cashier', 'work_acts.view_approved'),
    ('cashier', 'tasks.execute'), ('cashier', 'reports.view'),

    ('foreman', 'projects.view'), ('foreman', 'stock.view_own_crews'), ('foreman', 'crews.view'),
    ('foreman', 'crews.manage'), ('foreman', 'work_acts.view'), ('foreman', 'work_acts.create'),
    ('foreman', 'tasks.execute'), ('foreman', 'service_requests.create'),

    ('project_manager', 'projects.view'), ('project_manager', 'projects.manage'),
    ('project_manager', 'purchase_requests.view'), ('project_manager', 'prices.view'),
    ('project_manager', 'supplier_invoices.view'), ('project_manager', 'stock.view'),
    ('project_manager', 'payables.view'), ('project_manager', 'payment_requests.view'),
    ('project_manager', 'cash.view'), ('project_manager', 'crews.view'),
    -- TODO(TZ-open): кто устанавливает договорные тарифы (Д-69) — пока управляющий.
    ('project_manager', 'crews.manage'), ('project_manager', 'crews.manage_all'), ('project_manager', 'work_rates.manage'),
    ('project_manager', 'work_acts.view'),
    ('project_manager', 'work_acts.approve'), ('project_manager', 'tasks.view'),
    ('project_manager', 'tasks.manage'), ('project_manager', 'reports.view'),
    -- Д-100: нормативы расхода материалов (план объекта) задаёт управляющий.
    ('project_manager', 'norms.manage'),
    ('project_manager', 'service_requests.approve'),
    ('project_manager', 'audit.view'),

    ('org_admin', 'projects.view'), ('org_admin', 'projects.manage'),
    ('org_admin', 'members.manage'), ('org_admin', 'catalog.manage'),
    ('org_admin', 'cash_accounts.manage'), ('org_admin', 'finance.view_unassigned'), ('org_admin', 'payment_requests.view'),
    ('org_admin', 'payment_requests.approve_payroll'), -- TODO(TZ-open): Д-13, зарплаты и выплаты вне актов
    ('org_admin', 'audit.view'), ('org_admin', 'opening_balances.manage'),
    ('org_admin', 'cash.reversals_report')
  )
  select r.code, r.name, g.perm from roles r join grants g on g.role_code = r.code
$$;

insert into public.permissions (organization_id, role_id, code)
select r.organization_id, r.id, c.perm_code
from public.roles r join private.permission_catalog() c on c.role_code = r.code
on conflict (role_id, code) do nothing;

-- -------------------------------------------------------------------------------------
-- 2. Видимость финансовых строк: право + (объект → доступ к объекту; без объекта → особое право)
-- -------------------------------------------------------------------------------------
create function private.can_scoped(p_org uuid, p_project uuid, p_perm text) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.has_permission(p_org, p_perm)
     and case when p_project is null then private.has_permission(p_org, 'finance.view_unassigned')
              else private.has_project_access(p_org, p_project) end
$$;
revoke all on function private.can_scoped(uuid, uuid, text) from public, anon;
grant execute on function private.can_scoped(uuid, uuid, text) to authenticated;

drop policy cash_accounts_select on public.cash_accounts;
create policy cash_accounts_select on public.cash_accounts for select to authenticated
  using (private.can_scoped(organization_id, project_id, 'cash.view')
         or private.can_scoped(organization_id, project_id, 'cash_accounts.manage'));

drop policy cash_transactions_select on public.cash_transactions;
create policy cash_transactions_select on public.cash_transactions for select to authenticated
  using (private.can_scoped(organization_id, project_id, 'cash.view'));

-- Распределение видно, если видна его операция (подзапрос идёт через RLS операций).
drop policy cash_transaction_allocations_select on public.cash_transaction_allocations;
create policy cash_transaction_allocations_select on public.cash_transaction_allocations for select to authenticated
  using (private.has_permission(organization_id, 'cash.view')
         and exists (select 1 from public.cash_transactions t where t.id = cash_transaction_id));

drop policy payment_requests_select on public.payment_requests;
create policy payment_requests_select on public.payment_requests for select to authenticated
  using (private.can_scoped(organization_id, project_id, 'payment_requests.view'));

drop policy payables_select on public.payables;
create policy payables_select on public.payables for select to authenticated
  using (private.can_scoped(organization_id, project_id, 'payables.view'));

-- -------------------------------------------------------------------------------------
-- 3. Бригады: прораб — только свои (D4)
-- -------------------------------------------------------------------------------------
drop policy crews_insert on public.crews;
create policy crews_insert on public.crews for insert to authenticated
  with check (private.has_permission(organization_id, 'crews.manage')
              and (private.has_permission(organization_id, 'crews.manage_all')
                   or foreman_member_id = private.member_id(organization_id)));

drop policy crews_update on public.crews;
create policy crews_update on public.crews for update to authenticated
  using (private.has_permission(organization_id, 'crews.manage')
         and (private.has_permission(organization_id, 'crews.manage_all')
              or foreman_member_id = private.member_id(organization_id)))
  with check (private.has_permission(organization_id, 'crews.manage')
              and (private.has_permission(organization_id, 'crews.manage_all')
                   or foreman_member_id = private.member_id(organization_id)));

drop policy crew_members_insert on public.crew_members;
create policy crew_members_insert on public.crew_members for insert to authenticated
  with check (private.has_permission(organization_id, 'crews.manage')
              and (private.has_permission(organization_id, 'crews.manage_all')
                   or exists (select 1 from public.crews c
                              where c.id = crew_id and c.foreman_member_id = private.member_id(organization_id))));

drop policy crew_members_update on public.crew_members;
create policy crew_members_update on public.crew_members for update to authenticated
  using (private.has_permission(organization_id, 'crews.manage')
         and (private.has_permission(organization_id, 'crews.manage_all')
              or exists (select 1 from public.crews c
                         where c.id = crew_id and c.foreman_member_id = private.member_id(organization_id))))
  with check (private.has_permission(organization_id, 'crews.manage')
              and (private.has_permission(organization_id, 'crews.manage_all')
                   or exists (select 1 from public.crews c
                              where c.id = crew_id and c.foreman_member_id = private.member_id(organization_id))));

-- Акт: бригада — своя (управляющий — любая). Остальное тело — как в 20261017000000.
create or replace function public.save_work_act_draft(
  p_id uuid, p_project_id uuid, p_crew_id uuid, p_doc_date date, p_period_from date, p_period_to date,
  p_note text, p_lines jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := private.project_org(p_project_id);
  v_doc public.work_completion_acts;
begin
  perform private.require(private.can(v_org, p_project_id, 'work_acts.create'), 'BF_FORBIDDEN', '42501');
  perform private.require(exists (select 1 from public.crews where id = p_crew_id and organization_id = v_org
                                  and is_active), 'BF_CREW_INACTIVE');
  -- D4 (В-3): прораб работает только со своими бригадами; управляющий — со всеми.
  perform private.require(
    private.has_permission(v_org, 'crews.manage_all')
    or exists (select 1 from public.crews where id = p_crew_id and organization_id = v_org
                 and foreman_member_id = private.member_id(v_org)),
    'BF_FORBIDDEN', '42501');

  select * into v_doc from public.work_completion_acts where id = p_id for update;
  if found then
    perform private.require(v_doc.organization_id = v_org and v_doc.project_id = p_project_id
                            and v_doc.created_by = (select auth.uid()), 'BF_FORBIDDEN', '42501');
    perform private.require(v_doc.status = 'DRAFT', 'BF_DOCUMENT_LOCKED');
    update public.work_completion_acts
       set crew_id = p_crew_id, doc_date = coalesce(p_doc_date, doc_date), period_from = p_period_from,
           period_to = p_period_to, note = nullif(trim(p_note), '')
     where id = p_id
    returning * into v_doc;
  else
    insert into public.work_completion_acts (id, organization_id, project_id, crew_id, doc_date, period_from,
      period_to, note)
    values (p_id, v_org, p_project_id, p_crew_id, coalesce(p_doc_date, private.today()), p_period_from,
      p_period_to, nullif(trim(p_note), ''))
    returning * into v_doc;
  end if;
  perform private.fill_work_act_lines(v_doc, p_lines);
  return p_id;
end $$;

-- Импорт бригад — массовая операция: только с crews.manage_all. Остальное — как в 20261018000100.
create or replace function public.import_catalog(p_org uuid, p_kind text, p_key uuid, p_rows jsonb, p_mode text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_cached jsonb;
  v_result jsonb;
  v_errors jsonb := '[]';
  v_row jsonb;
  v_n int;
  v_id uuid;
  v_unit uuid;
  v_foreman uuid;
  v_created int := 0;
  v_updated int := 0;
  v_skipped int := 0;
begin
  perform private.require(p_kind in ('materials', 'suppliers', 'crews') and p_mode in ('skip', 'update'),
                          'BF_INVALID_ARGUMENT');
  perform private.require(private.has_permission(p_org,
                            case p_kind when 'crews' then 'crews.manage_all' else 'catalog.manage' end),
                          'BF_FORBIDDEN', '42501');
  perform private.require(jsonb_typeof(p_rows) = 'array' and jsonb_array_length(p_rows) between 1 and 5000,
                          'BF_IMPORT_SIZE');
  v_cached := private.idempotency_begin(p_org, p_key, 'import_catalog:' || p_kind, null);
  if v_cached is not null then return v_cached; end if;

  -- 1. Проверка всех строк до записи (обязательные поля, ссылки, дубли внутри файла).
  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_n := coalesce((v_row ->> 'row')::int, 0);
    if private.norm(v_row ->> 'name') is null then
      v_errors := v_errors || jsonb_build_object('row', v_n, 'message', 'не указано название');
    end if;
    if p_kind = 'materials' and not exists (
         select 1 from public.units_of_measure u
         where u.organization_id = p_org and private.norm(u.code) = private.norm(v_row ->> 'unit_code')) then
      v_errors := v_errors || jsonb_build_object('row', v_n, 'message',
        format('неизвестная единица «%s»', coalesce(v_row ->> 'unit_code', '')));
    end if;
    if p_kind = 'crews' and private.norm(v_row ->> 'foreman_email') is not null and not exists (
         select 1 from public.organization_members m
         join public.member_roles mr on mr.member_id = m.id
         join public.roles r on r.id = mr.role_id and r.code = 'foreman'
         where m.organization_id = p_org and m.is_active
           and private.norm(m.email) = private.norm(v_row ->> 'foreman_email')) then
      v_errors := v_errors || jsonb_build_object('row', v_n, 'message',
        format('прораб %s не найден среди активных прорабов', v_row ->> 'foreman_email'));
    end if;
  end loop;
  -- Дубли внутри файла: тот же ключ сравнения дважды.
  v_errors := v_errors || coalesce((
    select jsonb_agg(jsonb_build_object('row', d.row_no, 'message', 'повтор в файле: ' || d.k))
    from (
      select (r ->> 'row')::int as row_no,
             case when p_kind = 'materials' and private.norm(r ->> 'code') is not null then 'код ' || (r ->> 'code')
                  when p_kind = 'suppliers' and private.norm(r ->> 'tax_id') is not null then 'ИНН ' || (r ->> 'tax_id')
                  else r ->> 'name' end as k,
             row_number() over (partition by
               case when p_kind = 'materials' and private.norm(r ->> 'code') is not null then 'c:' || private.norm(r ->> 'code')
                    when p_kind = 'suppliers' and private.norm(r ->> 'tax_id') is not null then 't:' || private.norm(r ->> 'tax_id')
                    else 'n:' || private.norm(r ->> 'name') end
               order by (r ->> 'row')::int) as dup
      from jsonb_array_elements(p_rows) r
      where private.norm(r ->> 'name') is not null
    ) d where d.dup > 1), '[]');
  if jsonb_array_length(v_errors) > 0 then
    raise exception using errcode = 'P0001', message = 'BF_IMPORT_INVALID',
      detail = (select jsonb_agg(e) from (select e from jsonb_array_elements(v_errors) e
                                          order by (e ->> 'row')::int limit 50) x)::text;
  end if;

  -- 2. Запись. Совпадение: материал — по коду, иначе по названию; поставщик — по ИНН, иначе по
  --    названию; бригада — по названию.
  for v_row in select value from jsonb_array_elements(p_rows) order by (value ->> 'row')::int loop
    if p_kind = 'materials' then
      select u.id into v_unit from public.units_of_measure u
      where u.organization_id = p_org and private.norm(u.code) = private.norm(v_row ->> 'unit_code');
      select m.id into v_id from public.materials m
      where m.organization_id = p_org
        and (case when private.norm(v_row ->> 'code') is not null then private.norm(m.code) = private.norm(v_row ->> 'code')
                  else private.norm(m.name) = private.norm(v_row ->> 'name') end)
      limit 1;
      if v_id is null then
        insert into public.materials (organization_id, code, name, unit_id, category)
        values (p_org, nullif(trim(v_row ->> 'code'), ''), trim(v_row ->> 'name'), v_unit,
                nullif(trim(v_row ->> 'category'), ''));
        v_created := v_created + 1;
      elsif p_mode = 'update' then
        -- Единицу существующего материала не меняем: по нему могут быть движения (Д-21).
        update public.materials
           set name = trim(v_row ->> 'name'), category = nullif(trim(v_row ->> 'category'), '')
         where id = v_id;
        v_updated := v_updated + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    elsif p_kind = 'suppliers' then
      select s.id into v_id from public.suppliers s
      where s.organization_id = p_org
        and (case when private.norm(v_row ->> 'tax_id') is not null then private.norm(s.tax_id) = private.norm(v_row ->> 'tax_id')
                  else private.norm(s.name) = private.norm(v_row ->> 'name') end)
      limit 1;
      if v_id is null then
        insert into public.suppliers (organization_id, name, tax_id, phone, contact_person, address)
        values (p_org, trim(v_row ->> 'name'), nullif(trim(v_row ->> 'tax_id'), ''), nullif(trim(v_row ->> 'phone'), ''),
                nullif(trim(v_row ->> 'contact_person'), ''), nullif(trim(v_row ->> 'address'), ''));
        v_created := v_created + 1;
      elsif p_mode = 'update' then
        update public.suppliers
           set name = trim(v_row ->> 'name'),
               tax_id = coalesce(nullif(trim(v_row ->> 'tax_id'), ''), tax_id),
               phone = coalesce(nullif(trim(v_row ->> 'phone'), ''), phone),
               contact_person = coalesce(nullif(trim(v_row ->> 'contact_person'), ''), contact_person),
               address = coalesce(nullif(trim(v_row ->> 'address'), ''), address)
         where id = v_id;
        v_updated := v_updated + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    else
      select m.id into v_foreman from public.organization_members m
      where m.organization_id = p_org and private.norm(m.email) = private.norm(v_row ->> 'foreman_email');
      select c.id into v_id from public.crews c
      where c.organization_id = p_org and private.norm(c.name) = private.norm(v_row ->> 'name');
      if v_id is null then
        insert into public.crews (organization_id, name, leader_name, phone, foreman_member_id)
        values (p_org, trim(v_row ->> 'name'), nullif(trim(v_row ->> 'leader_name'), ''),
                nullif(trim(v_row ->> 'phone'), ''), v_foreman);
        v_created := v_created + 1;
      elsif p_mode = 'update' then
        update public.crews
           set leader_name = coalesce(nullif(trim(v_row ->> 'leader_name'), ''), leader_name),
               phone = coalesce(nullif(trim(v_row ->> 'phone'), ''), phone),
               foreman_member_id = coalesce(v_foreman, foreman_member_id)
         where id = v_id;
        v_updated := v_updated + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    end if;
    v_id := null; v_foreman := null; v_unit := null;
  end loop;

  v_result := jsonb_build_object('created', v_created, 'updated', v_updated, 'skipped', v_skipped);
  perform private.idempotency_finish(p_org, p_key, v_result);
  return v_result;
end $$;

-- ROLLBACK: вернуть политики и функции из 20261015000100, 20261014000000, 20261017000000 и
-- 20261018000100; каталог прав — из 20261104000200; drop function private.can_scoped(uuid, uuid, text);
-- delete from public.permissions where code in ('finance.view_unassigned', 'crews.manage_all').
