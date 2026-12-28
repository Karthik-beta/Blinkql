import type { TemplateSite } from "../site";
import type { Template } from "../template";

export const defectPareto: Template = {
  id: "defect-pareto",
  title: "Defect Pareto",
  description:
    "Rejected parts for each defect, largest first, with each defect's share and the running share of all rejects.",
  tables: [
    {
      key: "checks",
      label: "Quality checks",
      sample: "quality_checks",
      columns: [
        {
          key: "defect_type",
          label: "Defect",
          type: "text",
          aliases: ["defect", "defect_code", "reject_reason"],
        },
        {
          key: "rejected",
          label: "Rejected",
          type: "number",
          aliases: ["rejects", "rejected_qty", "scrap", "ng"],
        },
        {
          key: "machine",
          label: "Machine",
          type: "text",
          optional: true,
          aliases: ["machine_id", "asset", "asset_id", "equipment", "station"],
        },
      ],
    },
  ],
  sql: (t) => {
    const defect = t.col("checks", "defect_type");
    const rejected = t.col("checks", "rejected");
    const order = "rejected DESC NULLS LAST, defect_type";
    return `WITH by_defect AS (
  SELECT
    ${defect} AS defect_type,
    CAST(sum(${rejected}) AS BIGINT) AS rejected,
    count(*) AS checks,
    count(DISTINCT ${t.col("checks", "machine")}) AS machines
  FROM ${t.table("checks")}
  WHERE NULLIF(trim(CAST(${defect} AS VARCHAR), E' \\t\\n\\r'), '') IS NOT NULL AND ${rejected} > 0
  GROUP BY 1
)
SELECT
  defect_type,
  rejected,
  checks,
  machines,
  round(100 * rejected / sum(rejected) OVER (), 2) AS share_pct,
  round(100 * sum(rejected) OVER (ORDER BY ${order} ROWS UNBOUNDED PRECEDING) / sum(rejected) OVER (), 2)
    AS cumulative_pct
FROM by_defect
ORDER BY ${order}`;
  },
  chart: { type: "pareto", x: "defect_type", y: "rejected" },
};

export default defectPareto;

export const site: TemplateSite = {
  group: "production",
  order: 7,
  docs: `
<p>Rejected parts for each defect, largest first, with each defect's share and the running share of all rejects. It opens as a Pareto chart. Runs on <code>quality_checks</code>. Rows with no defect or nothing rejected are left out. The result has <code>rejected</code>, <code>checks</code>, <code>machines</code>, <code>share_pct</code> and <code>cumulative_pct</code>.</p>
<table>
  <thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Matches columns named, for example</th></tr></thead>
  <tbody>
    <tr><td>Defect</td><td>Text</td><td><code>defect_type</code>, <code>defect</code>, <code>defect_code</code>, <code>reject_reason</code></td></tr>
    <tr><td>Rejected</td><td>Number</td><td><code>rejected</code>, <code>rejects</code>, <code>rejected_qty</code>, <code>scrap</code>, <code>ng</code></td></tr>
    <tr><td>Machine (optional)</td><td>Text</td><td><code>machine</code>, <code>machine_id</code>, <code>asset</code>, <code>asset_id</code>, <code>equipment</code>, <code>station</code></td></tr>
  </tbody>
</table>
`,
};
