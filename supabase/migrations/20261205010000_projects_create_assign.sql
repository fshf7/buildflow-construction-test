-- =====================================================================================
-- R1: объекты создают и людей на них назначают администратор и владелец, а не управляющий.
-- Решения владельца 05.12.2026 (Д-115, уточнение): управляющий правит только свой объект.
--
-- Было: право projects.manage давало управляющему и создание объекта (проверка без объекта),
--       и правку любого объекта, к которому он имеет доступ; а триггер after_project_insert
--       сам делал создателя участником объекта — управляющий мог «подарить» себе объект.
-- Стало:
--   projects.create  — создать объект (администратор; роль owner получит право в пункте 4);
--   projects.assign  — назначать людей на объект (администратор; owner — в пункте 4);
--   projects.manage  — править реквизиты, блоки и этажи СВОЕГО объекта (управляющий, администратор).
-- Для назначения людей на объект — отдельная функция set_project_members: она меняет только
-- список участников этого объекта и не трогает all_projects и роли (это по-прежнему members.manage).
-- =====================================================================================

-- 1. Каталог прав: + projects.create, + projects.assign (остальное — как было)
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
    -- Объекты создаёт и людей на них назначает администратор (владелец — в пункте 4, роль owner).
    ('org_admin', 'projects.create'), ('org_admin', 'projects.assign'),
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

-- 2. Создание объекта — только с projects.create (правка остаётся на projects.manage + доступ к объекту)
drop policy projects_insert on public.projects;
create policy projects_insert on public.projects for insert to authenticated
  with check (private.has_permission(organization_id, 'projects.create'));

-- 3. Назначение людей на объект: полная замена списка участников одного объекта.
--    Участники с all_projects видят объект и так — в список их не пишем, и убрать их отсюда нельзя.
create function public.set_project_members(p_project_id uuid, p_member_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := (select organization_id from public.projects where id = p_project_id);
  v_ids uuid[] := coalesce(p_member_ids, '{}');
begin
  if v_org is null or not private.has_permission(v_org, 'projects.assign') then
    raise exception using errcode = '42501', message = 'BF_FORBIDDEN';
  end if;
  -- Только активные участники этой же организации.
  if exists (
    select 1 from unnest(v_ids) as x(id)
    where not exists (select 1 from public.organization_members m
                      where m.id = x.id and m.organization_id = v_org and m.is_active)
  ) then
    raise exception using errcode = 'P0001', message = 'BF_MEMBER_INVALID',
      detail = 'Назначать можно только активных участников своей организации';
  end if;
  delete from public.project_members
  where project_id = p_project_id and not (member_id = any (v_ids));
  insert into public.project_members (organization_id, project_id, member_id)
  select v_org, p_project_id, x.id from unnest(v_ids) as x(id)
  on conflict (project_id, member_id) do nothing;
end $$;
revoke all on function public.set_project_members(uuid, uuid[]) from public, anon;
grant execute on function public.set_project_members(uuid, uuid[]) to authenticated;
