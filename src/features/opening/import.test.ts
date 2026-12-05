import { describe, expect, it } from "vitest";

import { resolveOpeningSheet, type OpeningLookups } from "./import";

const lookups: OpeningLookups = {
  materials: [
    { id: "m1", name: "Цемент М400", code: "CEM-400" },
    { id: "m2", name: "Песок", code: null },
    { id: "m3", name: "Гвозди", code: null },
    { id: "m4", name: "гвозди", code: null },
  ],
  accounts: [
    { id: "a1", name: "Главная касса", currency: "TJS" },
    { id: "a2", name: "Банк", currency: "TJS" },
    { id: "a3", name: "Банк", currency: "USD" },
  ],
  suppliers: [
    { id: "s1", name: "ООО СтройСнаб", taxId: "0123456789" },
    { id: "s2", name: "ООО Песок", taxId: null },
  ],
  projects: [{ id: "p1", code: "P1" }],
};

describe("resolveOpeningSheet: остатки склада", () => {
  it("находит материал по названию и по коду, количества без цен", () => {
    const r = resolveOpeningSheet(
      "STOCK",
      [
        ["Материал", "Количество"],
        ["цемент  м400", "120,5"],
        ["Песок", "10"],
      ],
      lookups,
    );
    expect(r.fileErrors).toEqual([]);
    expect(r.lines).toEqual([
      { materialId: "m1", quantity: "120.5" },
      { materialId: "m2", quantity: "10" },
    ]);
  });
  it("повтор материала, неизвестный, неоднозначный и плохое количество — ошибки, строк нет", () => {
    const r = resolveOpeningSheet(
      "STOCK",
      [
        ["Материал", "Количество"],
        ["Песок", "10"],
        ["песок", "5"],
        ["Кирпич", "1"],
        ["Гвозди", "2"],
        ["Цемент М400", "0"],
      ],
      lookups,
    );
    expect(r.lines).toEqual([]);
    const msgs = r.rows.map((x) => x.messages.join("; "));
    expect(msgs[0]).toBe("");
    expect(msgs[1]).toContain("повтор строки 2");
    expect(msgs[2]).toContain("не найден");
    expect(msgs[3]).toContain("несколько");
    expect(msgs[4]).toContain("количество");
  });
});

describe("resolveOpeningSheet: кассы", () => {
  it("касса по названию; одинаковые названия различает валюта", () => {
    const r = resolveOpeningSheet(
      "CASH",
      [
        ["Касса / счёт", "Сумма", "Валюта"],
        ["Главная касса", "50000", ""],
        ["Банк", "100,50", "usd"],
      ],
      lookups,
    );
    expect(r.lines).toEqual([
      { accountId: "a1", amount: "50000" },
      { accountId: "a3", amount: "100.50" },
    ]);
  });
  it("двусмысленное название без валюты и чужая валюта — ошибки", () => {
    const r = resolveOpeningSheet(
      "CASH",
      [
        ["Касса / счёт", "Сумма", "Валюта"],
        ["Банк", "1", ""],
        ["Главная касса", "1", "EUR"],
        ["Главная касса", "1.234", ""],
      ],
      lookups,
    );
    expect(r.lines).toEqual([]);
    expect(r.rows[0]!.messages[0]).toContain("несколько касс");
    expect(r.rows[1]!.messages[0]).toContain("нет валюты EUR");
    expect(r.rows[2]!.messages[0]).toContain("сумма");
  });
});

describe("resolveOpeningSheet: долги", () => {
  it("поставщик по ИНН и названию, объект и срок", () => {
    const r = resolveOpeningSheet(
      "PAYABLES",
      [
        ["Поставщик", "Сумма", "Валюта", "Основание", "Код объекта", "Срок оплаты"],
        ["0123456789", "12000", "", "Акт сверки № 12", "p1", "31.12.2026"],
        ["ООО Песок", "500", "usd", "Договор 5", "", ""],
      ],
      lookups,
    );
    expect(r.fileErrors).toEqual([]);
    expect(r.lines).toEqual([
      {
        supplierId: "s1",
        projectId: "p1",
        amount: "12000",
        currency: "TJS",
        basis: "Акт сверки № 12",
        dueDate: "2026-12-31",
      },
      {
        supplierId: "s2",
        projectId: "",
        amount: "500",
        currency: "USD",
        basis: "Договор 5",
        dueDate: "",
      },
    ]);
  });
  it("ошибки: поставщик, валюта, основание, объект, срок", () => {
    const r = resolveOpeningSheet(
      "PAYABLES",
      [
        ["Поставщик", "Сумма", "Валюта", "Основание", "Код объекта", "Срок оплаты"],
        ["Нет такого", "1", "EUR", "ок", "X", "скоро"],
      ],
      lookups,
    );
    expect(r.lines).toEqual([]);
    expect(r.rows[0]!.messages).toHaveLength(5);
  });
  it("нет обязательной колонки — ошибка файла", () => {
    const r = resolveOpeningSheet(
      "PAYABLES",
      [
        ["Поставщик", "Сумма"],
        ["ООО Песок", "1"],
      ],
      lookups,
    );
    expect(r.fileErrors[0]?.message).toContain("«Основание»");
    expect(r.lines).toEqual([]);
  });
});
