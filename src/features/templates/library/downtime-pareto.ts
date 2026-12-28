import type { TemplateSite } from "../site";
import type { Template } from "../template";

export const downtimePareto: Template = {
  id: "downtime-pareto",
  title: "Downtime Pareto",
  description:
    "Minutes of downtime and stops for each reason, largest first, with each reason's share and the running share of all downtime.",
  tables: [
    {
      key: "stops",
      label: "Breakdowns",
      sample: "breakdowns",
      columns: [
        {
          key: "reason",
          label: "Reason",
          type: "text",
          aliases: ["cause", "stop_reason", "downtime_reason", "fault", "failure", "code"],
        },
        {
          key: "started_at",
          label: "Started at",
          type: "temporal",
          aliases: ["start", "started", "start_time", "begin", "down_at", "from"],
        },
        {
          key: "ended_at",
          label: "Ended at",
          type: "temporal",
          aliases: ["end", "ended", "end_time", "finished_at", "up_at", "to"],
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
    const minutes = `(epoch(${t.col("stops", "ended_at")}) - epoch(${t.col("stops", "started_at")})) / 60`;
    // Both orderings break ties on the reason, so the running share follows the rows' order.
    const order = "minutes DESC NULLS LAST, reason";
    return `WITH by_reason AS (
  SELECT
    ${t.col("stops", "reason")} AS reason,
    sum(${minutes}) AS minutes,
    count(*) AS stops,
    count(DISTINCT ${t.col("stops", "machine")}) AS machines
  FROM ${t.table("stops")}
  GROUP BY 1
)
SELECT
  reason,
  round(minutes, 1) AS downtime_min,
  stops,
  machines,
  round(100 * minutes / sum(minutes) OVER (), 2) AS share_pct,
  round(100 * sum(minutes) OVER (ORDER BY ${order} ROWS UNBOUNDED PRECEDING) / sum(minutes) OVER (), 2)
    AS cumulative_pct
FROM by_reason
ORDER BY ${order}`;
  },
  chart: { type: "pareto", x: "reason", y: "downtime_min", aggregate: "sum" },
};

export default downtimePareto;

export const site: TemplateSite = {
  group: "production",
  order: 2,
  docs: `
<p>Minutes of downtime and the number of stops for each reason, largest first, with each reason's share and the running share of all downtime. It opens as a Pareto chart. Runs on <code>breakdowns</code>. The result has <code>downtime_min</code>, <code>stops</code>, <code>machines</code>, <code>share_pct</code> and <code>cumulative_pct</code>.</p>
<table>
  <thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Matches columns named, for example</th></tr></thead>
  <tbody>
    <tr><td>Reason</td><td>Text</td><td><code>reason</code>, <code>cause</code>, <code>stop_reason</code>, <code>fault</code>, <code>code</code></td></tr>
    <tr><td>Started at</td><td>Date or time</td><td><code>started_at</code>, <code>start</code>, <code>start_time</code>, <code>from</code></td></tr>
    <tr><td>Ended at</td><td>Date or time</td><td><code>ended_at</code>, <code>end</code>, <code>end_time</code>, <code>finished_at</code>, <code>to</code></td></tr>
    <tr><td>Machine (optional)</td><td>Text</td><td><code>machine</code>, <code>machine_id</code>, <code>asset</code>, <code>equipment</code></td></tr>
  </tbody>
</table>
`,
};
