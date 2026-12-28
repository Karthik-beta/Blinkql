import type { TemplateSite } from "../site";
import type { Template, TemplateColumn } from "../template";

const key: TemplateColumn = {
  key: "key",
  label: "Key",
  type: "text",
  aliases: ["order_id", "order", "work_order", "order_no", "order_number", "document"],
};

const quantity = (aliases: readonly string[]): TemplateColumn => ({
  key: "quantity",
  label: "Quantity",
  type: "number",
  aliases: ["qty", ...aliases],
});

export const reconciliation: Template = {
  id: "reconciliation",
  title: "Two-file reconciliation",
  description:
    "Every key where two systems disagree, such as an order system and a warehouse: missing on one side or with a " +
    "different quantity, largest variance first.",
  tables: [
    {
      key: "left",
      label: "First system (e.g. orders)",
      sample: "erp_orders",
      columns: [key, quantity(["reported_qty", "confirmed_qty", "booked_qty"])],
    },
    {
      key: "right",
      label: "Second system (e.g. warehouse)",
      sample: "mes_orders",
      columns: [key, quantity(["good_qty", "produced_qty", "output"])],
    },
  ],
  params: [
    {
      key: "tolerance",
      label: "Tolerance",
      type: "number",
      default: 0,
      description: "Leave out keys on both sides whose quantities differ by no more than this.",
    },
  ],
  sql: (t) => {
    // Each side summed per key; keys are compared as text so 1001 matches '1001'.
    const side = (table: string) => `SELECT CAST(${t.col(table, "key")} AS VARCHAR) AS key,
    sum(${t.col(table, "quantity")}) AS qty
  FROM ${t.table(table)}
  WHERE ${t.col(table, "key")} IS NOT NULL
  GROUP BY 1`;
    return `WITH first_system AS (
  ${side("left")}
), second_system AS (
  ${side("right")}
), joined AS (
  SELECT
    coalesce(f.key, s.key) AS key,
    f.key IS NOT NULL AS in_first,
    s.key IS NOT NULL AS in_second,
    f.qty AS left_qty,
    s.qty AS right_qty,
    coalesce(s.qty, 0) - coalesce(f.qty, 0) AS variance
  FROM first_system f
  FULL OUTER JOIN second_system s ON f.key = s.key
)
SELECT
  key,
  left_qty,
  right_qty,
  variance,
  abs(variance) AS abs_variance,
  CASE WHEN NOT in_second THEN 'Only in first'
    WHEN NOT in_first THEN 'Only in second'
    ELSE 'Quantities differ' END AS status
FROM joined
WHERE NOT (in_first AND in_second) OR abs(variance) > ${t.param("tolerance")}
ORDER BY abs_variance DESC, key`;
  },
  chart: { type: "bar", x: "key", y: "abs_variance" },
};

export default reconciliation;

export const site: TemplateSite = {
  group: "data-quality",
  order: 1,
  docs: `
<p>Every key where two systems disagree, such as an order system and a warehouse, or an ERP and an MES. A key is listed when it's missing on one side or has a different quantity, largest variance first. Each side's quantities are added up per key first, and keys are compared as text, so <code>1001</code> matches <code>'1001'</code>. The <code>status</code> column says <code>Only in first</code>, <code>Only in second</code> or <code>Quantities differ</code>. <strong>Tolerance</strong> leaves out keys found on both sides whose quantities differ by no more than that amount. Runs on <code>erp_orders</code> and <code>mes_orders</code>, whose columns have different names, as they often do in real exports.</p>
<table>
  <thead><tr><th scope="col">Table and field</th><th scope="col">Type</th><th scope="col">Matches columns named, for example</th></tr></thead>
  <tbody>
    <tr><td>First system (e.g. orders), Key</td><td>Text</td><td><code>key</code>, <code>order_id</code>, <code>work_order</code>, <code>order_number</code></td></tr>
    <tr><td>First system (e.g. orders), Quantity</td><td>Number</td><td><code>quantity</code>, <code>qty</code>, <code>reported_qty</code>, <code>confirmed_qty</code></td></tr>
    <tr><td>Second system (e.g. warehouse), Key</td><td>Text</td><td><code>key</code>, <code>order_id</code>, <code>work_order</code>, <code>order_number</code></td></tr>
    <tr><td>Second system (e.g. warehouse), Quantity</td><td>Number</td><td><code>quantity</code>, <code>qty</code>, <code>good_qty</code>, <code>produced_qty</code></td></tr>
  </tbody>
</table>
`,
};
