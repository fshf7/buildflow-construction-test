import ExcelJS from "exceljs";

import { OPENING_IMPORT_COLUMNS } from "@/features/opening/import";
import { OPENING_KIND_LABELS } from "@/features/opening/schemas";
import { getCurrentOrg } from "@/lib/auth/access";
import { hasPermission } from "@/lib/auth/access-model";

// Шаблон загрузки «Ввода остатков» (FR-OPN-02): лист с колонками и примером + лист «Инструкция».
export async function GET(request: Request) {
  const kind = new URL(request.url).searchParams.get("kind");
  if (kind !== "STOCK" && kind !== "CASH" && kind !== "PAYABLES")
    return new Response("Неизвестный вид остатков", { status: 404 });
  const org = await getCurrentOrg();
  if (!org || !hasPermission(org, "opening_balances.manage"))
    return new Response("Недостаточно прав", { status: 403 });

  const columns = OPENING_IMPORT_COLUMNS[kind];
  const title = OPENING_KIND_LABELS[kind];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(title.slice(0, 31));
  ws.columns = columns.map((c) => ({ header: c.header, key: c.key, width: 30 }));
  ws.getRow(1).font = { bold: true };
  ws.addRow(Object.fromEntries(columns.map((c) => [c.key, c.example])));
  ws.views = [{ state: "frozen", ySplit: 1 }];
  const help = wb.addWorksheet("Инструкция");
  help.columns = [{ width: 24 }, { width: 14 }, { width: 70 }];
  help.addRow(["Колонка", "Обязательна", "Пояснение"]).font = { bold: true };
  for (const c of columns) help.addRow([c.header, c.required ? "да" : "нет", c.hint ?? ""]);
  help.addRow([]);
  help.addRow([
    "Строку-пример замените своими данными. Загрузка всё или ничего: пока в файле есть ошибки, строки в документ не добавляются. Документ проводится отдельно — после проверки.",
  ]);
  const buf = await wb.xlsx.writeBuffer();
  return new Response(new Uint8Array(buf as ArrayBuffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="buildflow-opening-${kind.toLowerCase()}-template.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
