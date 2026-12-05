-- R1/п.1: управляющий видит деньги только своих объектов (D1, В-2); прораб ведёт только свои бригады (D4, В-3).
begin;
create extension if not exists pgtap with schema extensions;
select plan(18);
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

-- Этот файл проверяет строгий режим: второй фактор включён (Д-91; режим «выключен» — 150_mfa_optional).
update public.organizations set mfa_enforced = true;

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
-- ---- Финансовая часть фикстуры (060/070/080) ----
insert into ids values ('cashier', pg_temp.mk_user('cashier@t.local')), ('both', pg_temp.mk_user('both@t.local'));
select pg_temp.login(pg_temp.id('admin'), 'aal2');
select public.add_member(pg_temp.id('org'), pg_temp.id('cashier'), 'cashier@t.local', 'Кассир', array['cashier'], true, '{}');
-- Совмещающий роли кассира и бухгалтера — для проверки «согласующий ≠ автор» (Д-14).
select public.add_member(pg_temp.id('org'), pg_temp.id('both'), 'both@t.local', 'Совместитель',
  array['cashier', 'accountant'], true, '{}');
select pg_temp.logout();

-- Обязательство через подтверждённую накладную (как в жизни): p_amount = qty × price.
create function pg_temp.payable(p_supplier text, p_qty numeric, p_price numeric, p_doc text, p_currency text default 'TJS')
returns uuid language plpgsql as $$
declare
  v_inv uuid := gen_random_uuid();
begin
  perform pg_temp.login(pg_temp.id('acc'), 'aal2');
  perform public.save_supplier_invoice_draft(v_inv, pg_temp.id('p1'), pg_temp.id(p_supplier), null, p_doc,
    '2026-10-01', p_currency, null,
    jsonb_build_array(jsonb_build_object('material_id', pg_temp.id('cement'), 'quantity', p_qty, 'price', p_price)));
  perform public.submit_supplier_invoice(v_inv, gen_random_uuid());
  perform public.confirm_supplier_invoice(v_inv, gen_random_uuid());
  perform pg_temp.logout();
  insert into ids values ('inv:' || p_doc, v_inv);
  return (select id from public.payables where source_doc_id = v_inv);
end $$;

-- Касса (как кассир — cash_accounts.manage).
create function pg_temp.account(p_name text, p_currency text default 'TJS') returns uuid language plpgsql as $$
declare
  v uuid := gen_random_uuid();
begin
  perform pg_temp.login(pg_temp.id('cashier'), 'aal2');
  perform public.save_cash_account(v, pg_temp.id('org'), p_name, 'CASH', p_currency, null, null, null, true);
  perform pg_temp.logout();
  return v;
end $$;

-- Операция: черновик + проведение от имени кассира. p_allocs: [[payable_or_request_id, amount], …].
create function pg_temp.cash(
  p_account uuid, p_dir text, p_cat text, p_amount numeric, p_supplier uuid default null,
  p_allocs jsonb default '[]', p_key uuid default gen_random_uuid(), p_id uuid default gen_random_uuid()
) returns jsonb language plpgsql as $$
declare
  v_res jsonb;
begin
  perform pg_temp.login(pg_temp.id('cashier'), 'aal2');
  perform public.save_cash_transaction_draft(p_id, pg_temp.id('org'), p_account, p_dir::public.cash_direction,
    -- Д-95: операция — в области своих долгов/счетов (объект первого распределения).
    p_cat::public.cash_category, p_amount,
    coalesce((select project_id from public.payables where id = (p_allocs -> 0 ->> 0)::uuid),
             (select project_id from public.payment_requests where id = (p_allocs -> 0 ->> 0)::uuid)),
    p_supplier, null, null, 'основание', null,
    coalesce((select jsonb_agg(jsonb_build_object(
      case when exists (select 1 from public.payables where id = (e ->> 0)::uuid) then 'payable_id' else 'payment_request_id' end,
      e ->> 0, 'amount', (e ->> 1)::numeric)) from jsonb_array_elements(p_allocs) e), '[]'));
  v_res := public.post_cash_transaction(p_id, p_key);
  perform pg_temp.logout();
  return v_res;
end $$;

create function pg_temp.remaining(p uuid) returns numeric language sql as $$
  select amount - paid_amount from public.payables where id = p
$$;
create function pg_temp.balance_of(a uuid) returns numeric language sql as $$
  select balance from public.cash_accounts where id = a
$$;
-- Сторно по Д-67: кассир инициирует, бухгалтер согласует (и проводит).
create function pg_temp.reverse(p_tx uuid, p_reason text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform pg_temp.login(pg_temp.id('cashier'), 'aal2');
  perform public.request_cash_reversal(p_tx, gen_random_uuid(), p_reason);
  perform pg_temp.login(pg_temp.id('acc'), 'aal2');
  v := public.approve_cash_reversal(p_tx, gen_random_uuid(), null);
  perform pg_temp.logout();
  return v;
end $$;
-- ---- конец финансовой фикстуры ----

-- ---- Объект P2 (управляющий на него не назначен) и деньги трёх областей: P1, P2, без объекта ----
select pg_temp.login(pg_temp.id('admin'), 'aal2');
insert into public.projects (organization_id, code, name) values (pg_temp.id('org'), 'P2', 'ЖК Запад');
insert into ids select 'p2', id from public.projects where code = 'P2';
select pg_temp.logout();

create function pg_temp.account_for(p_name text, p_project uuid) returns uuid language plpgsql as $$
declare
  v uuid := gen_random_uuid();
begin
  perform pg_temp.login(pg_temp.id('cashier'), 'aal2');
  perform public.save_cash_account(v, pg_temp.id('org'), p_name, 'CASH', 'TJS', null, null, p_project, true);
  perform pg_temp.logout();
  return v;
end $$;
insert into ids values ('a1', pg_temp.account_for('Касса P1', pg_temp.id('p1'))),
                       ('a2', pg_temp.account_for('Касса P2', pg_temp.id('p2'))),
                       ('a0', pg_temp.account_for('Касса общая', null));

-- Обязательство по объекту: накладная на объекте p_project.
create function pg_temp.payable_in(p_project text, p_supplier text, p_doc text) returns uuid language plpgsql as $$
declare
  v_inv uuid := gen_random_uuid();
begin
  perform pg_temp.login(pg_temp.id('acc'), 'aal2');
  perform public.save_supplier_invoice_draft(v_inv, pg_temp.id(p_project), pg_temp.id(p_supplier), null, p_doc,
    '2026-10-01', 'TJS', null,
    jsonb_build_array(jsonb_build_object('material_id', pg_temp.id('cement'), 'quantity', 100, 'price', 10)));
  perform public.submit_supplier_invoice(v_inv, gen_random_uuid());
  perform public.confirm_supplier_invoice(v_inv, gen_random_uuid());
  perform pg_temp.logout();
  return (select id from public.payables where source_doc_id = v_inv);
end $$;
insert into ids values ('pay1', pg_temp.payable_in('p1', 's1', 'Н-1')), ('pay2', pg_temp.payable_in('p2', 's1', 'Н-2'));

-- Приход и оплата долга на каждом объекте, приход в общую кассу; счёт на оплату на P1, P2 и без объекта.
create function pg_temp.post_tx(p_account text, p_project uuid, p_dir text, p_cat text, p_amount numeric,
                                p_payable uuid default null) returns void language plpgsql as $$
declare
  v_id uuid := gen_random_uuid();
begin
  perform pg_temp.login(pg_temp.id('cashier'), 'aal2');
  perform public.save_cash_transaction_draft(v_id, pg_temp.id('org'), pg_temp.id(p_account), p_dir::public.cash_direction,
    p_cat::public.cash_category, p_amount, p_project,
    case when p_payable is not null then pg_temp.id('s1') end, null, null, 'основание', null,
    case when p_payable is not null
         then jsonb_build_array(jsonb_build_object('payable_id', p_payable, 'amount', p_amount)) else '[]' end);
  perform public.post_cash_transaction(v_id, gen_random_uuid());
  perform pg_temp.logout();
end $$;
select pg_temp.post_tx('a1', pg_temp.id('p1'), 'IN', 'APARTMENT_SALE', 5000);
select pg_temp.post_tx('a2', pg_temp.id('p2'), 'IN', 'APARTMENT_SALE', 5000);
select pg_temp.post_tx('a0', null, 'IN', 'OWNER_FUNDS', 5000);
select pg_temp.post_tx('a1', pg_temp.id('p1'), 'OUT', 'SUPPLIER', 100, pg_temp.id('pay1'));
select pg_temp.post_tx('a2', pg_temp.id('p2'), 'OUT', 'SUPPLIER', 100, pg_temp.id('pay2'));
select pg_temp.login(pg_temp.id('cashier'), 'aal2');
select public.save_payment_request_draft(gen_random_uuid(), pg_temp.id('org'), pg_temp.id('p1'), 'OTHER_EXPENSE', null, 'А', 10, 'TJS', 'А', null);
select public.save_payment_request_draft(gen_random_uuid(), pg_temp.id('org'), pg_temp.id('p2'), 'OTHER_EXPENSE', null, 'Б', 10, 'TJS', 'Б', null);
select public.save_payment_request_draft(gen_random_uuid(), pg_temp.id('org'), null, 'OTHER_EXPENSE', null, 'В', 10, 'TJS', 'В', null);
select pg_temp.logout();

-- ---- D1 / В-2: управляющий, назначенный только на P1 ----
select pg_temp.login(pg_temp.id('pm'));
select is((select count(*)::int from public.cash_accounts), 1, 'управляющий P1: из трёх касс видна одна (своего объекта)');
select is((select name from public.cash_accounts), 'Касса P1', 'управляющий P1: это касса P1, ни P2, ни общей');
select is((select count(*)::int from public.cash_transactions), 2, 'управляющий P1: операции только P1 (приход и оплата), без P2 и без объекта');
select is((select count(*)::int from public.cash_transaction_allocations), 1, 'управляющий P1: распределение оплат только P1');
select is((select count(*)::int from public.payment_requests), 1, 'управляющий P1: счёт на оплату только P1, без P2 и без объекта');
select is((select count(*)::int from public.payables), 1, 'управляющий P1: долг только P1');
select pg_temp.logout();

-- Роли с общим видом по организации видят всё.
select pg_temp.login(pg_temp.id('cashier'), 'aal2');
select is((select count(*)::int from public.cash_accounts), 3, 'кассир: три кассы, включая общую');
select is((select count(*)::int from public.payment_requests), 3, 'кассир: три счёта, включая без объекта');
select pg_temp.logout();
select pg_temp.login(pg_temp.id('acc'), 'aal2');
select is((select count(*)::int from public.cash_transactions), 5, 'бухгалтер: все пять операций, включая без объекта');
select is((select count(*)::int from public.cash_transaction_allocations), 2, 'бухгалтер: оба распределения');
select pg_temp.logout();

-- Число строк, затронутых командой (RLS «молча» отсекает чужие строки: ошибки нет, строк 0).
create function pg_temp.affected(p_sql text) returns int language plpgsql as $$
declare
  v int;
begin
  execute p_sql;
  get diagnostics v = row_count;
  return v;
end $$;
grant execute on function pg_temp.affected(text) to authenticated;

-- ---- D4 / В-3: прораб и бригады ----
select pg_temp.login(pg_temp.id('foreman2'));
insert into public.crews (organization_id, name, foreman_member_id)
  select pg_temp.id('org'), 'Бригада Умарова', m.id from public.organization_members m
  where m.user_id = pg_temp.id('foreman2');
insert into ids select 'crew2', id from public.crews where name = 'Бригада Умарова';
select pg_temp.logout();

select pg_temp.login(pg_temp.id('foreman'));
select throws_ok($$ insert into public.crews (organization_id, name, foreman_member_id)
  select pg_temp.id('org'), 'Чужая', m.id from public.organization_members m where m.user_id = pg_temp.id('foreman2') $$,
  '42501', null, 'прораб: бригаду с другим ответственным создать нельзя');
select throws_ok($$ insert into public.crews (organization_id, name) values (pg_temp.id('org'), 'Ничья') $$,
  '42501', null, 'прораб: бригаду без ответственного создать нельзя');
select is(pg_temp.affected(format($q$ update public.crews set name = 'Взломано' where id = %L $q$, pg_temp.id('crew2'))), 0,
  'прораб: чужую бригаду изменить нельзя (0 строк)');
select is(pg_temp.affected(format($q$ update public.crews set phone = '1' where id = %L $q$, pg_temp.id('crew'))), 1,
  'прораб: свою бригаду изменить можно');
select throws_ok($$ insert into public.crew_members (organization_id, crew_id, full_name)
  values (pg_temp.id('org'), pg_temp.id('crew2'), 'Чужой рабочий') $$, '42501', null,
  'прораб: в состав чужой бригады рабочего не добавить');
select throws_ok($$ select public.save_work_act_draft(gen_random_uuid(), pg_temp.id('p1'), pg_temp.id('crew2'),
  '2026-10-02', '2026-10-01', '2026-10-02', null, '[]') $$, '42501', 'BF_FORBIDDEN',
  'прораб: акт по чужой бригаде создать нельзя');
select throws_ok($$ select public.import_catalog(pg_temp.id('org'), 'crews', gen_random_uuid(),
  '[{"row":1,"name":"Импортная"}]'::jsonb, 'skip') $$, '42501', 'BF_FORBIDDEN',
  'прораб: массовый импорт бригад недоступен');
select pg_temp.logout();

select pg_temp.login(pg_temp.id('pm'));
select is(pg_temp.affected(format($q$ update public.crews set phone = '2' where id = %L $q$, pg_temp.id('crew2'))), 1,
  'управляющий: может править любую бригаду');
select pg_temp.logout();

select * from finish();
rollback;
