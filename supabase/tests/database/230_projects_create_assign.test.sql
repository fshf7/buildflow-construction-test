-- R1: объекты создают и назначают администратор/владелец; управляющий правит только свой объект.
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);
-- ---- Общая фикстура фазы 2 (одинакова в 030/040/050) ----
create function pg_temp.mk_user(p_email text) returns uuid language sql as $$
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated',
          p_email, '', now(), '{}', '{}', now(), now())
  returning id
$$;

-- Вход: настоящая сессия + session_id в JWT (Д-47).
create function pg_temp.login(p_user uuid, p_aal text default 'aal1') returns void language plpgsql as $$
declare
  v_session uuid := gen_random_uuid();
begin
  execute 'reset role';
  insert into auth.sessions (id, user_id, created_at, updated_at, aal)
  values (v_session, p_user, now(), now(), p_aal::auth.aal_level);
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal, 'session_id', v_session)::text, true);
  execute 'set local role authenticated';
end $$;

create function pg_temp.logout() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
end $$;

-- Текст detail ошибки (для проверки «ошибка показывает текущий остаток»).
create function pg_temp.err_detail(p_sql text) returns jsonb language plpgsql as $$
declare
  v_detail text;
begin
  execute p_sql;
  return null;
exception when others then
  get stacked diagnostics v_detail = pg_exception_detail;
  return v_detail::jsonb;
end $$;

create temp table ids (k text primary key, v uuid) on commit drop;
grant all on ids to authenticated;
create function pg_temp.id(p_k text) returns uuid language sql stable as $$ select v from ids where k = p_k $$;
create function pg_temp.affected(p_sql text) returns int language plpgsql as $$
declare
  v int;
begin
  execute p_sql;
  get diagnostics v = row_count;
  return v;
end $$;
grant execute on function pg_temp.affected(text) to authenticated;

insert into ids values
  ('admin', pg_temp.mk_user('admin@t.local')), ('acc', pg_temp.mk_user('acc@t.local')),
  ('wh', pg_temp.mk_user('wh@t.local')), ('pm', pg_temp.mk_user('pm@t.local'));
insert into ids select 'org', public.create_organization('Стройка', pg_temp.id('admin'), 'Админ', 'admin@t.local');
update public.organizations set mfa_enforced = true;

select pg_temp.login(pg_temp.id('admin'), 'aal2');
insert into public.projects (organization_id, code, name) values (pg_temp.id('org'), 'P1', 'ЖК Восток');
insert into public.projects (organization_id, code, name) values (pg_temp.id('org'), 'P2', 'ЖК Запад');
insert into ids select 'p1', id from public.projects where code = 'P1';
insert into ids select 'p2', id from public.projects where code = 'P2';
select public.add_member(pg_temp.id('org'), pg_temp.id('acc'), 'acc@t.local', 'Бухгалтер', array['accountant'], true, '{}');
select public.add_member(pg_temp.id('org'), pg_temp.id('wh'), 'wh@t.local', 'Склад', array['warehouse'], false, '{}');
select public.add_member(pg_temp.id('org'), pg_temp.id('pm'), 'pm@t.local', 'Управляющий', array['project_manager'],
  false, array[pg_temp.id('p1')]);
insert into ids select 'wh_m', id from public.organization_members where user_id = pg_temp.id('wh');
insert into ids select 'pm_m', id from public.organization_members where user_id = pg_temp.id('pm');
select pg_temp.logout();

-- Каталог прав
select is((select count(*)::int from public.permissions p join public.roles r on r.id = p.role_id
           where r.code = 'org_admin' and p.code in ('projects.create', 'projects.assign')), 2,
  'администратор: может создавать объекты и назначать людей');
select is((select count(*)::int from public.permissions p join public.roles r on r.id = p.role_id
           where r.code = 'project_manager' and p.code in ('projects.create', 'projects.assign')), 0,
  'управляющий: не создаёт объекты и не назначает людей');

-- Управляющий не создаёт объекты
select pg_temp.login(pg_temp.id('pm'), 'aal2');
select throws_ok(format($q$ insert into public.projects (organization_id, code, name) values (%L, 'P3', 'Свой') $q$,
  pg_temp.id('org')), '42501', null, 'управляющий: создать объект нельзя');
select throws_ok(format($q$ select public.set_project_members(%L, array[%L]::uuid[]) $q$, pg_temp.id('p1'), pg_temp.id('pm_m')),
  '42501', 'BF_FORBIDDEN', 'управляющий: назначать людей на объект нельзя');

-- Правка своего объекта — можно, чужого — нет
select is(pg_temp.affected(format($q$ update public.projects set name = 'ЖК Восток-2' where id = %L $q$, pg_temp.id('p1'))), 1,
  'управляющий: правит свой объект');
select is(pg_temp.affected(format($q$ update public.projects set name = 'Взлом' where id = %L $q$, pg_temp.id('p2'))), 0,
  'управляющий: чужой объект не правит');
select is((select count(*)::int from public.projects where id = pg_temp.id('p2')), 0,
  'управляющий: не назначенный объект не видит');
select lives_ok(format($q$ insert into public.blocks (organization_id, project_id, name) values (%L, %L, 'Блок А') $q$,
  pg_temp.id('org'), pg_temp.id('p1')), 'управляющий: блок в своём объекте');
select throws_ok(format($q$ insert into public.blocks (organization_id, project_id, name) values (%L, %L, 'Блок Х') $q$,
  pg_temp.id('org'), pg_temp.id('p2')), '42501', null, 'управляющий: блок в чужом объекте нельзя');
select pg_temp.logout();

-- Администратор назначает
select pg_temp.login(pg_temp.id('admin'), 'aal2');
select lives_ok(format($q$ select public.set_project_members(%L, array[%L, %L]::uuid[]) $q$,
  pg_temp.id('p2'), pg_temp.id('pm_m'), pg_temp.id('wh_m')), 'администратор: назначает людей на объект');
select throws_ok(format($q$ select public.set_project_members(%L, array[gen_random_uuid()]) $q$, pg_temp.id('p2')),
  'P0001', 'BF_MEMBER_INVALID', 'назначить можно только участника своей организации');
select pg_temp.logout();

select pg_temp.login(pg_temp.id('pm'), 'aal2');
select is((select count(*)::int from public.projects where id = pg_temp.id('p2')), 1,
  'управляющий: после назначения видит объект');
select is(pg_temp.affected(format($q$ update public.projects set name = 'ЖК Запад-2' where id = %L $q$, pg_temp.id('p2'))), 1,
  'управляющий: и правит его');
select pg_temp.logout();

-- Замена списка убирает доступ; all_projects не затрагивается
select pg_temp.login(pg_temp.id('admin'), 'aal2');
select public.set_project_members(pg_temp.id('p2'), array[pg_temp.id('pm_m')]);
select pg_temp.logout();
select pg_temp.login(pg_temp.id('wh'), 'aal2');
select is((select count(*)::int from public.projects where id = pg_temp.id('p2')), 0,
  'склад: после снятия назначения объект пропал');
select pg_temp.logout();
select pg_temp.login(pg_temp.id('acc'), 'aal2');
select is((select count(*)::int from public.projects where id = pg_temp.id('p2')), 1,
  'бухгалтер (все объекты): объект виден независимо от назначений');
select pg_temp.logout();

select * from finish();
rollback;
