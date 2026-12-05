import { describe, expect, it } from "vitest";

import { selectAll, selectAllIn } from "./select-all";

/** Имитация сервера данных: `total` строк, не больше `cap` за запрос, как `max_rows`. */
function server(total: number, cap = 1000) {
  const calls: [number, number][] = [];
  const build = async (from: number, to: number) => {
    calls.push([from, to]);
    const end = Math.min(to, from + cap - 1, total - 1);
    const data = from > end ? [] : Array.from({ length: end - from + 1 }, (_, i) => from + i);
    return { data, error: null, count: total };
  };
  return { build, calls };
}

describe("selectAll (BR-33)", () => {
  it("2500 строк при лимите сервера 1000 — все 2500, три запроса", async () => {
    const s = server(2500);
    const r = await selectAll(s.build);
    expect(r.error).toBeNull();
    expect(r.data).toHaveLength(2500);
    expect(r.data![0]).toBe(0);
    expect(r.data![2499]).toBe(2499);
    expect(s.calls).toHaveLength(3);
  });

  it("лимит сервера меньше порции (500 при порции 1000) — всё равно все строки, без дублей", async () => {
    const s = server(1800, 500);
    const r = await selectAll(s.build);
    expect(r.data).toHaveLength(1800);
    expect(new Set(r.data).size).toBe(1800);
  });

  it("ровно 1000 строк — один запрос, без лишнего", async () => {
    const s = server(1000);
    const r = await selectAll(s.build);
    expect(r.data).toHaveLength(1000);
    expect(s.calls).toHaveLength(1);
  });

  it("1001 строка — вторая порция добирает последнюю", async () => {
    const r = await selectAll(server(1001).build);
    expect(r.data).toHaveLength(1001);
  });

  it("пустой результат — пустой список без ошибки", async () => {
    const r = await selectAll(server(0).build);
    expect(r).toEqual({ data: [], error: null });
  });

  it("ошибка сервера возвращается, строки не отдаются", async () => {
    const r = await selectAll(async () => ({
      data: null,
      error: { message: "boom" },
      count: null,
    }));
    expect(r).toEqual({ data: null, error: { message: "boom" } });
  });

  it("без счёта — ошибка, а не тихая обрезка", async () => {
    const r = await selectAll(async () => ({ data: [1, 2], error: null, count: null }));
    expect(r.data).toBeNull();
    expect(r.error?.message).toContain("count");
  });

  it("строк больше потолка — ошибка с просьбой уточнить фильтр", async () => {
    const r = await selectAll(server(60_000).build, { maxRows: 50_000 });
    expect(r.data).toBeNull();
    expect(r.error?.message).toContain("уточните фильтр");
  });

  it("порция задаётся: 250 строк по 100 — три запроса", async () => {
    const s = server(250, 1000);
    const r = await selectAll(s.build, { pageSize: 100 });
    expect(r.data).toHaveLength(250);
    expect(s.calls).toEqual([
      [0, 99],
      [100, 199],
      [200, 299],
    ]);
  });
});

describe("selectAllIn (длинные списки идентификаторов)", () => {
  it("250 идентификаторов по 100 — три пачки, строки всех пачек", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => i);
    const sizes: number[] = [];
    const r = await selectAllIn(ids, async (chunk) => {
      sizes.push(chunk.length);
      return { data: chunk, error: null, count: chunk.length };
    });
    expect(sizes).toEqual([100, 100, 50]);
    expect(r.data).toHaveLength(250);
  });

  it("пустой список — пустой результат без запросов", async () => {
    let calls = 0;
    const r = await selectAllIn([], async () => {
      calls++;
      return { data: [], error: null, count: 0 };
    });
    expect(calls).toBe(0);
    expect(r).toEqual({ data: [], error: null });
  });

  it("ошибка в одной из пачек возвращается", async () => {
    const r = await selectAllIn([1, 2, 3], async () => ({
      data: null,
      error: { message: "boom" },
      count: null,
    }));
    expect(r.error?.message).toBe("boom");
  });
});
