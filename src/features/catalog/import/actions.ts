"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { dbErrorMessage, fail, ok, type ActionResult } from "@/lib/actions/result";
import { getCurrentOrg } from "@/lib/auth/access";
import { hasPermission, type OrgAccess } from "@/lib/auth/access-model";
import { getCurrentUser } from "@/lib/auth/session";
import { rateLimit, tooManyMessage } from "@/lib/security/rate-limit";
import { createClient } from "@/lib/supabase/server";
import { selectAll } from "@/lib/supabase/select-all";

import {
  IMPORT_KINDS,
  IMPORT_PERMISSION,
  isImportKind,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  type ImportKind,
} from "./columns";
import { field, parseSheet, type RowError } from "./parse";
import { readFirstSheet } from "./read-xlsx";
import { importKey, norm, validateRow, type ImportLookups } from "./validate";

export type PreviewRow = {
  row: number;
  values: Record<string, string>;
  status: "new" | "exists" | "error";
  messages: string[];
};
export type Preview = { kind: ImportKind; rows: PreviewRow[]; fileErrors: RowError[] };

function canImport(org: OrgAccess, kind: ImportKind): boolean {
  return hasPermission(org, IMPORT_PERMISSION[kind]);
}

async function guard(
  kind: ImportKind,
): Promise<{ ok: true; org: OrgAccess } | { ok: false; error: string }> {
  const org = await getCurrentOrg();
  if (!org || !canImport(org, kind))
    return { ok: false, error: "Недостаточно прав для этого действия" };
  const user = await getCurrentUser();
  const limit = await rateLimit([{ name: "import_user", value: user?.id ?? "anonymous" }]);
  if (!limit.ok) return { ok: false, error: tooManyMessage(limit.retryAfterSec) };
  return { ok: true, org };
}

type Db = Awaited<ReturnType<typeof createClient>>;
type Table =
  | "materials"
  | "suppliers"
  | "crews"
  | "units_of_measure"
  | "expense_categories"
  | "work_stages"
  | "services"
  | "work_rates"
  | "projects";
type Rec = Record<string, string | null>;

/** Все строки таблицы организации (полная загрузка, BR-33): `columns` — через запятую. */
async function fetchAll(db: Db, table: Table, columns: string, orgId: string): Promise<Rec[]> {
  const res = await selectAll<Rec>(
    (from, to) =>
      db
        .from(table)
        .select(columns, { count: "exact" })
        .eq("organization_id", orgId)
        .order("id")
        .range(from, to) as unknown as PromiseLike<{
        data: Rec[] | null;
        error: { message: string } | null;
        count: number | null;
      }>,
  );
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

/** Справочники, на которые ссылаются строки импорта (единицы, бригады, объекты, прорабы). */
async function loadLookups(db: Db, orgId: string, kind: ImportKind): Promise<ImportLookups> {
  const lookups: ImportLookups = {
    unitCodes: new Set(),
    crewNames: new Set(),
    projectCodes: new Set(),
    foremanEmails: new Set(),
  };
  const tasks: Promise<void>[] = [];
  if (kind === "materials" || kind === "services" || kind === "rates")
    tasks.push(
      fetchAll(db, "units_of_measure", "id, code", orgId).then((rows) =>
        rows.forEach((u) => lookups.unitCodes.add(norm(u.code))),
      ),
    );
  if (kind === "rates")
    tasks.push(
      fetchAll(db, "crews", "id, name", orgId).then((rows) =>
        rows.forEach((c) => lookups.crewNames.add(norm(c.name))),
      ),
      fetchAll(db, "projects", "id, code", orgId).then((rows) =>
        rows.forEach((p) => lookups.projectCodes.add(norm(p.code))),
      ),
    );
  if (kind === "crews")
    tasks.push(
      (async () => {
        const res = await selectAll((from, to) =>
          db
            .from("organization_members")
            .select("id, email, is_active, member_roles(roles(code))", { count: "exact" })
            .eq("organization_id", orgId)
            .order("id")
            .range(from, to),
        );
        if (res.error) throw new Error(res.error.message);
        for (const m of res.data)
          if (m.is_active && m.member_roles.some((mr) => mr.roles?.code === "foreman"))
            lookups.foremanEmails.add(norm(m.email));
      })(),
    );
  await Promise.all(tasks);
  return lookups;
}

/** Ключи уже существующих строк (в формате importKey) — чтобы пометить «Уже есть». */
async function loadExistingKeys(db: Db, orgId: string, kind: ImportKind): Promise<Set<string>> {
  const keys = new Set<string>();
  switch (kind) {
    case "materials":
      for (const m of await fetchAll(db, "materials", "id, name, code", orgId)) {
        keys.add(`n:${norm(m.name)}`);
        if (m.code) keys.add(`c:${norm(m.code)}`);
      }
      break;
    case "suppliers":
      for (const s of await fetchAll(db, "suppliers", "id, name, tax_id", orgId)) {
        keys.add(`n:${norm(s.name)}`);
        if (s.tax_id) keys.add(`t:${norm(s.tax_id)}`);
      }
      break;
    case "units":
      for (const u of await fetchAll(db, "units_of_measure", "id, code", orgId))
        keys.add(`c:${norm(u.code)}`);
      break;
    case "rates": {
      const [rates, crews, projects] = await Promise.all([
        fetchAll(db, "work_rates", "id, crew_id, project_id, work_type, valid_from", orgId),
        fetchAll(db, "crews", "id, name", orgId),
        fetchAll(db, "projects", "id, code", orgId),
      ]);
      const crewName = new Map(crews.map((c) => [c.id, norm(c.name)]));
      const projectCode = new Map(projects.map((p) => [p.id, norm(p.code)]));
      for (const w of rates)
        keys.add(
          `r:${crewName.get(w.crew_id) ?? ""}|${w.project_id ? (projectCode.get(w.project_id) ?? "") : ""}|${norm(w.work_type)}|${w.valid_from}`,
        );
      break;
    }
    default: {
      const table = (
        {
          crews: "crews",
          expense_categories: "expense_categories",
          stages: "work_stages",
          services: "services",
        } as const
      )[kind];
      for (const r of await fetchAll(db, table, "id, name", orgId)) keys.add(`n:${norm(r.name)}`);
    }
  }
  return keys;
}

/**
 * Шаг 1: файл → строки с проверкой. Окончательная проверка — в БД при импорте (import_catalog);
 * здесь — чтобы показать ошибки по строкам до записи.
 */
export async function previewImport(formData: FormData): Promise<ActionResult<Preview>> {
  const kind = formData.get("kind");
  const file = formData.get("file");
  if (!isImportKind(kind)) return fail("Неизвестный справочник");
  const g = await guard(kind);
  if (!g.ok) return fail(g.error);
  if (!(file instanceof File) || file.size === 0) return fail("Выберите файл");
  if (file.size > MAX_IMPORT_BYTES) return fail("Файл больше 2 МБ — разбейте на части");
  if (!file.name.toLowerCase().endsWith(".xlsx"))
    return fail("Нужен файл Excel .xlsx (шаблон можно скачать выше)");

  let matrix;
  try {
    matrix = await readFirstSheet(await file.arrayBuffer());
  } catch {
    return fail("Не удалось прочитать файл — сохраните его в Excel как .xlsx");
  }
  const { rows, errors } = parseSheet(kind, matrix);
  if (rows.length === 0) return ok({ kind, rows: [], fileErrors: errors });

  const supabase = await createClient();
  const orgId = g.org.id;
  const rowErrors = new Map<number, string[]>();
  for (const e of errors) rowErrors.set(e.row, [...(rowErrors.get(e.row) ?? []), e.message]);
  const addError = (row: number, m: string) =>
    rowErrors.set(row, [...(rowErrors.get(row) ?? []), m]);

  // Повторы внутри файла — по ключу сравнения (тот же, что в БД).
  const seen = new Map<string, number>();
  for (const r of rows) {
    const k = importKey(kind, r);
    if (seen.has(k)) addError(r.row, `повтор строки ${seen.get(k)}`);
    else seen.set(k, r.row);
  }

  const lookups = await loadLookups(supabase, orgId, kind);
  const existing = await loadExistingKeys(supabase, orgId, kind);
  const exists = new Set<number>();
  for (const r of rows) {
    for (const m of validateRow(kind, r, lookups)) addError(r.row, m);
    if (existing.has(importKey(kind, r))) exists.add(r.row);
  }

  return ok({
    kind,
    fileErrors: errors.filter((e) => !rows.some((r) => r.row === e.row)),
    rows: rows.map((r): PreviewRow => {
      const messages = rowErrors.get(r.row) ?? [];
      return {
        row: r.row,
        values: Object.fromEntries(IMPORT_KINDS[kind].columns.map((c) => [c.key, field(r, c.key)])),
        messages,
        status: messages.length ? "error" : exists.has(r.row) ? "exists" : "new",
      };
    }),
  });
}

const runSchema = z.object({
  kind: z.enum(Object.keys(IMPORT_KINDS) as [ImportKind, ...ImportKind[]]),
  key: z.uuid(),
  mode: z.enum(["skip", "update"]),
  rows: z
    .array(z.record(z.string(), z.union([z.string().max(500), z.number()])))
    .min(1)
    .max(MAX_IMPORT_ROWS),
});

/** Шаг 2: импорт — всё или ничего, повтор с тем же ключом не создаёт дублей (import_catalog). */
export async function runImport(
  input: unknown,
): Promise<ActionResult<{ created: number; updated: number; skipped: number }>> {
  const parsed = runSchema.safeParse(input);
  if (!parsed.success) return fail("Некорректные данные импорта — загрузите файл заново");
  const { kind, key, mode, rows } = parsed.data;
  const g = await guard(kind);
  if (!g.ok) return fail(g.error);
  const allowed = new Set(["row", ...IMPORT_KINDS[kind].columns.map((c) => c.key)]);
  const clean = rows.map((r) =>
    Object.fromEntries(Object.entries(r).filter(([k]) => allowed.has(k))),
  );

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("import_catalog", {
    p_org: g.org.id,
    p_kind: kind,
    p_key: key,
    p_rows: clean,
    p_mode: mode,
  });
  if (error) {
    if (error.message === "BF_IMPORT_INVALID") {
      try {
        const details = JSON.parse(error.details ?? "[]") as RowError[];
        return fail(
          `Импорт отменён, ничего не записано. ${details.map((d) => `Строка ${d.row}: ${d.message}`).join("; ")}`,
        );
      } catch {
        return fail("Импорт отменён: в файле есть ошибки");
      }
    }
    if (error.message === "BF_IMPORT_SIZE")
      return fail(`Нужна хотя бы одна строка и не больше ${MAX_IMPORT_ROWS}`);
    return fail(dbErrorMessage(error));
  }
  revalidatePath("/catalog");
  revalidatePath("/crews", "layout");
  revalidatePath("/warehouse", "layout");
  return ok(data as { created: number; updated: number; skipped: number });
}
