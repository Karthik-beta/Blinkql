// A query can read the result of an earlier query tab by the tab's name, as if it were a table:
// `FROM "Monthly sales"`. The earlier query is put in front as a common table expression, so the
// SQL that runs is complete: it works from the history or a share link, and the check on shared
// queries (features/share/shared-sql.ts) sees everything it reads.
import { isSingleRead } from "@/engine/read-only";
import { getCatalog } from "@/features/catalog/catalog";
import { nameKey, quoteIdentifier } from "@/features/catalog/formats";
import { withoutFinalSemicolon } from "@/features/charts/chart-sql";
import { substituteParams } from "./params";
import { getTabs, type QueryTab } from "./tabs";

// Strings, comments and dollar-quoted text, then quoted names, words and punctuation. One that
// isn't closed runs to the end, so hostile text takes linear time.
const TOKENS =
  /'(?:[^']|'')*'?|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\$(?:\w*)\$[\s\S]*?(?:\$\w*\$|$)|"(?:[^"]|"")*"?|[\p{L}_][\p{L}\p{N}_$]*|[(),.]/gu;
const NOT_CODE = /^(?:'|--|\/\*|\$)/;
const NAME = /^["\p{L}_]/u;
/** Each comes right before a table. */
const BEFORE_TABLE = /^(?:from|join|table|pivot|unpivot|summarize|describe)$/i;
/** Of those, the ones a list of tables can follow. */
const BEFORE_TABLES = /^(?:from|join)$/i;
/** Their arguments can hold a FROM of their own, as in `extract(year FROM day)`. */
const FROM_IN_ARGUMENTS = /^(?:extract|overlay|position|substring|trim)$/i;
/** Each ends a list of tables, where a comma comes before another one. */
const AFTER_TABLES =
  /^(?:select|where|group|having|window|qualify|order|limit|offset|union|intersect|except)$/i;

/** The names `sql` reads as tables, as nameKey() gives them, without those its own WITH defines. */
export function tableNames(sql: string): Set<string> {
  const tokens = (sql.match(TOKENS) ?? []).filter((token) => !NOT_CODE.test(token));
  const names = new Set<string>();
  const defined = new Set<string>();
  /** Whether a table comes next, a comma would come before another, and FROM is an argument's. */
  let state = { expects: false, lists: false, inCall: false };
  const outer: (typeof state)[] = [];
  tokens.forEach((token, i) => {
    const next = tokens[i + 1] ?? "";
    if (token === "(") {
      outer.push({ ...state, expects: false });
      const inCall = FROM_IN_ARGUMENTS.test(tokens[i - 1] ?? "");
      state = { expects: state.expects, lists: state.expects, inCall };
    } else if (token === ")") {
      state = outer.pop() ?? { expects: false, lists: false, inCall: false };
    } else if (token === ",") {
      state.expects = state.lists;
    } else if (BEFORE_TABLE.test(token)) {
      // `a IS DISTINCT FROM b` compares two values.
      if (!state.inCall && !/^distinct$/i.test(tokens[i - 1] ?? "")) {
        state = { expects: true, lists: BEFORE_TABLES.test(token), inCall: false };
      }
    } else if (AFTER_TABLES.test(token)) {
      state = { expects: false, lists: false, inCall: false };
    } else if (NAME.test(token)) {
      const name = token.startsWith('"') ? token.slice(1, -1).replaceAll('""', '"') : token;
      if (/^as$/i.test(next) && /^(?:\(|not|materialized)$/i.test(tokens[i + 2] ?? "")) {
        defined.add(nameKey(name));
      }
      // `schema.table` is never a tab, and `name(` is a function.
      else if (state.expects && next !== "." && next !== "(") names.add(nameKey(name));
      state.expects = false;
    }
  });
  return new Set([...names].filter((name) => !defined.has(name)));
}

export type CompleteQuery = {
  sql: string;
  /** Where the query itself is in `sql`, when earlier ones come before it. */
  own?: { start: number; end: number };
  /** The earlier tabs whose queries `sql` holds, in order. */
  earlier: readonly QueryTab[];
};

/**
 * `sql`, from the tab `tabId`, with `params` filled in and the earlier tabs' queries it reads put
 * in front. A loaded table goes before a tab with its name, and the nearest earlier tab before
 * others with the same name. Only a tab whose SQL is one statement that reads can be read.
 */
export function completeQuery(
  sql: string,
  params: Record<string, string>,
  tabId = getTabs().activeId,
): CompleteQuery {
  const filledIn = substituteParams(sql, params);
  const { tabs } = getTabs();
  const earlier: QueryTab[] = [];
  const index = tabs.findIndex(({ id }) => id === tabId);
  if (index > 0 && isSingleRead(filledIn)) {
    const { tables, created } = getCatalog();
    const settled = new Set([...tables, ...created].map(({ name }) => nameKey(name)));
    const wanted = tableNames(filledIn);
    // Backwards, so each query found can ask for the ones before it.
    for (const tab of tabs.slice(0, index).reverse()) {
      const key = nameKey(tab.name);
      if (!wanted.has(key) || settled.has(key) || !isSingleRead(tab.sql)) continue;
      settled.add(key);
      earlier.unshift(tab);
      for (const name of tableNames(tab.sql)) wanted.add(name);
    }
  }
  if (earlier.length === 0) return { sql: filledIn, earlier };

  // Each query goes on lines of its own, so a comment on its last line doesn't swallow the
  // parenthesis, and inside a SELECT, which lets it start with WITH, PIVOT or SUMMARIZE.
  const open = "SELECT * FROM (\n";
  const definitions = earlier.map((tab) => {
    const query = withoutFinalSemicolon(substituteParams(tab.sql, tab.params));
    return `${quoteIdentifier(tab.name)} AS (${open}${query}\n))`;
  });
  const before = `WITH ${definitions.join(",\n")}\n${open}`;
  const own = withoutFinalSemicolon(filledIn);
  return {
    sql: `${before}${own}\n)`,
    own: { start: before.length, end: before.length + own.length },
    earlier,
  };
}
