// DuckDB's SQL for CodeMirror: lang-sql's tokenizer with DuckDB's own words (duckdb-words.ts), and
// autocomplete for those words and the imported tables and their columns.
import { CompletionContext, type CompletionSource } from "@codemirror/autocomplete";
import { keywordCompletionSource, SQLDialect, schemaCompletionSource } from "@codemirror/lang-sql";
import { ensureSyntaxTree, LanguageSupport, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { type Catalog, getCatalog } from "@/features/catalog/catalog";
import { functions, keywords, signatures, types } from "./duckdb-words";
import { getTabs } from "./tabs";

/** The generated lists are wrapped over several lines; lang-sql wants single spaces. */
const words = (list: string) => list.trim().split(/\s+/).join(" ");

export const DuckDBDialect = SQLDialect.define({
  keywords: words(keywords),
  types: words(types),
  builtin: words(functions),
  // $$dollar-quoted strings$$ are strings. `//` is integer division, so it doesn't start a comment.
  doubleDollarQuotedStrings: true,
  operatorChars: "+-*/<>=~!@#%^&|`?:",
});

/** Each function's signature, such as `date_trunc(part, timestamp) +3`, by name. */
const signatureOf = new Map(
  signatures
    .trim()
    .split("\n")
    .map((line) => [line.slice(0, line.indexOf("(")), line]),
);

/** Keywords, types and functions. A function shows its signature next to its name. */
const completeWords = keywordCompletionSource(DuckDBDialect, false, (label, type) => {
  const signature = signatureOf.get(label);
  return signature ? { label, type: "function", detail: signature } : { label, type };
});

/** The names of the tabs before the active one, whose queries it can read like tables. */
function earlierTabNames(): string[] {
  const { tabs, activeId } = getTabs();
  return tabs
    .slice(
      0,
      tabs.findIndex(({ id }) => id === activeId),
    )
    .filter(({ sql }) => sql.trim())
    .map(({ name }) => name);
}

/** Tables and their columns, also after a table's alias. Rebuilt when the names change. */
let schema: { catalog: Catalog; earlier: string; complete: CompletionSource } | null = null;
const completeSchema: CompletionSource = (context) => {
  const catalog = getCatalog();
  const names = earlierTabNames();
  const earlier = JSON.stringify(names);
  if (schema?.catalog !== catalog || schema.earlier !== earlier) {
    const tables = [...catalog.tables, ...catalog.created].map((table) => [
      table.name,
      table.columns.map((column) => ({
        label: column.name,
        type: "property",
        detail: column.type,
      })),
    ]);
    schema = {
      catalog,
      earlier,
      complete: schemaCompletionSource({
        dialect: DuckDBDialect,
        // A loaded table goes before a tab with its name.
        schema: Object.fromEntries([...names.map((name) => [name, []]), ...tables]),
      }),
    };
  }
  return schema.complete(context);
};

/** Each state the sources completed in, or a copy of it with the whole syntax tree. */
const parsed = new WeakMap<EditorState, EditorState>();

/**
 * lang-sql reads a table's alias, and whether the cursor follows a dot, from the syntax tree. The
 * parser stops when its time is up, so on a slow device or in a long query the tree can end
 * before the FROM clause that names the alias. So parse the rest first, for up to 50 ms, and
 * complete in a state that has the whole tree, as `forceParsing` does for a view. Both sources
 * share that state, so a completion never parses for more than 50 ms in all.
 */
function withWholeTree(source: CompletionSource): CompletionSource {
  return (context) => {
    const { state } = context;
    let whole = parsed.get(state);
    if (!whole) {
      const tree = ensureSyntaxTree(state, state.doc.length, 50);
      whole = tree && tree !== syntaxTree(state) ? state.update({}).state : state;
      parsed.set(state, whole);
    }
    if (whole === state) return source(context);
    return source(new CompletionContext(whole, context.pos, context.explicit, context.view));
  };
}

export function duckdbSql() {
  return new LanguageSupport(DuckDBDialect.language, [
    DuckDBDialect.language.data.of({ autocomplete: withWholeTree(completeSchema) }),
    DuckDBDialect.language.data.of({ autocomplete: withWholeTree(completeWords) }),
  ]);
}
