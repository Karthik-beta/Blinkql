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
