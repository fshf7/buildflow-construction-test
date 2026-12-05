/** Колонки шаблонов импорта справочников (Д-85). Цен в справочниках нет. */
export type ImportKind =
  | "materials"
  | "suppliers"
  | "crews"
  | "units"
  | "expense_categories"
  | "stages"
  | "services"
  | "rates";

/** Право, нужное для импорта справочника (проверяется и на сервере, и в БД — import_catalog). */
export const IMPORT_PERMISSION: Record<
  ImportKind,
  "catalog.manage" | "crews.manage_all" | "work_rates.manage"
> = {
  materials: "catalog.manage",
  suppliers: "catalog.manage",
  crews: "crews.manage_all",
  units: "catalog.manage",
  expense_categories: "catalog.manage",
  stages: "catalog.manage",
  services: "catalog.manage",
  rates: "work_rates.manage",
};

export type ImportColumn = {
  key: string;
  header: string;
  required: boolean;
  example: string;
  hint?: string;
};

export const IMPORT_KINDS: Record<
  ImportKind,
  {
    title: string;
    /** Можно ли обновлять существующие строки (иначе существующие всегда пропускаются). */
    updatable: boolean;
    columns: ImportColumn[];
  }
> = {
  materials: {
    title: "Материалы",
    updatable: true,
    columns: [
      { key: "name", header: "Название", required: true, example: "Цемент М400" },
      {
        key: "unit_code",
        header: "Единица",
        required: true,
        example: "меш",
        hint: "код единицы: шт, кг, т, м, м², м³, л, меш",
      },
      {
        key: "code",
        header: "Код",
        required: false,
        example: "CEM-400",
        hint: "если указан — сопоставление по коду",
      },
      { key: "category", header: "Категория", required: false, example: "Сыпучие" },
    ],
  },
  suppliers: {
    title: "Поставщики",
    updatable: true,
    columns: [
      { key: "name", header: "Название", required: true, example: "ООО «СтройСнаб»" },
      {
        key: "tax_id",
        header: "ИНН",
        required: false,
        example: "0123456789",
        hint: "если указан — сопоставление по ИНН",
      },
      { key: "phone", header: "Телефон", required: false, example: "+992 900 00 00 01" },
      { key: "contact_person", header: "Контактное лицо", required: false, example: "Иванов И." },
      { key: "address", header: "Адрес", required: false, example: "г. Душанбе" },
    ],
  },
  crews: {
    title: "Бригады",
    updatable: true,
    columns: [
      { key: "name", header: "Название", required: true, example: "Бригада Каримова" },
      { key: "leader_name", header: "Бригадир", required: false, example: "Каримов Б." },
      { key: "phone", header: "Телефон", required: false, example: "+992 900 00 00 02" },
      {
        key: "foreman_email",
        header: "Email прораба",
        required: false,
        example: "foreman@company.tj",
        hint: "ответственный прораб — участник с ролью «Прораб»",
      },
    ],
  },
  units: {
    title: "Единицы измерения",
    updatable: true,
    columns: [
      {
        key: "code",
        header: "Код",
        required: true,
        example: "меш",
        hint: "короткое обозначение; по нему сопоставляются единицы",
      },
      { key: "name", header: "Название", required: true, example: "Мешок" },
      {
        key: "decimals",
        header: "Знаков после запятой",
        required: false,
        example: "0",
        hint: "от 0 до 4, по умолчанию 3; у существующей единицы не меняется",
      },
    ],
  },
  expense_categories: {
    title: "Категории затрат",
    updatable: true,
    columns: [
      { key: "name", header: "Название", required: true, example: "Конструктив" },
      {
        key: "color",
        header: "Цвет",
        required: false,
        example: "синий",
        hint: "фиолетовый, синий, бирюзовый, зелёный, жёлтый, оранжевый, красный, серый (по умолчанию серый)",
      },
      {
        key: "via_warehouse",
        header: "Через склад",
        required: false,
        example: "да",
        hint: "да — расход сначала принимает склад; нет (по умолчанию) — не принимает",
      },
      {
        key: "sort_order",
        header: "Порядок",
        required: false,
        example: "10",
        hint: "целое число; меньше — выше в списке",
      },
    ],
  },
  stages: {
    title: "Этапы работ",
    updatable: true,
    columns: [
      { key: "name", header: "Название", required: true, example: "Кладка" },
      {
        key: "sort_order",
        header: "Порядок",
        required: false,
        example: "20",
        hint: "целое число; меньше — выше в списке",
      },
    ],
  },
  services: {
    title: "Услуги",
    updatable: false,
    columns: [
      { key: "name", header: "Название", required: true, example: "Аренда опалубки" },
      {
        key: "unit_code",
        header: "Единица",
        required: true,
        example: "м²",
        hint: "код единицы из справочника; у существующей услуги не меняется",
      },
    ],
  },
  rates: {
    title: "Договорные тарифы",
    updatable: false,
    columns: [
      {
        key: "crew_name",
        header: "Бригада",
        required: true,
        example: "Бригада Каримова",
        hint: "название бригады из справочника",
      },
      { key: "work_type", header: "Вид работ", required: true, example: "Штукатурка стен" },
      {
        key: "unit_code",
        header: "Единица",
        required: true,
        example: "м²",
        hint: "код единицы из справочника",
      },
      {
        key: "rate",
        header: "Тариф",
        required: true,
        example: "30",
        hint: "за единицу, число больше нуля",
      },
      {
        key: "valid_from",
        header: "Действует с",
        required: true,
        example: "2026-12-01",
        hint: "ГГГГ-ММ-ДД или ДД.ММ.ГГГГ; тариф на эту дату, который уже есть, не меняется — для новой цены укажите новую дату",
      },
      {
        key: "currency",
        header: "Валюта",
        required: false,
        example: "TJS",
        hint: "три латинские буквы, по умолчанию TJS",
      },
      {
        key: "project_code",
        header: "Код объекта",
        required: false,
        example: "P1",
        hint: "пусто — тариф действует на всех объектах",
      },
      { key: "note", header: "Примечание", required: false, example: "" },
    ],
  },
};

export function isImportKind(v: unknown): v is ImportKind {
  return typeof v === "string" && Object.hasOwn(IMPORT_KINDS, v);
}

export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
