-- =====================================================================================
-- R1, пункт 2 «Запуск пилота»: FR-CAT-04 — импорт из Excel также для единиц измерения, категорий
-- затрат, этапов работ, услуг и договорных тарифов (E9, US-18). Правила — как в FR-CAT-03:
-- все строки проверяются до записи, «всё или ничего», повтор с тем же ключом не плодит дублей.
-- Каждый справочник требует своего права: тарифы — work_rates.manage, бригады — crews.manage_all,
-- остальное — catalog.manage.
-- Ключ сравнения «такая строка уже есть»: материал — код, иначе название; поставщик — ИНН, иначе
-- название; единица — код; тариф — бригада + объект + вид работ + «действует с»; остальное — название.
-- Существующие услуги и тарифы не меняются (по ним могут быть движения и акты, Д-21, Д-70).
-- =====================================================================================

-- Дата из файла: ГГГГ-ММ-ДД или ДД.ММ.ГГГГ; не дата — null.
create function private.parse_date(p text) returns date
language plpgsql immutable set search_path = '' as $$
declare
  v text := trim(coalesce(p, ''));
begin
  if v ~ '^\d{4}-\d{2}-\d{2}$' then return v::date; end if;
  if v ~ '^\d{2}\.\d{2}\.\d{4}$' then return to_date(v, 'DD.MM.YYYY'); end if;
  return null;
exception when others then
  return null;
end $$;

-- Число с точкой или запятой, не больше 4 знаков после запятой, больше нуля; иначе null.
create function private.parse_positive(p text) returns numeric
language plpgsql immutable set search_path = '' as $$
declare
  v text := replace(trim(coalesce(p, '')), ',', '.');
begin
  if v ~ '^\d{1,14}(\.\d{1,4})?$' and v::numeric > 0 then return v::numeric; end if;
  return null;
end $$;

-- Цвет категории: ключ палитры или русское название.
create function private.expense_color(p text) returns text
language sql immutable set search_path = '' as $$
  select case private.norm(p)
    when 'violet' then 'violet' when 'фиолетовый' then 'violet'
    when 'blue' then 'blue' when 'синий' then 'blue'
    when 'teal' then 'teal' when 'бирюзовый' then 'teal'
    when 'green' then 'green' when 'зелёный' then 'green' when 'зеленый' then 'green'
    when 'amber' then 'amber' when 'жёлтый' then 'amber' when 'желтый' then 'amber'
    when 'orange' then 'orange' when 'оранжевый' then 'orange'
    when 'red' then 'red' when 'красный' then 'red'
    when 'gray' then 'gray' when 'серый' then 'gray'
  end
$$;

-- Ключ сравнения строки импорта (дубли внутри файла и совпадение с существующими).
create function private.import_key(p_kind text, r jsonb) returns text
language sql immutable set search_path = '' as $$
  select case p_kind
    when 'materials' then case when private.norm(r ->> 'code') is not null
                               then 'c:' || private.norm(r ->> 'code') else 'n:' || private.norm(r ->> 'name') end
    when 'suppliers' then case when private.norm(r ->> 'tax_id') is not null
                               then 't:' || private.norm(r ->> 'tax_id') else 'n:' || private.norm(r ->> 'name') end
    when 'units' then 'c:' || private.norm(r ->> 'code')
    when 'rates' then 'r:' || coalesce(private.norm(r ->> 'crew_name'), '') || '|'
                      || coalesce(private.norm(r ->> 'project_code'), '') || '|'
                      || coalesce(private.norm(r ->> 'work_type'), '') || '|'
                      || coalesce(private.parse_date(r ->> 'valid_from')::text, '')
    else 'n:' || private.norm(r ->> 'name')
  end
$$;

-- Подпись ключа для сообщения «повтор в файле».
create function private.import_key_label(p_kind text, r jsonb) returns text
language sql immutable set search_path = '' as $$
  select case p_kind
    when 'materials' then case when private.norm(r ->> 'code') is not null then 'код ' || (r ->> 'code') else r ->> 'name' end
    when 'suppliers' then case when private.norm(r ->> 'tax_id') is not null then 'ИНН ' || (r ->> 'tax_id') else r ->> 'name' end
    when 'units' then 'код ' || (r ->> 'code')
    when 'rates' then (r ->> 'crew_name') || ' · ' || (r ->> 'work_type') || ' · ' || (r ->> 'valid_from')
    else r ->> 'name'
  end
$$;

revoke all on function private.parse_date(text), private.parse_positive(text), private.expense_color(text),
  private.import_key(text, jsonb), private.import_key_label(text, jsonb) from public, anon, authenticated;

/**
 * p_kind: materials | suppliers | crews | units | expense_categories | stages | services | rates;
 * p_mode: skip | update. p_rows: [{row, …поля}] — номер строки файла для сообщений об ошибках.
 *   materials:          name, unit_code, code?, category?
 *   suppliers:          name, tax_id?, phone?, contact_person?, address?
 *   crews:              name, leader_name?, phone?, foreman_email?
 *   units:              code, name, decimals? (0…4, по умолчанию 3)
 *   expense_categories: name, color?, via_warehouse? (да/нет), sort_order?
 *   stages:             name, sort_order?
 *   services:           name, unit_code
 *   rates:              crew_name, work_type, unit_code, rate, valid_from, currency? (TJS), project_code?, note?
 * Ошибки строк — BF_IMPORT_INVALID, detail: [{row, message}] (первые 50); ничего не записывается.
 */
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
  v_crew uuid;
  v_project uuid;
  v_color text;
  v_created int := 0;
  v_updated int := 0;
  v_skipped int := 0;
begin
  perform private.require(p_kind in ('materials', 'suppliers', 'crews', 'units', 'expense_categories', 'stages',
                                     'services', 'rates') and p_mode in ('skip', 'update'),
                          'BF_INVALID_ARGUMENT');
  perform private.require(private.has_permission(p_org,
                            case p_kind when 'crews' then 'crews.manage_all'
                                        when 'rates' then 'work_rates.manage'
                                        else 'catalog.manage' end),
                          'BF_FORBIDDEN', '42501');
  perform private.require(jsonb_typeof(p_rows) = 'array' and jsonb_array_length(p_rows) between 1 and 5000,
                          'BF_IMPORT_SIZE');
  v_cached := private.idempotency_begin(p_org, p_key, 'import_catalog:' || p_kind, null);
  if v_cached is not null then return v_cached; end if;

  -- 1. Проверка всех строк до записи (обязательные поля, ссылки, дубли внутри файла).
  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_n := coalesce((v_row ->> 'row')::int, 0);
    if p_kind = 'units' then
      if private.norm(v_row ->> 'code') is null then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message', 'не указан код');
      end if;
      if private.norm(v_row ->> 'name') is null then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message', 'не указано название');
      end if;
      if private.norm(v_row ->> 'decimals') is not null and not (trim(v_row ->> 'decimals') ~ '^[0-4]$') then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message', 'знаков после запятой — число от 0 до 4');
      end if;
    elsif p_kind = 'rates' then
      if not exists (select 1 from public.crews c where c.organization_id = p_org
                     and private.norm(c.name) = private.norm(v_row ->> 'crew_name')) then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message',
          format('бригада «%s» не найдена', coalesce(v_row ->> 'crew_name', '')));
      end if;
      if private.norm(v_row ->> 'work_type') is null then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message', 'не указан вид работ');
      end if;
      if not exists (select 1 from public.units_of_measure u where u.organization_id = p_org
                     and private.norm(u.code) = private.norm(v_row ->> 'unit_code')) then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message',
          format('неизвестная единица «%s»', coalesce(v_row ->> 'unit_code', '')));
      end if;
      if private.parse_positive(v_row ->> 'rate') is null then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message',
          'тариф — число больше нуля, не больше 4 знаков после запятой');
      end if;
      if private.parse_date(v_row ->> 'valid_from') is null then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message',
          '«Действует с» — дата ГГГГ-ММ-ДД или ДД.ММ.ГГГГ');
      end if;
      if private.norm(v_row ->> 'currency') is not null and not (upper(trim(v_row ->> 'currency')) ~ '^[A-Z]{3}$') then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message', 'валюта — три латинские буквы, например TJS');
      end if;
      if private.norm(v_row ->> 'project_code') is not null then
        select p.id into v_project from public.projects p
        where p.organization_id = p_org and private.norm(p.code) = private.norm(v_row ->> 'project_code');
        if v_project is null then
          v_errors := v_errors || jsonb_build_object('row', v_n, 'message',
            format('объект с кодом «%s» не найден', v_row ->> 'project_code'));
        elsif not private.can(p_org, v_project, 'work_rates.manage') then
          v_errors := v_errors || jsonb_build_object('row', v_n, 'message',
            format('нет доступа к объекту «%s»', v_row ->> 'project_code'));
        end if;
        v_project := null;
      end if;
    else
      if private.norm(v_row ->> 'name') is null then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message', 'не указано название');
      end if;
      if p_kind in ('materials', 'services') and not exists (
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
      if p_kind = 'expense_categories' then
        if private.norm(v_row ->> 'color') is not null and private.expense_color(v_row ->> 'color') is null then
          v_errors := v_errors || jsonb_build_object('row', v_n, 'message',
            format('неизвестный цвет «%s»', v_row ->> 'color'));
        end if;
        if private.norm(v_row ->> 'via_warehouse') is not null
           and private.norm(v_row ->> 'via_warehouse') not in ('да', 'нет') then
          v_errors := v_errors || jsonb_build_object('row', v_n, 'message', '«Через склад» — да или нет');
        end if;
      end if;
      if p_kind in ('expense_categories', 'stages') and private.norm(v_row ->> 'sort_order') is not null
         and not (trim(v_row ->> 'sort_order') ~ '^\d{1,6}$') then
        v_errors := v_errors || jsonb_build_object('row', v_n, 'message', 'порядок — целое число');
      end if;
    end if;
  end loop;
  -- Дубли внутри файла: тот же ключ сравнения дважды.
  v_errors := v_errors || coalesce((
    select jsonb_agg(jsonb_build_object('row', d.row_no, 'message', 'повтор в файле: ' || d.k))
    from (
      select (r ->> 'row')::int as row_no, private.import_key_label(p_kind, r) as k,
             row_number() over (partition by private.import_key(p_kind, r) order by (r ->> 'row')::int) as dup
      from jsonb_array_elements(p_rows) r
    ) d where d.dup > 1), '[]');
  if jsonb_array_length(v_errors) > 0 then
    raise exception using errcode = 'P0001', message = 'BF_IMPORT_INVALID',
      detail = (select jsonb_agg(e) from (select e from jsonb_array_elements(v_errors) e
                                          order by (e ->> 'row')::int limit 50) x)::text;
  end if;

  -- 2. Запись.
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
    elsif p_kind = 'crews' then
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
    elsif p_kind = 'units' then
      select u.id into v_id from public.units_of_measure u
      where u.organization_id = p_org and private.norm(u.code) = private.norm(v_row ->> 'code');
      if v_id is null then
        insert into public.units_of_measure (organization_id, code, name, decimals)
        values (p_org, trim(v_row ->> 'code'), trim(v_row ->> 'name'),
                coalesce(nullif(trim(v_row ->> 'decimals'), '')::smallint, 3));
        v_created := v_created + 1;
      elsif p_mode = 'update' then
        -- Точность существующей единицы не меняем: по ней уже есть количества.
        update public.units_of_measure set name = trim(v_row ->> 'name') where id = v_id;
        v_updated := v_updated + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    elsif p_kind = 'expense_categories' then
      v_color := private.expense_color(v_row ->> 'color');
      select c.id into v_id from public.expense_categories c
      where c.organization_id = p_org and private.norm(c.name) = private.norm(v_row ->> 'name');
      if v_id is null then
        insert into public.expense_categories (organization_id, name, color, via_warehouse, sort_order)
        values (p_org, trim(v_row ->> 'name'), coalesce(v_color, 'gray'),
                coalesce(private.norm(v_row ->> 'via_warehouse') = 'да', false),
                coalesce(nullif(trim(v_row ->> 'sort_order'), '')::int, 0));
        v_created := v_created + 1;
      elsif p_mode = 'update' then
        update public.expense_categories
           set color = coalesce(v_color, color),
               via_warehouse = case when private.norm(v_row ->> 'via_warehouse') is null then via_warehouse
                                    else private.norm(v_row ->> 'via_warehouse') = 'да' end,
               sort_order = coalesce(nullif(trim(v_row ->> 'sort_order'), '')::int, sort_order)
         where id = v_id;
        v_updated := v_updated + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    elsif p_kind = 'stages' then
      select s.id into v_id from public.work_stages s
      where s.organization_id = p_org and private.norm(s.name) = private.norm(v_row ->> 'name');
      if v_id is null then
        insert into public.work_stages (organization_id, name, sort_order)
        values (p_org, trim(v_row ->> 'name'), coalesce(nullif(trim(v_row ->> 'sort_order'), '')::int, 0));
        v_created := v_created + 1;
      elsif p_mode = 'update' then
        update public.work_stages
           set sort_order = coalesce(nullif(trim(v_row ->> 'sort_order'), '')::int, sort_order)
         where id = v_id;
        v_updated := v_updated + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    elsif p_kind = 'services' then
      select s.id into v_id from public.services s
      where s.organization_id = p_org and private.norm(s.name) = private.norm(v_row ->> 'name');
      if v_id is null then
        select u.id into v_unit from public.units_of_measure u
        where u.organization_id = p_org and private.norm(u.code) = private.norm(v_row ->> 'unit_code');
        insert into public.services (organization_id, name, unit_id)
        values (p_org, trim(v_row ->> 'name'), v_unit);
        v_created := v_created + 1;
      else
        -- Единица существующей услуги не меняется: по ней уже есть факты.
        v_skipped := v_skipped + 1;
      end if;
    else
      select c.id into v_crew from public.crews c
      where c.organization_id = p_org and private.norm(c.name) = private.norm(v_row ->> 'crew_name');
      select p.id into v_project from public.projects p
      where p.organization_id = p_org and private.norm(p.code) = private.norm(v_row ->> 'project_code');
      select u.id into v_unit from public.units_of_measure u
      where u.organization_id = p_org and private.norm(u.code) = private.norm(v_row ->> 'unit_code');
      if exists (select 1 from public.work_rates w
                 where w.organization_id = p_org and w.crew_id = v_crew
                   and w.project_id is not distinct from v_project
                   and private.norm(w.work_type) = private.norm(v_row ->> 'work_type')
                   and w.valid_from = private.parse_date(v_row ->> 'valid_from')) then
        -- Тариф на эту дату уже есть: не меняем (он мог попасть в акт, Д-70). Новая цена — новая дата.
        v_skipped := v_skipped + 1;
      else
        insert into public.work_rates (organization_id, crew_id, project_id, work_type, unit_id, rate, currency,
                                       valid_from, note)
        values (p_org, v_crew, v_project, trim(v_row ->> 'work_type'), v_unit,
                private.parse_positive(v_row ->> 'rate'),
                upper(coalesce(nullif(trim(v_row ->> 'currency'), ''), 'TJS')),
                private.parse_date(v_row ->> 'valid_from'), nullif(trim(v_row ->> 'note'), ''));
        v_created := v_created + 1;
      end if;
    end if;
    v_id := null; v_foreman := null; v_unit := null; v_crew := null; v_project := null;
  end loop;

  v_result := jsonb_build_object('created', v_created, 'updated', v_updated, 'skipped', v_skipped);
  perform private.idempotency_finish(p_org, p_key, v_result);
  return v_result;
end $$;

-- ROLLBACK: вернуть import_catalog из 20261205000000; drop function private.parse_date(text),
-- private.parse_positive(text), private.expense_color(text), private.import_key(text, jsonb),
-- private.import_key_label(text, jsonb).
