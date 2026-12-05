import type { ImportColumn } from "@/features/catalog/import/columns";
import {
  field,
  parseTable,
  type Cell,
  type ImportRow,
  type RowError,
} from "@/features/catalog/import/parse";
import { norm, parseImportDate, parsePositive } from "@/features/catalog/import/validate";

import type { OpeningKind } from "./schemas";

/**
 * Загрузка строк «Ввода остатков» из Excel (FR-OPN-02). Файл разбирается и проверяется до записи:
 * ссылки на материалы, кассы, поставщиков и объекты ищутся по названию (или коду / ИНН), все ошибки
 * показываются по строкам. Остатки склада — количества без цен (Д-61). Ничего не записывается:
 * проверенные строки попадают в черновик документа, который бухгалтер просматривает и проводит.
 */
export const OPENING_IMPORT_COLUMNS: Record<OpeningKind, ImportColumn[]> = {
  STOCK: [
    {
      key: "material",
      header: "Материал",
      required: true,
      example: "Цемент М400",
      hint: "название или код материала из справочника",
    },
    {
      key: "quantity",
      header: "Количество",
      required: true,
      example: "120",
      hint: "число больше нуля, до 4 знаков после запятой; цен нет",
    },
  ],
  CASH: [
    {
      key: "account",
      header: "Касса / счёт",
      required: true,
      example: "Главная касса",
      hint: "название кассы или счёта, как в системе",
    },
    {
      key: "amount",
      header: "Сумма",
      required: true,
      example: "50000",
      hint: "остаток на дату ввода, число больше нуля, до 2 знаков",
    },
    {
      key: "currency",
      header: "Валюта",
      required: false,
      example: "TJS",
      hint: "нужна, только если у касс одинаковое название; иначе сверяется с валютой кассы",
    },
  ],
  PAYABLES: [
    {
      key: "supplier",
      header: "Поставщик",
      required: true,
      example: "ООО «СтройСнаб»",
      hint: "название или ИНН поставщика из справочника",
    },
    {
      key: "amount",
      header: "Сумма",
      required: true,
      example: "12000",
      hint: "сумма долга, до 2 знаков",
    },
    {
      key: "currency",
      header: "Валюта",
      required: false,
      example: "TJS",
      hint: "TJS, USD, RUB или CNY; по умолчанию TJS",
    },
    {
      key: "basis",
      header: "Основание",
      required: true,
      example: "Акт сверки № 12 от 30.11.2026",
      hint: "договор, акт сверки — от 3 до 300 символов",
    },
    {
      key: "project",
      header: "Код объекта",
      required: false,
      example: "P1",
      hint: "пусто — долг не привязан к объекту",
    },
    {
      key: "due_date",
      header: "Срок оплаты",
      required: false,
      example: "2026-12-31",
      hint: "ГГГГ-ММ-ДД или ДД.ММ.ГГГГ",
    },
  ],
};

export const DEBT_CURRENCIES = ["TJS", "USD", "RUB", "CNY"] as const;

export type OpeningLookups = {
  materials: { id: string; name: string; code: string | null }[];
  accounts: { id: string; name: string; currency: string }[];
  suppliers: { id: string; name: string; taxId: string | null }[];
  projects: { id: string; code: string }[];
};

/** Строка предпросмотра: исходные значения ячеек и ошибки. */
export type OpeningPreviewRow = { row: number; values: Record<string, string>; messages: string[] };
/** Строка черновика в формате формы «Ввод остатков» (идентификаторы вместо названий). */
export type OpeningLine = Record<string, string>;

export type OpeningImportResult = {
  rows: OpeningPreviewRow[];
  /** Строки для формы; пусто, если в файле есть хотя бы одна ошибка (всё или ничего). */
  lines: OpeningLine[];
  fileErrors: RowError[];
};

const MAX_OPENING_ROWS = 2000;

function resolveRow(
  kind: OpeningKind,
  r: ImportRow,
  lookups: OpeningLookups,
): { line: OpeningLine | null; messages: string[] } {
  const messages: string[] = [];
  if (kind === "STOCK") {
    const key = norm(field(r, "material"));
    const found = lookups.materials.filter((m) => norm(m.code) === key || norm(m.name) === key);
    // Совпадение по коду приоритетнее совпадения по названию.
    const byCode = found.filter((m) => norm(m.code) === key);
    const pick = byCode.length > 0 ? byCode : found;
    if (pick.length === 0)
      messages.push(`материал «${field(r, "material")}» не найден в справочнике`);
    else if (pick.length > 1)
      messages.push(`несколько материалов называются «${field(r, "material")}» — укажите код`);
    const qty = parsePositive(field(r, "quantity"), 4);
    if (qty === null)
      messages.push("количество — число больше нуля, не больше 4 знаков после запятой");
    if (messages.length > 0) return { line: null, messages };
    return {
      line: { materialId: pick[0]!.id, quantity: field(r, "quantity").replace(",", ".") },
      messages,
    };
  }

  if (kind === "CASH") {
    const key = norm(field(r, "account"));
    const currency = field(r, "currency").toUpperCase();
    let found = lookups.accounts.filter((a) => norm(a.name) === key);
    if (found.length === 0) messages.push(`касса «${field(r, "account")}» не найдена`);
    else if (currency) {
      const byCurrency = found.filter((a) => a.currency === currency);
      if (byCurrency.length === 0)
        messages.push(`у кассы «${field(r, "account")}» нет валюты ${currency}`);
      found = byCurrency;
    }
    if (found.length > 1)
      messages.push(`несколько касс называются «${field(r, "account")}» — укажите валюту`);
    const amount = parsePositive(field(r, "amount"), 2);
    if (amount === null)
      messages.push("сумма — число больше нуля, не больше 2 знаков после запятой");
    if (messages.length > 0) return { line: null, messages };
    return {
      line: { accountId: found[0]!.id, amount: field(r, "amount").replace(",", ".") },
      messages,
    };
  }

  // PAYABLES
  const key = norm(field(r, "supplier"));
  const found = lookups.suppliers.filter((s) => norm(s.taxId) === key || norm(s.name) === key);
  const byTax = found.filter((s) => norm(s.taxId) === key);
  const pick = byTax.length > 0 ? byTax : found;
  if (pick.length === 0)
    messages.push(`поставщик «${field(r, "supplier")}» не найден в справочнике`);
  else if (pick.length > 1)
    messages.push(`несколько поставщиков называются «${field(r, "supplier")}» — укажите ИНН`);
  if (parsePositive(field(r, "amount"), 2) === null)
    messages.push("сумма — число больше нуля, не больше 2 знаков после запятой");
  const currency = (field(r, "currency") || "TJS").toUpperCase();
  if (!(DEBT_CURRENCIES as readonly string[]).includes(currency))
    messages.push(`валюта — одна из ${DEBT_CURRENCIES.join(", ")}`);
  const basis = field(r, "basis");
  if (basis.length < 3 || basis.length > 300) messages.push("основание — от 3 до 300 символов");
  let projectId = "";
  if (field(r, "project")) {
    const p = lookups.projects.find((x) => norm(x.code) === norm(field(r, "project")));
    if (!p) messages.push(`объект с кодом «${field(r, "project")}» не найден среди активных`);
    else projectId = p.id;
  }
  let dueDate = "";
  if (field(r, "due_date")) {
    const d = parseImportDate(field(r, "due_date"));
    if (!d) messages.push("срок оплаты — дата ГГГГ-ММ-ДД или ДД.ММ.ГГГГ");
    else dueDate = d;
  }
  if (messages.length > 0) return { line: null, messages };
  return {
    line: {
      supplierId: pick[0]!.id,
      projectId,
      amount: field(r, "amount").replace(",", "."),
      currency,
      basis,
      dueDate,
    },
    messages,
  };
}

/** Ключ строки для поиска повторов в файле: что именно остаток считается дважды. */
function dupKey(kind: OpeningKind, line: OpeningLine): string {
  if (kind === "STOCK") return `m:${line.materialId}`;
  if (kind === "CASH") return `a:${line.accountId}`;
  return `s:${line.supplierId}|${line.projectId}|${norm(line.basis)}|${line.currency}`;
}

/**
 * Разбор листа «Ввода остатков» → предпросмотр и строки формы. Всё или ничего: если есть хотя бы
 * одна ошибка (в строке, в заголовке или повтор), `lines` пустой.
 */
export function resolveOpeningSheet(
  kind: OpeningKind,
  matrix: Cell[][],
  lookups: OpeningLookups,
): OpeningImportResult {
  const columns = OPENING_IMPORT_COLUMNS[kind];
  const { rows, errors } = parseTable(columns, matrix);
  if (rows.length === 0) return { rows: [], lines: [], fileErrors: errors };
  if (rows.length > MAX_OPENING_ROWS)
    return {
      rows: [],
      lines: [],
      fileErrors: [
        { row: rows[MAX_OPENING_ROWS]!.row, message: `Не больше ${MAX_OPENING_ROWS} строк за раз` },
      ],
    };

  const rowErrors = new Map<number, string[]>();
  for (const e of errors) rowErrors.set(e.row, [...(rowErrors.get(e.row) ?? []), e.message]);

  const lines: OpeningLine[] = [];
  const seen = new Map<string, number>();
  const preview: OpeningPreviewRow[] = rows.map((r) => {
    const messages = [...(rowErrors.get(r.row) ?? [])];
    const resolved = resolveRow(kind, r, lookups);
    messages.push(...resolved.messages);
    if (resolved.line) {
      const key = dupKey(kind, resolved.line);
      const first = seen.get(key);
      if (first !== undefined) messages.push(`повтор строки ${first}`);
      else seen.set(key, r.row);
      lines.push(resolved.line);
    }
    return {
      row: r.row,
      values: Object.fromEntries(columns.map((c) => [c.key, field(r, c.key)])),
      messages,
    };
  });
  const hasErrors =
    preview.some((p) => p.messages.length > 0) || errors.some((e) => !rowErrors.has(e.row));
  return {
    rows: preview,
    lines: hasErrors ? [] : lines,
    fileErrors: errors.filter((e) => !rows.some((r) => r.row === e.row)),
  };
}
