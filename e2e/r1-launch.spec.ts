import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";
import ExcelJS from "exceljs";

import {
  ACCOUNTANT_STATE,
  ADMIN_STATE,
  LOCAL_FOREMAN,
  LOCAL_PM,
  LOCAL_PM2,
  login,
} from "./helpers/accounts";

// R1, пункты 1–2: права на объекты, деньги и бригады (D1, D4, В-2, В-3, В-15) и запуск пилота
// (FR-CAT-04, FR-OPN-02, FR-ONB). Сценарии идут по экранам так, как их проходит человек.

test.skip(({ isMobile }) => isMobile, "рабочие места администратора и бухгалтера — десктоп");

const run = Date.now().toString(36);

async function xlsx(name: string, sheet: string, rows: (string | number | null)[][]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  for (const r of rows) ws.addRow(r);
  const file = path.join(
    os.tmpdir(),
    `${name}-${run}-${Math.random().toString(36).slice(2, 6)}.xlsx`,
  );
  await writeFile(file, Buffer.from(await wb.xlsx.writeBuffer()));
  return file;
}

/** Новая сессия сотрудника без второго фактора (управляющий, прораб). */
async function sessionOf(
  browser: Browser,
  account: { email: string; password: string },
): Promise<Page> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, account.email, account.password);
  return page;
}

test.describe("пункт 1: права", () => {
  test("управляющий не создаёт объекты и правит только свой", async ({ browser }) => {
    const page = await sessionOf(browser, LOCAL_PM);
    await page.goto("/projects");
    await expect(page.getByRole("heading", { name: "Объекты" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Новый объект" })).toHaveCount(0);
    // Прямой адрес формы создания закрыт.
    await page.goto("/projects/new");
    await expect(page).toHaveURL(/no-access/);

    // Свой объект (DEMO): реквизиты редактируются, участники видны списком без назначения.
    await page.goto("/projects");
    await expect(page.getByRole("link", { name: /ЖК Демо/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /ЖК Запад/ })).toHaveCount(0);
    await page.getByRole("link", { name: /ЖК Демо/ }).click();
    await expect(page.getByRole("heading", { name: "Участники объекта" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Сохранить участников" })).toHaveCount(0);
    await expect(page.getByLabel("Название", { exact: true })).toBeEnabled();
    await page.context().close();
  });

  test("администратор создаёт объект и назначает людей, доступ меняется сразу", async ({
    browser,
  }) => {
    const admin = await browser.newContext({ storageState: ADMIN_STATE });
    const a = await admin.newPage();
    const code = `R${run}`.toUpperCase().slice(0, 12);
    const name = `Объект запуска ${run}`;

    await a.goto("/projects");
    await a.getByRole("link", { name: "Новый объект" }).click();
    await a.getByLabel("Код").fill(code);
    await a.getByLabel("Название").fill(name);
    await a.getByRole("button", { name: "Создать объект" }).click();
    await expect(a.getByRole("heading", { name: `${code} — ${name}` })).toBeVisible();

    const pm2 = await sessionOf(browser, LOCAL_PM2);
    await pm2.goto("/projects");
    await expect(pm2.getByRole("link", { name })).toHaveCount(0);

    // Назначаем управляющего Запад на новый объект.
    const box = a.getByRole("checkbox", { name: new RegExp(LOCAL_PM2.fullName) });
    await box.check();
    await a.getByRole("button", { name: "Сохранить участников" }).click();
    await expect(a.getByText("Участники объекта сохранены")).toBeVisible();
    await pm2.goto("/projects");
    await expect(pm2.getByRole("link", { name: new RegExp(name) })).toBeVisible();

    // Снимаем назначение — объект пропадает.
    await a.reload();
    await a.getByRole("checkbox", { name: new RegExp(LOCAL_PM2.fullName) }).uncheck();
    await a.getByRole("button", { name: "Сохранить участников" }).click();
    await expect(a.getByText("Участники объекта сохранены")).toBeVisible();
    await pm2.goto("/projects");
    await expect(pm2.getByRole("link", { name: new RegExp(name) })).toHaveCount(0);
    await admin.close();
    await pm2.context().close();
  });

  test("управляющий не видит деньги без объекта (В-2)", async ({ browser }) => {
    const page = await sessionOf(browser, LOCAL_PM);
    await page.goto("/");
    await expect(page.getByRole("link", { name: /Касса без объекта/ })).toHaveCount(0);
    await page.goto("/finance/cash");
    await expect(page).toHaveURL(/no-access/);
    await page.context().close();
  });

  test("бухгалтер видит кассы без объекта", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ACCOUNTANT_STATE });
    const page = await ctx.newPage();
    await page.goto("/finance/cash");
    await expect(page).not.toHaveURL(/no-access/);
    await expect(page.getByText(/Касса без объекта: общие кассы/)).toBeVisible();
    await ctx.close();
  });

  test("прораб ведёт только свои бригады (В-3)", async ({ browser }) => {
    const page = await sessionOf(browser, LOCAL_FOREMAN);
    await page.goto("/crews/teams");
    await expect(page.getByRole("heading", { name: "Бригады" })).toBeVisible();
    await expect(page.getByText("Бригада Демо").first()).toBeVisible();
    // Импорт бригад — массовая операция управляющего.
    await expect(page.getByRole("link", { name: "Импорт из Excel" })).toHaveCount(0);
    await page.goto("/catalog/import?kind=crews");
    await expect(page).toHaveURL(/no-access/);
    await page.context().close();
  });
});

test.describe("пункт 2: запуск пилота", () => {
  test("импорт единиц, категорий, этапов и услуг (бухгалтер)", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ACCOUNTANT_STATE });
    const page = await ctx.newPage();

    const cases = [
      {
        kind: "units",
        title: "Единицы измерения",
        header: ["Код", "Название", "Знаков после запятой"],
        bad: [`е${run}`, `Ед ${run}`, "9"],
        badMessage: "знаков после запятой — число от 0 до 4",
        good: [`е${run}`, `Ед ${run}`, "2"],
      },
      {
        kind: "expense_categories",
        title: "Категории затрат",
        header: ["Название", "Цвет", "Через склад", "Порядок"],
        bad: [`Кат ${run}`, "розовый", "да", "5"],
        badMessage: "неизвестный цвет «розовый»",
        good: [`Кат ${run}`, "Синий", "да", "5"],
      },
      {
        kind: "stages",
        title: "Этапы работ",
        header: ["Название", "Порядок"],
        bad: [`Этап ${run}`, "первый"],
        badMessage: "порядок — целое число",
        good: [`Этап ${run}`, "15"],
      },
      {
        kind: "services",
        title: "Услуги",
        header: ["Название", "Единица"],
        bad: [`Услуга ${run}`, "ящ"],
        badMessage: "неизвестная единица «ящ»",
        good: [`Услуга ${run}`, "м²"],
      },
    ] as const;

    for (const c of cases) {
      await page.goto(`/catalog/import?kind=${c.kind}`);
      await expect(page.getByRole("link", { name: c.title, exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );

      // Шаблон скачивается и содержит колонки справочника.
      const [template] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("link", { name: /Скачайте шаблон/ }).click(),
      ]);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(await template.path());
      expect(wb.worksheets[0]!.getRow(1).getCell(1).value).toBe(c.header[0]);

      // Файл с ошибкой: строка помечена, импорт закрыт.
      await page
        .getByLabel(/Файл Excel/)
        .setInputFiles(await xlsx("bad", c.title, [[...c.header], [...c.bad]]));
      await expect(page.getByText(c.badMessage)).toBeVisible();
      await expect(page.getByRole("button", { name: "Импортировать" })).toBeDisabled();

      // Исправленный файл → импорт → повтор показывает «уже есть».
      const good = await xlsx("good", c.title, [[...c.header], [...c.good]]);
      await page.getByLabel(/Файл Excel/).setInputFiles(good);
      await expect(page.getByTestId("import-summary")).toContainText("новых 1");
      await page.getByRole("button", { name: "Импортировать" }).click();
      await expect(page.getByRole("status")).toContainText("создано 1");
      await page.getByLabel(/Файл Excel/).setInputFiles(good);
      await expect(page.getByTestId("import-summary")).toContainText("уже есть 1");
    }

    // Услуга и этап видны в справочниках.
    await page.goto("/catalog?tab=services");
    await expect(page.getByText(`Услуга ${run}`)).toBeVisible();
    await ctx.close();
  });

  test("импорт договорных тарифов (управляющий)", async ({ browser }) => {
    const page = await sessionOf(browser, LOCAL_PM);
    await page.goto("/catalog/import?kind=rates");
    await expect(
      page.getByRole("link", { name: "Договорные тарифы", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    // Справочники каталога управляющему не открыты — только бригады и тарифы.
    await expect(page.getByRole("link", { name: "Материалы", exact: true })).toHaveCount(0);

    const header = ["Бригада", "Вид работ", "Единица", "Тариф", "Действует с"];
    await page
      .getByLabel(/Файл Excel/)
      .setInputFiles(
        await xlsx("rate-bad", "Тарифы", [
          header,
          ["Нет такой бригады", `Штукатурка ${run}`, "м²", "30", "01.12.2026"],
        ]),
      );
    await expect(page.getByText("бригада «Нет такой бригады» не найдена")).toBeVisible();
    await expect(page.getByRole("button", { name: "Импортировать" })).toBeDisabled();

    const good = await xlsx("rate-good", "Тарифы", [
      header,
      ["Бригада Демо", `Штукатурка ${run}`, "м²", "30,5", "01.12.2026"],
    ]);
    await page.getByLabel(/Файл Excel/).setInputFiles(good);
    await expect(page.getByTestId("import-summary")).toContainText("новых 1");
    await page.getByRole("button", { name: "Импортировать" }).click();
    await expect(page.getByRole("status")).toContainText("создано 1");

    // Тариф появился в карточке бригады.
    await page.goto("/crews/teams");
    await page
      .getByRole("link", { name: /Бригада Демо/ })
      .first()
      .click();
    await expect(page.getByText(`Штукатурка ${run}`)).toBeVisible();
    await page.context().close();
  });

  test("ввод остатков склада из Excel: ошибки до записи, затем черновик", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ACCOUNTANT_STATE });
    const page = await ctx.newPage();
    await page.goto("/opening/new?kind=STOCK");
    await page.getByText("Загрузить из Excel").click();

    const [template] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Скачайте шаблон" }).click(),
    ]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(await template.path());
    expect(wb.worksheets[0]!.getRow(1).getCell(1).value).toBe("Материал");
    expect(wb.worksheets[0]!.getRow(1).getCell(2).value).toBe("Количество");

    const header = ["Материал", "Количество"];
    await page
      .getByLabel(/Файл Excel/)
      .setInputFiles(
        await xlsx("open-bad", "Остатки", [
          header,
          ["Цемент М400", "100"],
          ["Несуществующий", "5"],
          ["Песок речной", "0"],
        ]),
      );
    await expect(page.getByTestId("opening-import-summary")).toContainText("с ошибками 2");
    await expect(page.getByText("материал «Несуществующий» не найден в справочнике")).toBeVisible();
    await expect(page.getByRole("button", { name: /Добавить в документ/ })).toBeDisabled();

    await page
      .getByLabel(/Файл Excel/)
      .setInputFiles(
        await xlsx("open-good", "Остатки", [
          header,
          ["цемент  м400", "100,5"],
          ["Песок речной", "7"],
        ]),
      );
    await expect(page.getByTestId("opening-import-summary")).toContainText("с ошибками 0");
    await page.getByRole("button", { name: /Добавить в документ \(2\)/ }).click();

    // Строки попали в форму: материалы выбраны, количества без цен.
    await expect(page.getByLabel("Количество 1")).toHaveValue("100.5");
    await expect(page.getByLabel("Количество 2")).toHaveValue("7");
    await expect(page.getByLabel("Материал 1")).toContainText("Цемент М400");

    await page.getByLabel("Объект (склад)").selectOption({ label: "DEMO — ЖК Демо" });
    await page.getByRole("button", { name: "Сохранить черновик" }).click();
    await expect(page).toHaveURL(/\/opening\/[0-9a-f-]{36}$/);
    // Черновик открылся в форме: строки на месте.
    await expect(page.getByLabel("Количество 1")).toHaveValue(/^100[.,]5$/);
    await expect(page.getByLabel("Материал 1").locator("option:checked")).toHaveText(/Цемент М400/);
    await ctx.close();
  });

  test("чек-лист запуска: пункты по данным и переходы на экраны", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE });
    const page = await ctx.newPage();
    await page.goto("/");
    await page
      .getByRole("link", { name: /Запуск пилота/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.getByRole("heading", { name: "Запуск пилота", level: 1 })).toBeVisible();

    // В локальной организации есть сотрудники, справочники и объект с блоком и этажом.
    for (const id of ["members", "catalog", "project"]) {
      await expect(page.getByTestId(`onboarding-${id}`)).toHaveAttribute("data-done", "true");
    }
    await expect(page.getByTestId("onboarding-opening")).toBeVisible();
    await expect(page.getByTestId("onboarding-first_ops")).toBeVisible();

    // Из пункта — на экран, где он выполняется.
    await page
      .getByTestId("onboarding-catalog")
      .getByRole("link", { name: "Импорт из Excel" })
      .click();
    await expect(page).toHaveURL(/\/catalog\/import/);
    await page.goto("/onboarding");
    await page
      .getByTestId("onboarding-opening")
      .getByRole("link", { name: "Ввод остатков" })
      .click();
    await expect(page).toHaveURL(/\/opening$/);

    // Чек-лист — только администратору.
    const acc = await browser.newContext({ storageState: ACCOUNTANT_STATE });
    const ap = await acc.newPage();
    await ap.goto("/onboarding");
    await expect(ap).toHaveURL(/no-access/);
    await acc.close();
    await ctx.close();
  });
});
