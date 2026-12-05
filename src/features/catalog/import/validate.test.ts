import { describe, expect, it } from "vitest";

import { IMPORT_KINDS, IMPORT_PERMISSION, isImportKind } from "./columns";
import { parseSheet, type Cell } from "./parse";
import {
  importKey,
  parseImportDate,
  parsePositive,
  validateRow,
  type ImportLookups,
} from "./validate";

const lookups: ImportLookups = {
  unitCodes: new Set(["м²", "меш"]),
  crewNames: new Set(["бригада каримова"]),
  projectCodes: new Set(["p1"]),
  foremanEmails: new Set(["foreman@t.local"]),
};
const row = (r: Record<string, string>) => ({ row: 2, ...r });

describe("parseImportDate", () => {
  it("принимает ГГГГ-ММ-ДД и ДД.ММ.ГГГГ", () => {
    expect(parseImportDate("2026-12-01")).toBe("2026-12-01");
    expect(parseImportDate("01.12.2026")).toBe("2026-12-01");
  });
  it("отклоняет несуществующие и чужие форматы", () => {
    expect(parseImportDate("2026-02-30")).toBeNull();
    expect(parseImportDate("31.04.2026")).toBeNull();
    expect(parseImportDate("1 декабря")).toBeNull();
    expect(parseImportDate("")).toBeNull();
  });
});

describe("parsePositive", () => {
  it("принимает точку и запятую, до 4 знаков", () => {
    expect(parsePositive("30")).toBe(30);
    expect(parsePositive("12,5")).toBe(12.5);
    expect(parsePositive("0.0001")).toBe(0.0001);
  });
  it("отклоняет ноль, минус, текст и 5 знаков", () => {
    expect(parsePositive("0")).toBeNull();
    expect(parsePositive("-1")).toBeNull();
    expect(parsePositive("abc")).toBeNull();
    expect(parsePositive("1.12345")).toBeNull();
  });
});

describe("справочники импорта", () => {
  it("у каждого справочника есть право и непустые колонки", () => {
    for (const [kind, def] of Object.entries(IMPORT_KINDS)) {
      expect(isImportKind(kind)).toBe(true);
      expect(def.columns.some((c) => c.required)).toBe(true);
      expect(IMPORT_PERMISSION[kind as keyof typeof IMPORT_PERMISSION]).toBeTruthy();
    }
    expect(IMPORT_PERMISSION.rates).toBe("work_rates.manage");
    expect(IMPORT_PERMISSION.crews).toBe("crews.manage_all");
    expect(isImportKind("toString")).toBe(false);
  });

  it("parseSheet читает шаблон тарифов по названиям колонок в любом порядке", () => {
    const matrix: Cell[][] = [
      ["Тариф", "Бригада", "Вид работ", "Единица", "Действует с"],
      [30, "Бригада Каримова", "Штукатурка", "м²", new Date(Date.UTC(2026, 11, 1))],
    ];
    const { rows, errors } = parseSheet("rates", matrix);
    expect(errors).toEqual([]);
    expect(rows[0]).toMatchObject({
      crew_name: "Бригада Каримова",
      work_type: "Штукатурка",
      rate: "30",
      valid_from: "2026-12-01",
    });
  });

  it("parseSheet сообщает об отсутствующих обязательных колонках", () => {
    const { errors } = parseSheet("units", [["Название"], ["Мешок"]]);
    expect(errors[0]?.message).toContain("«Код»");
  });
});

describe("validateRow", () => {
  it("тариф: корректная строка без ошибок", () => {
    const r = row({
      crew_name: "Бригада Каримова",
      work_type: "Штукатурка",
      unit_code: "м²",
      rate: "30,5",
      valid_from: "01.12.2026",
      currency: "tjs",
      project_code: "P1",
    });
    expect(validateRow("rates", r, lookups)).toEqual([]);
  });
  it("тариф: все ссылки и форматы проверяются", () => {
    const r = row({
      crew_name: "Неизвестная",
      work_type: "Работа",
      unit_code: "кг",
      rate: "0",
      valid_from: "завтра",
      currency: "ТЖС",
      project_code: "X9",
    });
    expect(validateRow("rates", r, lookups)).toHaveLength(6);
  });
  it("категория: цвет по-русски и да/нет", () => {
    expect(
      validateRow(
        "expense_categories",
        row({ name: "А", color: "Синий", via_warehouse: "Да" }),
        lookups,
      ),
    ).toEqual([]);
    expect(
      validateRow(
        "expense_categories",
        row({ name: "А", color: "розовый", via_warehouse: "возможно" }),
        lookups,
      ),
    ).toHaveLength(2);
  });
  it("единица: знаков после запятой 0…4", () => {
    expect(
      validateRow("units", row({ code: "шт", name: "Штука", decimals: "0" }), lookups),
    ).toEqual([]);
    expect(
      validateRow("units", row({ code: "шт", name: "Штука", decimals: "5" }), lookups),
    ).toHaveLength(1);
  });
  it("услуга и этап", () => {
    expect(validateRow("services", row({ name: "Аренда", unit_code: "кг" }), lookups)).toHaveLength(
      1,
    );
    expect(validateRow("stages", row({ name: "Кладка", sort_order: "x" }), lookups)).toHaveLength(
      1,
    );
    expect(validateRow("stages", row({ name: "Кладка", sort_order: "20" }), lookups)).toEqual([]);
  });
});

describe("importKey", () => {
  it("совпадает по регистру и пробелам", () => {
    expect(importKey("units", row({ code: " МЕШ " }))).toBe(
      importKey("units", row({ code: "меш" })),
    );
    expect(importKey("stages", row({ name: "Кладка  стен" }))).toBe(
      importKey("stages", row({ name: "кладка стен" })),
    );
  });
  it("тариф: разные даты — разные ключи, формат даты не важен", () => {
    const base = { crew_name: "Б", work_type: "Р", project_code: "" };
    expect(importKey("rates", row({ ...base, valid_from: "01.12.2026" }))).toBe(
      importKey("rates", row({ ...base, valid_from: "2026-12-01" })),
    );
    expect(importKey("rates", row({ ...base, valid_from: "2026-12-01" }))).not.toBe(
      importKey("rates", row({ ...base, valid_from: "2027-01-01" })),
    );
  });
});
