import { describe, expect, it } from "vitest";

import { buildChecklist, checklistProgress, type OnboardingCounts } from "./checklist";

const empty: OnboardingCounts = {
  members_active: 1,
  members_by_role: { org_admin: 1 },
  materials: 0,
  suppliers: 0,
  projects: 0,
  projects_structured: 0,
  opening_stock: 0,
  opening_cash: 0,
  opening_payables: 0,
  receipts_posted: 0,
  issues_posted: 0,
};

describe("buildChecklist", () => {
  it("чистая организация: ничего не выполнено, у каждого пункта есть экран", () => {
    const items = buildChecklist(empty);
    expect(items.map((i) => i.done)).toEqual([false, false, false, false, false]);
    expect(items.every((i) => i.href.startsWith("/"))).toBe(true);
    expect(items.find((i) => i.id === "project")!.href).toBe("/projects/new");
    expect(checklistProgress(items)).toEqual({ done: 0, total: 5 });
  });

  it("сотрудники: нужен кто-то кроме администратора; недостающие роли — в подсказке", () => {
    const items = buildChecklist({
      ...empty,
      members_active: 3,
      members_by_role: { org_admin: 1, accountant: 1, warehouse: 1 },
    });
    const m = items.find((i) => i.id === "members")!;
    expect(m.done).toBe(true);
    expect(m.detail).toContain("кассир");
    expect(m.detail).not.toContain("бухгалтер,");
  });

  it("справочники: нужны и материал, и поставщик", () => {
    const only = buildChecklist({ ...empty, materials: 5 });
    expect(only.find((i) => i.id === "catalog")!.done).toBe(false);
    const both = buildChecklist({ ...empty, materials: 5, suppliers: 1 });
    expect(both.find((i) => i.id === "catalog")!.done).toBe(true);
  });

  it("объект: засчитывается только с блоком и этажом", () => {
    const bare = buildChecklist({ ...empty, projects: 1 }).find((i) => i.id === "project")!;
    expect(bare.done).toBe(false);
    expect(bare.href).toBe("/projects");
    const full = buildChecklist({ ...empty, projects: 1, projects_structured: 1 }).find(
      (i) => i.id === "project",
    )!;
    expect(full.done).toBe(true);
  });

  it("остатки: все три вида; подпункты показывают, чего нет", () => {
    const partial = buildChecklist({ ...empty, opening_stock: 1, opening_cash: 1 }).find(
      (i) => i.id === "opening",
    )!;
    expect(partial.done).toBe(false);
    expect(partial.parts).toEqual([
      { label: "Склад", done: true },
      { label: "Кассы и счета", done: true },
      { label: "Долги поставщикам", done: false },
    ]);
    expect(
      buildChecklist({ ...empty, opening_stock: 1, opening_cash: 2, opening_payables: 1 }).find(
        (i) => i.id === "opening",
      )!.done,
    ).toBe(true);
  });

  it("первые операции: и приёмка, и выдача", () => {
    expect(
      buildChecklist({ ...empty, receipts_posted: 1 }).find((i) => i.id === "first_ops")!.done,
    ).toBe(false);
    const all = buildChecklist({
      members_active: 4,
      members_by_role: { accountant: 1, warehouse: 1, cashier: 1, foreman: 1, project_manager: 1 },
      materials: 1,
      suppliers: 1,
      projects: 1,
      projects_structured: 1,
      opening_stock: 1,
      opening_cash: 1,
      opening_payables: 1,
      receipts_posted: 1,
      issues_posted: 1,
    });
    expect(checklistProgress(all)).toEqual({ done: 5, total: 5 });
  });
});
