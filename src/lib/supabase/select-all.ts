/**
 * Полная выборка строк (BR-33, дефект D3). Сервер данных отдаёт не больше `max_rows` строк на запрос
 * (1000 по умолчанию), а `.limit(N)` в коде тоже режет результат — молча. Здесь строки читаются
 * порциями, пока не будут получены все; если лимит сервера меньше порции, берётся столько, сколько
 * отдали, и чтение продолжается. Если строк больше разумного потолка — возвращается ошибка, а не
 * тихо обрезанный список.
 *
 * Правила для вызывающего: в `.select(..., { count: "exact" })` подсчёт обязателен (без него — ошибка), а порядок
 * однозначный (последним — `.order("id")`), иначе строки на границе порций могут повториться или
 * пропасть. Чистая логика — покрыта Vitest.
 */
export const SELECT_PAGE_SIZE = 1000;
/** Потолок строк в одном списке: выше — ошибка с просьбой уточнить фильтр. */
export const SELECT_MAX_ROWS = 50_000;

type Page<T> = {
  data: T[] | null;
  error: { message: string } | null;
  count: number | null;
};

export type SelectAllResult<T> =
  { data: T[]; error: null } | { data: null; error: { message: string } };

export async function selectAll<T>(
  build: (from: number, to: number) => PromiseLike<Page<T>>,
  { pageSize = SELECT_PAGE_SIZE, maxRows = SELECT_MAX_ROWS } = {},
): Promise<SelectAllResult<T>> {
  const rows: T[] = [];
  let total: number | null = null;
  for (;;) {
    const from = rows.length;
    const res = await build(from, from + pageSize - 1);
    if (res.error) return { data: null, error: res.error };
    if (res.count === null) {
      // Без счёта нельзя отличить конец данных от лимита сервера — тихая обрезка вернётся.
      return {
        data: null,
        error: { message: 'selectAll: в запросе нужен .select(..., { count: "exact" })' },
      };
    }
    total = res.count;
    if (total > maxRows) {
      return {
        data: null,
        error: {
          message: `Слишком много строк (${total}): уточните фильтр или период — больше ${maxRows} строк за раз показать нельзя`,
        },
      };
    }
    const chunk = res.data ?? [];
    rows.push(...chunk);
    // Конец: получено всё по счёту или сервер ничего не отдал (строки удалили между запросами).
    if (chunk.length === 0 || rows.length >= total) break;
  }
  return { data: rows, error: null };
}

/** Размер пачки идентификаторов в `.in(...)`: длинный список не помещается в адрес запроса. */
export const IN_CHUNK_SIZE = 100;

/**
 * То же для запросов вида `.in("id", ids)`: идентификаторы режутся на пачки, каждая пачка читается
 * полностью (`selectAll`), результаты склеиваются в порядке пачек. Порядок внутри пачки задаёт
 * вызывающий; общий порядок по всем пачкам нужно при необходимости восстановить сортировкой.
 */
export async function selectAllIn<T, K>(
  ids: readonly K[],
  build: (chunk: K[], from: number, to: number) => PromiseLike<Page<T>>,
  { chunkSize = IN_CHUNK_SIZE }: { chunkSize?: number } = {},
): Promise<SelectAllResult<T>> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const res = await selectAll((from, to) => build(chunk, from, to));
    if (res.error) return res;
    out.push(...res.data);
  }
  return { data: out, error: null };
}
