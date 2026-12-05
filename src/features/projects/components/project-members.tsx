"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ROLE_LABELS } from "@/lib/auth/permissions";

import { setProjectMembers } from "../actions";
import type { ProjectParticipant } from "../queries";

/**
 * Участники объекта. Назначают администратор и владелец (право projects.assign) — у остальных
 * список только для чтения. Участники с доступом «ко всем объектам» видят объект и так.
 */
export function ProjectMembers({
  projectId,
  participants,
  canAssign,
}: {
  projectId: string;
  participants: ProjectParticipant[];
  canAssign: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [selected, setSelected] = useState(
    () => new Set(participants.filter((p) => p.assigned).map((p) => p.id)),
  );
  const [error, setError] = useState<string | null>(null);

  const label = (p: ProjectParticipant) =>
    p.roles.length > 0 ? p.roles.map((r) => ROLE_LABELS[r]).join(", ") : "без роли";
  const assignable = participants.filter((p) => !p.allProjects);
  const everywhere = participants.filter((p) => p.allProjects);
  const readOnlyList = assignable.filter((p) => p.assigned);

  const save = () => {
    setError(null);
    startTransition(async () => {
      const result = await setProjectMembers({ projectId, memberIds: [...selected] });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success("Участники объекта сохранены");
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-4">
      {canAssign ? (
        <>
          <p className="text-sm text-muted-foreground">
            Отметьте, кто работает на этом объекте. Снятая отметка закрывает человеку доступ к
            объекту.
          </p>
          {assignable.length === 0 ? (
            <p className="text-sm text-muted-foreground">Других участников организации нет.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {assignable.map((p) => (
                <li key={p.id} className="flex items-start gap-2">
                  <Checkbox
                    id={`pm-${p.id}`}
                    checked={selected.has(p.id)}
                    disabled={isPending}
                    onCheckedChange={(on) =>
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (on === true) next.add(p.id);
                        else next.delete(p.id);
                        return next;
                      })
                    }
                  />
                  <label htmlFor={`pm-${p.id}`} className="text-sm leading-tight">
                    {p.fullName}
                    <span className="block text-xs text-muted-foreground">{label(p)}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <div>
            <Button type="button" onClick={save} disabled={isPending}>
              {isPending ? "Сохранение…" : "Сохранить участников"}
            </Button>
          </div>
        </>
      ) : readOnlyList.length === 0 ? (
        <p className="text-sm text-muted-foreground">На объект пока никто не назначен.</p>
      ) : (
        <ul className="flex flex-col gap-1 text-sm">
          {readOnlyList.map((p) => (
            <li key={p.id}>
              {p.fullName} <span className="text-xs text-muted-foreground">· {label(p)}</span>
            </li>
          ))}
        </ul>
      )}
      {everywhere.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Видят все объекты организации (назначать не нужно):{" "}
          {everywhere.map((p) => p.fullName).join(", ")}.
        </p>
      ) : null}
    </div>
  );
}
