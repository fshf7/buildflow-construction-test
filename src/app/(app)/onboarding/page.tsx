import { Check, Circle } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { buildChecklist, checklistProgress } from "@/features/onboarding/checklist";
import { getOnboardingCounts } from "@/features/onboarding/queries";
import { requirePermission } from "@/lib/auth/access";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Запуск" };

/** Чек-лист запуска (FR-ONB-01…02): состояние пунктов — по данным, из каждого пункта — на нужный экран. */
export default async function OnboardingPage() {
  const org = await requirePermission("members.manage");
  const items = buildChecklist(await getOnboardingCounts(org.id));
  const { done, total } = checklistProgress(items);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <PageHeader
        title="Запуск пилота"
        description={
          done === total
            ? "Всё готово: организация запущена."
            : `Выполнено ${done} из ${total}. Пункты отмечаются сами, когда в системе появляются данные.`
        }
      />
      <ol className="flex flex-col gap-3" data-testid="onboarding-list">
        {items.map((item, i) => (
          <li
            key={item.id}
            data-testid={`onboarding-${item.id}`}
            data-done={item.done}
            className={cn(
              "flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-start sm:justify-between",
              item.done && "bg-muted/40",
            )}
          >
            <div className="flex gap-3">
              <span
                className={cn(
                  "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border",
                  item.done
                    ? "border-primary bg-primary text-primary-foreground"
                    : "text-muted-foreground",
                )}
                aria-hidden
              >
                {item.done ? <Check className="size-4" /> : <Circle className="size-3" />}
              </span>
              <div className="flex flex-col gap-1">
                <h2 className="font-medium">
                  {i + 1}. {item.title}
                  <span className="sr-only">{item.done ? " — выполнено" : " — не выполнено"}</span>
                </h2>
                <p className="text-sm text-muted-foreground">{item.detail}</p>
                {item.parts ? (
                  <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    {item.parts.map((p) => (
                      <li key={p.label} className="flex items-center gap-1">
                        {p.done ? (
                          <Check className="size-3.5 text-primary" aria-hidden />
                        ) : (
                          <Circle className="size-3 text-muted-foreground" aria-hidden />
                        )}
                        {p.label}
                        <span className="sr-only">{p.done ? " — есть" : " — нет"}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </div>
            <Link
              href={item.href}
              className={buttonVariants({ variant: item.done ? "outline" : "default" })}
            >
              {item.action}
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}
