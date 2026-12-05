/**
 * Чек-лист запуска (FR-ONB-01): состояние пунктов считается по данным организации, не по ручной
 * отметке. Чистая функция — покрыта Vitest; счётчики приходят из onboarding_status (БД).
 */
export type OnboardingCounts = {
  members_active: number;
  members_by_role: Record<string, number>;
  materials: number;
  suppliers: number;
  projects: number;
  projects_structured: number;
  opening_stock: number;
  opening_cash: number;
  opening_payables: number;
  receipts_posted: number;
  issues_posted: number;
};

export type ChecklistItem = {
  id: "members" | "catalog" | "project" | "opening" | "first_ops";
  title: string;
  done: boolean;
  /** Что уже есть и чего не хватает — одной строкой под заголовком. */
  detail: string;
  /** Подпункты со своим состоянием (остатки: склад, кассы, долги). */
  parts?: { label: string; done: boolean }[];
  /** Экран, где пункт выполняется (FR-ONB-02). */
  href: string;
  action: string;
};

/** Рабочие роли, которых ждёт пилот: подсказка, если для роли ещё нет сотрудника. */
const WORK_ROLES: [string, string][] = [
  ["accountant", "бухгалтер"],
  ["warehouse", "заведующий складом"],
  ["cashier", "кассир"],
  ["foreman", "прораб"],
  ["project_manager", "управляющий"],
];

export function buildChecklist(c: OnboardingCounts): ChecklistItem[] {
  const missingRoles = WORK_ROLES.filter(([code]) => !(c.members_by_role[code] ?? 0)).map(
    ([, name]) => name,
  );
  // Администратор есть всегда: «заведены» — когда есть кто-то ещё.
  const members = c.members_active > 1;
  const catalog = c.materials > 0 && c.suppliers > 0;
  const project = c.projects_structured > 0;
  const opening = c.opening_stock > 0 && c.opening_cash > 0 && c.opening_payables > 0;
  const firstOps = c.receipts_posted > 0 && c.issues_posted > 0;

  return [
    {
      id: "members",
      title: "Сотрудники заведены",
      done: members,
      detail: members
        ? missingRoles.length > 0
          ? `Сотрудников: ${c.members_active}. Пока нет: ${missingRoles.join(", ")}.`
          : `Сотрудников: ${c.members_active}, все рабочие роли заняты.`
        : "Кроме администратора, пока никого. Добавьте сотрудников и назначьте роли.",
      href: "/admin/members",
      action: "Участники",
    },
    {
      id: "catalog",
      title: "Справочники загружены",
      done: catalog,
      detail: `Материалов: ${c.materials}, поставщиков: ${c.suppliers}. Нужен хотя бы один материал и один поставщик; остальное — единицы, категории, этапы, услуги, тарифы — тоже импортируется.`,
      href: "/catalog/import",
      action: "Импорт из Excel",
    },
    {
      id: "project",
      title: "Объект с блоками и этажами создан",
      done: project,
      detail:
        c.projects === 0
          ? "Объектов пока нет."
          : `Объектов: ${c.projects}, с блоками и этажами: ${c.projects_structured}.`,
      href: c.projects === 0 ? "/projects/new" : "/projects",
      action: c.projects === 0 ? "Создать объект" : "Объекты",
    },
    {
      id: "opening",
      title: "Остатки склада, касс и долгов проведены",
      done: opening,
      detail: "Начальные остатки на дату старта вводятся документами «Ввод остатков» и проводятся.",
      parts: [
        { label: "Склад", done: c.opening_stock > 0 },
        { label: "Кассы и счета", done: c.opening_cash > 0 },
        { label: "Долги поставщикам", done: c.opening_payables > 0 },
      ],
      href: "/opening",
      action: "Ввод остатков",
    },
    {
      id: "first_ops",
      title: "Первая приёмка и первая выдача проведены",
      done: firstOps,
      detail: "Проверьте процесс на живых данных: склад принимает материал и выдаёт его бригаде.",
      parts: [
        { label: "Приёмка", done: c.receipts_posted > 0 },
        { label: "Выдача", done: c.issues_posted > 0 },
      ],
      href: "/",
      action: "Выбрать объект",
    },
  ];
}

export function checklistProgress(items: ChecklistItem[]): { done: number; total: number } {
  return { done: items.filter((i) => i.done).length, total: items.length };
}
