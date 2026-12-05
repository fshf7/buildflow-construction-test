-- =====================================================================================
-- R1, пункт 2 «Запуск пилота»: FR-ONB-01 — чек-лист запуска администратора. Состояние каждого
-- пункта определяется по данным, а не по ручной отметке. Администратор не видит остатков склада и
-- документов объектов (RLS), поэтому считает security definer-функция: наружу — только количества,
-- без цен, сумм и названий; доступ — members.manage (администратор).
-- =====================================================================================
create function public.onboarding_status(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require(private.has_permission(p_org, 'members.manage'), 'BF_FORBIDDEN', '42501');
  return jsonb_build_object(
    -- Активные сотрудники по ролям (человек с двумя ролями считается в каждой).
    'members_active', (select count(*) from public.organization_members m
                       where m.organization_id = p_org and m.is_active),
    'members_by_role', coalesce((
      select jsonb_object_agg(x.code, x.n) from (
        select r.code, count(distinct m.id) as n
        from public.member_roles mr
        join public.roles r on r.id = mr.role_id
        join public.organization_members m on m.id = mr.member_id and m.is_active
        where mr.organization_id = p_org
        group by r.code) x), '{}'),
    'materials', (select count(*) from public.materials where organization_id = p_org and is_active),
    'suppliers', (select count(*) from public.suppliers where organization_id = p_org and is_active),
    'projects', (select count(*) from public.projects where organization_id = p_org),
    -- Объекты, у которых есть блок и этаж.
    'projects_structured', (select count(*) from public.projects p
                            where p.organization_id = p_org
                              and exists (select 1 from public.blocks b where b.project_id = p.id)
                              and exists (select 1 from public.floors f where f.project_id = p.id)),
    'opening_stock', (select count(*) from public.opening_balances
                      where organization_id = p_org and kind = 'STOCK' and status = 'POSTED'),
    'opening_cash', (select count(*) from public.opening_balances
                     where organization_id = p_org and kind = 'CASH' and status = 'POSTED'),
    'opening_payables', (select count(*) from public.opening_balances
                         where organization_id = p_org and kind = 'PAYABLES' and status = 'POSTED'),
    'receipts_posted', (select count(*) from public.goods_receipts
                        where organization_id = p_org and status in ('POSTED', 'CORRECTED')),
    'issues_posted', (select count(*) from public.material_issues
                      where organization_id = p_org and status = 'POSTED')
  );
end $$;
revoke all on function public.onboarding_status(uuid) from public, anon;
grant execute on function public.onboarding_status(uuid) to authenticated;

-- ROLLBACK: drop function public.onboarding_status(uuid);
