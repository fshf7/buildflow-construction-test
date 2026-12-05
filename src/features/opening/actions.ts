"use server";

import { dbErrorMessage, fail, ok, type ActionResult } from "@/lib/actions/result";
import { authorize } from "@/lib/auth/guard";
import { toNumber } from "@/lib/decimal";
import { revalidateApp } from "@/lib/revalidate";
import { createClient } from "@/lib/supabase/server";

import { readFirstSheet } from "@/features/catalog/import/read-xlsx";
import { listAccounts } from "@/features/finance/queries";
import { listProjectOptions } from "@/features/shared/lookups";
import { getCurrentUser } from "@/lib/auth/session";
import { rateLimit, tooManyMessage } from "@/lib/security/rate-limit";
import { selectAll } from "@/lib/supabase/select-all";

import { resolveOpeningSheet, type OpeningImportResult } from "./import";
import { openingSchema } from "./schemas";

type Posted = { id: string; number: string | null; status: string };

/** Черновик «Ввода остатков» (Д-61): строки по виду; цены у складских строк отсутствуют. */
export async function saveOpening(input: unknown): Promise<ActionResult<{ id: string }>> {
  const auth = await authorize("opening_balances.manage");
  if (!auth.ok) return fail(auth.error);
  const parsed = openingSchema.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Проверьте строки");
  const v = parsed.data;
  const lines =
    v.kind === "STOCK"
      ? v.lines.map((l) => ({ material_id: l.materialId, quantity: toNumber(l.quantity) }))
      : v.kind === "CASH"
        ? v.lines.map((l) => ({ cash_account_id: l.accountId, amount: toNumber(l.amount) }))
        : v.lines.map((l) => ({
            supplier_id: l.supplierId,
            project_id: l.projectId || null,
            amount: toNumber(l.amount),
            currency: l.currency,
            basis: l.basis,
            due_date: l.dueDate || null,
          }));

  const supabase = await createClient();
  const { error } = await supabase.rpc("save_opening_balance_draft", {
    p_id: v.id,
    p_org: auth.org.id,
    p_kind: v.kind,
    p_project_id: (v.projectId || null) as string,
    p_doc_date: v.docDate,
    p_note: v.note,
    p_lines: lines,
  });
  if (error) return fail(dbErrorMessage(error));
  revalidateApp();
  return ok({ id: v.id });
}

export async function postOpening(input: {
  id: string;
  key: string;
}): Promise<ActionResult<Posted>> {
  const auth = await authorize("opening_balances.manage");
  if (!auth.ok) return fail(auth.error);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("post_opening_balance", {
    p_id: input.id,
    p_key: input.key,
  });
  if (error) return fail(dbErrorMessage(error));
  revalidateApp();
  return ok(data as Posted);
}

export async function reverseOpening(input: {
  id: string;
  key: string;
  comment: string;
}): Promise<ActionResult<Posted>> {
  const auth = await authorize("opening_balances.manage");
  if (!auth.ok) return fail(auth.error);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("reverse_opening_balance", {
    p_id: input.id,
    p_key: input.key,
    p_reason: input.comment,
  });
  if (error) return fail(dbErrorMessage(error));
  revalidateApp();
  return ok(data as Posted);
}

export async function deleteOpening(id: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_opening_balance_draft", { p_id: id });
  if (error) return fail(dbErrorMessage(error));
  revalidateApp();
  return ok();
}

const MAX_OPENING_BYTES = 2 * 1024 * 1024;

/**
 * Загрузка строк «Ввода остатков» из Excel (FR-OPN-02), шаг «проверка»: файл → строки с ошибками по
 * номерам строк. Ничего не пишет: проверенные строки форма кладёт в черновик, дальше — обычные
 * «Сохранить черновик» и «Провести».
 */
export async function previewOpeningImport(
  formData: FormData,
): Promise<ActionResult<OpeningImportResult>> {
  const auth = await authorize("opening_balances.manage");
  if (!auth.ok) return fail(auth.error);
  // Разбор файла — тяжёлая операция: тот же лимит, что у импорта справочников.
  const user = await getCurrentUser();
  const limit = await rateLimit([{ name: "import_user", value: user?.id ?? "anonymous" }]);
  if (!limit.ok) return fail(tooManyMessage(limit.retryAfterSec));
  const kind = formData.get("kind");
  const file = formData.get("file");
  if (kind !== "STOCK" && kind !== "CASH" && kind !== "PAYABLES")
    return fail("Неизвестный вид остатков");
  if (!(file instanceof File) || file.size === 0) return fail("Выберите файл");
  if (file.size > MAX_OPENING_BYTES) return fail("Файл больше 2 МБ — разбейте на части");
  if (!file.name.toLowerCase().endsWith(".xlsx"))
    return fail("Нужен файл Excel .xlsx (шаблон можно скачать выше)");

  let matrix;
  try {
    matrix = await readFirstSheet(await file.arrayBuffer());
  } catch {
    return fail("Не удалось прочитать файл — сохраните его в Excel как .xlsx");
  }

  const supabase = await createClient();
  const orgId = auth.org.id;
  const [materials, suppliers, accounts, projects] = await Promise.all([
    selectAll((from, to) =>
      supabase
        .from("materials")
        .select("id, name, code", { count: "exact" })
        .eq("organization_id", orgId)
        .eq("is_active", true)
        .order("id")
        .range(from, to),
    ),
    selectAll((from, to) =>
      supabase
        .from("suppliers")
        .select("id, name, tax_id", { count: "exact" })
        .eq("organization_id", orgId)
        .eq("is_active", true)
        .order("id")
        .range(from, to),
    ),
    listAccounts(orgId, true),
    listProjectOptions(orgId),
  ]);
  if (materials.error) return fail(dbErrorMessage(materials.error));
  if (suppliers.error) return fail(dbErrorMessage(suppliers.error));

  return ok(
    resolveOpeningSheet(kind, matrix, {
      materials: materials.data.map((m) => ({ id: m.id, name: m.name, code: m.code })),
      suppliers: suppliers.data.map((s) => ({ id: s.id, name: s.name, taxId: s.tax_id })),
      accounts: accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency })),
      // Подпись объекта — «код — название»; код нужен отдельно.
      projects: projects.map((p) => ({ id: p.id, code: p.label.split(" — ")[0] ?? "" })),
    }),
  );
}
