"use client";

import { useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

import { previewOpeningImport } from "../actions";
import { OPENING_IMPORT_COLUMNS, type OpeningImportResult, type OpeningLine } from "../import";
import type { OpeningKind } from "../schemas";

/**
 * Загрузка строк «Ввода остатков» из Excel (FR-OPN-02): шаблон → файл → предпросмотр с ошибками по
 * строкам → «Добавить в документ». Ничего не записывается до «Сохранить черновик» и проведения.
 */
export function OpeningImport({
  kind,
  onApply,
}: {
  kind: OpeningKind;
  onApply: (lines: OpeningLine[]) => void;
}) {
  const columns = OPENING_IMPORT_COLUMNS[kind];
  const [result, setResult] = useState<OpeningImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const bad = result?.rows.filter((r) => r.messages.length > 0).length ?? 0;
  const canApply = result !== null && result.lines.length > 0 && bad === 0;

  function upload(file: File) {
    const data = new FormData();
    data.set("kind", kind);
    data.set("file", file);
    setError(null);
    startTransition(async () => {
      const r = await previewOpeningImport(data);
      if (!r.ok) {
        setError(r.error);
        setResult(null);
        return;
      }
      setResult(r.data);
    });
  }

  return (
    <details className="rounded-lg border p-3" data-testid="opening-import">
      <summary className="cursor-pointer text-sm font-medium">Загрузить из Excel</summary>
      <div className="mt-3 flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          <a
            className="underline underline-offset-4"
            href={`/opening/template?kind=${kind}`}
            download
          >
            Скачайте шаблон
          </a>{" "}
          (колонки: {columns.map((c) => c.header + (c.required ? "*" : "")).join(", ")}), заполните
          и загрузите. Строки появятся в документе после проверки; пока в файле есть ошибки, ничего
          не добавляется.
        </p>
        <div className="flex flex-col gap-1">
          <Label htmlFor="opening-file">Файл Excel (.xlsx, до 2 МБ)</Label>
          <input
            id="opening-file"
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="text-sm"
            disabled={isPending}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) upload(f);
              e.target.value = "";
            }}
          />
        </div>
        {error ? (
          <p role="alert" className="text-sm font-medium text-destructive">
            {error}
          </p>
        ) : null}
        {result ? (
          <div className="flex flex-col gap-3">
            {result.fileErrors.map((e) => (
              <p key={`${e.row}-${e.message}`} role="alert" className="text-sm text-destructive">
                Строка {e.row}: {e.message}
              </p>
            ))}
            {result.rows.length > 0 ? (
              <>
                <p className="text-sm" data-testid="opening-import-summary">
                  Строк: {result.rows.length}, с ошибками {bad}.
                </p>
                <div className="max-h-80 overflow-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-muted">
                      <tr>
                        <th className="p-2 text-left">Строка</th>
                        {columns.map((c) => (
                          <th key={c.key} className="p-2 text-left">
                            {c.header}
                          </th>
                        ))}
                        <th className="p-2 text-left">Статус</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((r) => (
                        <tr key={r.row} className="border-t align-top">
                          <td className="p-2 tabular-nums">{r.row}</td>
                          {columns.map((c) => (
                            <td key={c.key} className="p-2">
                              {r.values[c.key]}
                            </td>
                          ))}
                          <td className="p-2">
                            {r.messages.length === 0 ? (
                              <Badge>Верно</Badge>
                            ) : (
                              <Badge variant="destructive">Ошибка</Badge>
                            )}
                            {r.messages.map((m) => (
                              <span key={m} className="block text-xs text-destructive">
                                {m}
                              </span>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                disabled={!canApply}
                onClick={() => {
                  onApply(result.lines);
                  setResult(null);
                }}
              >
                Добавить в документ ({result.lines.length})
              </Button>
              {!canApply && result.rows.length > 0 ? (
                <span className="text-sm text-muted-foreground">
                  Исправьте ошибки в файле и загрузите его снова.
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </details>
  );
}
