-- R1/п.2, FR-CAT-04: импорт единиц, категорий затрат, этапов, услуг и договорных тарифов.
begin;
create extension if not exists pgtap with schema extensions;
select plan(19);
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

insert into ids values
  ('admin', pg_temp.mk_user('admin@t.local')), ('acc', pg_temp.mk_user('acc@t.local')),
  ('wh', pg_temp.mk_user('wh@t.local')), ('foreman', pg_temp.mk_user('foreman@t.local')),
  ('foreman2', pg_temp.mk_user('foreman2@t.local')), ('pm', pg_temp.mk_user('pm@t.local'));
insert into ids select 'org', public.create_organization('Стройка', pg_temp.id('admin'), 'Админ', 'admin@t.local');

-- Участники и объект (как администратор со вторым фактором).
select pg_temp.login(pg_temp.id('admin'), 'aal2');
insert into public.projects (organization_id, code, name) values (pg_temp.id('org'), 'P1', 'ЖК Восток');
insert into ids select 'p1', id from public.projects where code = 'P1';
insert into public.blocks (organization_id, project_id, name) values (pg_temp.id('org'), pg_temp.id('p1'), 'Блок А');
insert into ids select 'block', id from public.blocks where name = 'Блок А';
insert into public.floors (organization_id, project_id, block_id, name)
  values (pg_temp.id('org'), pg_temp.id('p1'), pg_temp.id('block'), '1');
insert into ids select 'floor', id from public.floors where name = '1';
select public.add_member(pg_temp.id('org'), pg_temp.id('acc'), 'acc@t.local', 'Бухгалтер', array['accountant'], true, '{}');
select public.add_member(pg_temp.id('org'), pg_temp.id('wh'), 'wh@t.local', 'Склад', array['warehouse'], false,
  array[pg_temp.id('p1')]);
select public.add_member(pg_temp.id('org'), pg_temp.id('foreman'), 'foreman@t.local', 'Прораб', array['foreman'], false,
  array[pg_temp.id('p1')]);
select public.add_member(pg_temp.id('org'), pg_temp.id('foreman2'), 'foreman2@t.local', 'Прораб 2', array['foreman'],
  false, array[pg_temp.id('p1')]);
select public.add_member(pg_temp.id('org'), pg_temp.id('pm'), 'pm@t.local', 'Управляющий', array['project_manager'],
  false, array[pg_temp.id('p1')]);
insert into ids select 'kg', id from public.units_of_measure where code = 'кг' and organization_id = pg_temp.id('org');
insert into ids select 'bag', id from public.units_of_measure where code = 'меш' and organization_id = pg_temp.id('org');
select pg_temp.logout();

-- Справочники (как бухгалтер) и бригада (как прораб — crews.manage).
select pg_temp.login(pg_temp.id('acc'), 'aal2');
insert into public.materials (organization_id, name, unit_id) values
  (pg_temp.id('org'), 'Цемент', pg_temp.id('kg')), (pg_temp.id('org'), 'Песок', pg_temp.id('kg')),
  (pg_temp.id('org'), 'Гипс', pg_temp.id('kg'));
insert into ids select 'cement', id from public.materials where name = 'Цемент';
insert into ids select 'sand', id from public.materials where name = 'Песок';
insert into ids select 'gypsum', id from public.materials where name = 'Гипс';
insert into public.suppliers (organization_id, name) values (pg_temp.id('org'), 'ООО Цемент'), (pg_temp.id('org'), 'ООО Песок');
insert into ids select 's1', id from public.suppliers where name = 'ООО Цемент';
insert into ids select 's2', id from public.suppliers where name = 'ООО Песок';
select pg_temp.logout();

select pg_temp.login(pg_temp.id('foreman'));
insert into public.crews (organization_id, name, foreman_member_id)
  select pg_temp.id('org'), 'Бригада Каримова', m.id from public.organization_members m
  where m.user_id = pg_temp.id('foreman');
insert into ids select 'crew', id from public.crews where name = 'Бригада Каримова';
select pg_temp.logout();

-- Заявка склада (Д-92): цемент 20 кг, песок 10 кг — без поставщиков и цен (их нет в заявке).
select pg_temp.login(pg_temp.id('wh'));
insert into ids values ('req', gen_random_uuid());
select public.save_purchase_request_draft(pg_temp.id('req'), pg_temp.id('p1'), null, 'TJS', null,
  jsonb_build_array(
    jsonb_build_object('material_id', pg_temp.id('cement'), 'quantity', 20),
    jsonb_build_object('material_id', pg_temp.id('sand'), 'quantity', 10)));
insert into ids select 'req_cement', id from public.purchase_request_items where material_id = pg_temp.id('cement');
insert into ids select 'req_sand', id from public.purchase_request_items where material_id = pg_temp.id('sand');
select pg_temp.logout();
-- ---- конец фикстуры ----
create function pg_temp.imp(p_user text, p_kind text, p_rows jsonb, p_mode text default 'skip', p_key uuid default gen_random_uuid())
returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform pg_temp.login(pg_temp.id(p_user), case when p_user in ('acc', 'admin') then 'aal2' else 'aal1' end);
  v := public.import_catalog(pg_temp.id('org'), p_kind, p_key, p_rows, p_mode);
  perform pg_temp.logout();
  return v;
end $$;

-- Единицы измерения
create temp table pre_unit as select decimals from public.units_of_measure
  where organization_id = pg_temp.id('org') and code = 'м²';
grant select on pre_unit to authenticated;
select is(pg_temp.imp('acc', 'units', '[{"row":2,"code":"бух","name":"Бухта","decimals":"2"},{"row":3,"code":"пог","name":"Погонный метр"}]'),
  '{"created":2,"updated":0,"skipped":0}'::jsonb, 'единицы созданы');
select results_eq($$ select decimals::int from public.units_of_measure where code in ('бух', 'пог') order by code $$,
  $$ values (2), (3) $$, 'точность: по умолчанию 3, из файла 2');
select is(pg_temp.imp('acc', 'units', '[{"row":2,"code":" М² ","name":"Кв. метр","decimals":"0"}]', 'update'),
  '{"created":0,"updated":1,"skipped":0}'::jsonb, 'существующая единица найдена по коду');
select results_eq($$ select name, decimals = (select decimals from pre_unit) from public.units_of_measure where code = 'м²' $$,
  $$ values ('Кв. метр'::text, true) $$, 'название обновлено, точность — нет');
select throws_ok($$ select pg_temp.imp('acc', 'units', '[{"row":2,"code":"х","name":"Х","decimals":"9"}]') $$,
  'P0001', 'BF_IMPORT_INVALID', 'точность вне 0…4 — ошибка строки');

-- Категории затрат
select is(pg_temp.imp('acc', 'expense_categories', '[{"row":2,"name":"Кат. А","color":"Синий","via_warehouse":"да","sort_order":"10"},{"row":3,"name":"Кат. Б"}]'),
  '{"created":2,"updated":0,"skipped":0}'::jsonb, 'категории созданы');
select results_eq($$ select color, via_warehouse, sort_order from public.expense_categories where name in ('Кат. А', 'Кат. Б') order by name $$,
  $$ values ('blue'::text, true, 10), ('gray'::text, false, 0) $$, 'цвет по-русски, «через склад», порядок; по умолчанию серый');
select throws_ok($$ select pg_temp.imp('acc', 'expense_categories', '[{"row":2,"name":"Х","color":"розовый"}]') $$,
  'P0001', 'BF_IMPORT_INVALID', 'неизвестный цвет — ошибка строки');

-- Этапы работ
select is(pg_temp.imp('acc', 'stages', '[{"row":2,"name":"Этап А","sort_order":"20"}]'),
  '{"created":1,"updated":0,"skipped":0}'::jsonb, 'этап создан');
select is(pg_temp.imp('acc', 'stages', '[{"row":2,"name":"этап а","sort_order":"5"}]', 'update'),
  '{"created":0,"updated":1,"skipped":0}'::jsonb, 'этап найден по названию, порядок обновлён');

-- Услуги: существующие не меняются даже в режиме «обновить»
select is(pg_temp.imp('acc', 'services', '[{"row":2,"name":"Аренда опалубки","unit_code":"м²"}]'),
  '{"created":1,"updated":0,"skipped":0}'::jsonb, 'услуга создана');
select is(pg_temp.imp('acc', 'services', '[{"row":2,"name":"аренда опалубки","unit_code":"кг"}]', 'update'),
  '{"created":0,"updated":0,"skipped":1}'::jsonb, 'существующая услуга пропущена');

-- Договорные тарифы: право work_rates.manage (управляющий), не catalog.manage
select is(pg_temp.imp('pm', 'rates', '[{"row":2,"crew_name":"бригада каримова","work_type":"Штукатурка стен","unit_code":"м²","rate":"30,5","valid_from":"01.12.2026"}]'),
  '{"created":1,"updated":0,"skipped":0}'::jsonb, 'тариф создан');
select results_eq($$ select rate, currency::text, valid_from::text, project_id is null from public.work_rates where work_type = 'Штукатурка стен' $$,
  $$ values (30.5000::numeric, 'TJS'::text, '2026-12-01'::text, true) $$, 'тариф: число, валюта по умолчанию, дата, все объекты');
select is(pg_temp.imp('pm', 'rates', '[{"row":2,"crew_name":"Бригада Каримова","work_type":"штукатурка  стен","unit_code":"м²","rate":"99","valid_from":"2026-12-01"}]', 'update'),
  '{"created":0,"updated":0,"skipped":1}'::jsonb, 'тариф на эту дату уже есть — не меняется');
select is(pg_temp.imp('pm', 'rates', '[{"row":2,"crew_name":"Бригада Каримова","work_type":"Штукатурка стен","unit_code":"м²","rate":"35","valid_from":"2027-01-01","project_code":"P1","currency":"usd"}]'),
  '{"created":1,"updated":0,"skipped":0}'::jsonb, 'новая дата — новый тариф, объект по коду, валюта в верхнем регистре');
select throws_ok($$ select pg_temp.imp('pm', 'rates', '[{"row":2,"crew_name":"Нет такой","work_type":"Х","unit_code":"м²","rate":"1","valid_from":"2026-12-01"}]') $$,
  'P0001', 'BF_IMPORT_INVALID', 'неизвестная бригада — ошибка строки');
select throws_ok($$ select pg_temp.imp('acc', 'rates', '[{"row":2,"crew_name":"Бригада Каримова","work_type":"Х","unit_code":"м²","rate":"1","valid_from":"2026-12-01"}]') $$,
  '42501', 'BF_FORBIDDEN', 'бухгалтер тарифы не импортирует');
select throws_ok($$ select pg_temp.imp('wh', 'units', '[{"row":2,"code":"х","name":"Х"}]') $$,
  '42501', 'BF_FORBIDDEN', 'склад единицы не импортирует');

select * from finish();
rollback;
