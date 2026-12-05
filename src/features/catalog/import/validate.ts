import type { ImportKind } from "./columns";
import { field, type ImportRow } from "./parse";

/** Нормализация для сравнения: без регистра и лишних пробелов — как private.norm в БД. */
export const norm = (s: string | null | undefined) =>
  (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export const EXPENSE_COLOR_NAMES: Record<string, string> = {
  violet: "violet",
  фиолетовый: "violet",
  blue: "blue",
  синий: "blue",
  teal: "teal",
  бирюзовый: "teal",
  green: "green",
  зелёный: "green",
  зеленый: "green",
  amber: "amber",
  жёлтый: "amber",
  желтый: "amber",
  orange: "orange",
  оранжевый: "orange",
  red: "red",
  красный: "red",
  gray: "gray",
  серый: "gray",
};

/** Дата из файла: ГГГГ-ММ-ДД или ДД.ММ.ГГГГ → ГГГГ-ММ-ДД; не дата — null. */
export function parseImportDate(raw: string): string | null {
  const v = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const dmy = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(v);
  const parts = iso
    ? { y: Number(iso[1]), m: Number(iso[2]), d: Number(iso[3]) }
    : dmy
      ? { y: Number(dmy[3]), m: Number(dmy[2]), d: Number(dmy[1]) }
      : null;
  if (!parts) return null;
  const { y, m, d } = parts;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d)
    return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Число больше нуля с точкой или запятой, до `maxDecimals` знаков после запятой (по умолчанию 4). */
export function parsePositive(raw: string, maxDecimals = 4): number | null {
  const v = raw.trim().replace(",", ".");
  if (!new RegExp(`^\\d{1,14}(\\.\\d{1,${maxDecimals}})?$`).test(v)) return null;
  const n = Number(v);
  return n > 0 ? n : null;
}

/** Ключ сравнения «такая строка уже есть» — тот же, что private.import_key в БД. */
export function importKey(kind: ImportKind, r: ImportRow): string {
  switch (kind) {
    case "materials":
      return field(r, "code") ? `c:${norm(field(r, "code"))}` : `n:${norm(field(r, "name"))}`;
    case "suppliers":
      return field(r, "tax_id") ? `t:${norm(field(r, "tax_id"))}` : `n:${norm(field(r, "name"))}`;
    case "units":
      return `c:${norm(field(r, "code"))}`;
    case "rates":
      return `r:${norm(field(r, "crew_name"))}|${norm(field(r, "project_code"))}|${norm(field(r, "work_type"))}|${parseImportDate(field(r, "valid_from")) ?? ""}`;
    default:
      return `n:${norm(field(r, "name"))}`;
  }
}

/** Подпись ключа для сообщения «повтор в файле». */
export function importKeyLabel(kind: ImportKind, r: ImportRow): string {
  switch (kind) {
    case "materials":
      return field(r, "code") ? `код ${field(r, "code")}` : field(r, "name");
    case "suppliers":
      return field(r, "tax_id") ? `ИНН ${field(r, "tax_id")}` : field(r, "name");
    case "units":
      return `код ${field(r, "code")}`;
    case "rates":
      return `${field(r, "crew_name")} · ${field(r, "work_type")} · ${field(r, "valid_from")}`;
    default:
      return field(r, "name");
  }
}

/** Что уже есть в организации — наборы для проверки ссылок. Значения — после norm(). */
export type ImportLookups = {
  unitCodes: Set<string>;
  crewNames: Set<string>;
  projectCodes: Set<string>;
  foremanEmails: Set<string>;
};

/**
 * Проверка строки по правилам справочника (то же делает БД при импорте — она главная).
 * Возвращает сообщения об ошибках строки; пусто — строка корректна.
 */
export function validateRow(kind: ImportKind, r: ImportRow, lookups: ImportLookups): string[] {
  const out: string[] = [];
  const unitKnown = () => lookups.unitCodes.has(norm(field(r, "unit_code")));
  switch (kind) {
    case "materials":
    case "services":
      if (field(r, "unit_code") && !unitKnown())
        out.push(`неизвестная единица «${field(r, "unit_code")}»`);
      break;
    case "crews":
      if (field(r, "foreman_email") && !lookups.foremanEmails.has(norm(field(r, "foreman_email"))))
        out.push(`прораб ${field(r, "foreman_email")} не найден среди активных прорабов`);
      break;
    case "units":
      if (field(r, "decimals") && !/^[0-4]$/.test(field(r, "decimals")))
        out.push("знаков после запятой — число от 0 до 4");
      break;
    case "expense_categories":
      if (field(r, "color") && !EXPENSE_COLOR_NAMES[norm(field(r, "color"))])
        out.push(`неизвестный цвет «${field(r, "color")}»`);
      if (field(r, "via_warehouse") && !["да", "нет"].includes(norm(field(r, "via_warehouse"))))
        out.push("«Через склад» — да или нет");
      if (field(r, "sort_order") && !/^\d{1,6}$/.test(field(r, "sort_order")))
        out.push("порядок — целое число");
      break;
    case "stages":
      if (field(r, "sort_order") && !/^\d{1,6}$/.test(field(r, "sort_order")))
        out.push("порядок — целое число");
      break;
    case "rates":
      if (!lookups.crewNames.has(norm(field(r, "crew_name"))))
        out.push(`бригада «${field(r, "crew_name")}» не найдена`);
      if (field(r, "unit_code") && !unitKnown())
        out.push(`неизвестная единица «${field(r, "unit_code")}»`);
      if (field(r, "rate") && parsePositive(field(r, "rate")) === null)
        out.push("тариф — число больше нуля, не больше 4 знаков после запятой");
      if (field(r, "valid_from") && parseImportDate(field(r, "valid_from")) === null)
        out.push("«Действует с» — дата ГГГГ-ММ-ДД или ДД.ММ.ГГГГ");
      if (field(r, "currency") && !/^[A-Za-z]{3}$/.test(field(r, "currency")))
        out.push("валюта — три латинские буквы, например TJS");
      if (field(r, "project_code") && !lookups.projectCodes.has(norm(field(r, "project_code"))))
        out.push(`объект с кодом «${field(r, "project_code")}» не найден`);
      break;
    default:
      break;
  }
  return out;
}
