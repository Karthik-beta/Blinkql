import type { TemplateSite } from "../site";
import type { Template } from "../template";

// MTTR is the average repair time (ended minus started). MTBF is the average uptime between
// failures: each failure's start minus the previous failure's end on the same machine. A machine
// with one failure has no uptime gap, so its MTBF is NULL.
export const mttrMtbf: Template = {
  id: "mttr-mtbf",
  title: "MTTR and MTBF per machine",
  description:
    "Mean time to repair and mean time between failures for each machine, worst MTBF first.",
  tables: [
    {
      key: "breakdowns",
      label: "Breakdown log",
      sample: "breakdowns",
      columns: [
        {
          key: "machine",
          label: "Machine",
          type: "text",
          aliases: ["machine_id", "asset", "asset_id", "equipment", "station"],
        },
        {
          key: "started_at",
          label: "Started at",
          type: "temporal",
          aliases: ["start", "start_time", "from", "began_at"],
        },
        {
          key: "ended_at",
          label: "Ended at",
          type: "temporal",
          aliases: ["end", "end_time", "to", "finished_at", "stopped_at"],
        },
      ],
    },
  ],
  sql: (t) => `WITH failures AS (
  SELECT
    ${t.col("breakdowns", "machine")} AS machine_id,
    ${t.col("breakdowns", "started_at")} AS started_at,
    ${t.col("breakdowns", "ended_at")} AS ended_at,
    lag(${t.col("breakdowns", "ended_at")}) OVER (
      PARTITION BY ${t.col("breakdowns", "machine")} ORDER BY ${t.col("breakdowns", "started_at")}
    ) AS previous_ended_at
  FROM ${t.table("breakdowns")}
)
SELECT
  machine_id,
  count(*) AS failures,
  round(sum(date_diff('second', started_at, ended_at)) / 3600, 2) AS downtime_h,
  round(avg(date_diff('second', started_at, ended_at)) / 60, 1) AS mttr_min,
  round(avg(date_diff('second', previous_ended_at, started_at)) / 3600, 2) AS mtbf_h
FROM failures
GROUP BY 1
ORDER BY mtbf_h ASC NULLS LAST, 1`,
  chart: { type: "bar", x: "machine_id", y: "mtbf_h", aggregate: "avg" },
};

export default mttrMtbf;

export const site: TemplateSite = {
  group: "production",
  order: 3,
  docs: `
<p>Mean time to repair and mean time between failures for each machine, worst MTBF first. MTBF is the time from one breakdown's end to the next one's start on the same machine, so a machine with a single breakdown has no MTBF. Runs on <code>breakdowns</code>. The result has <code>failures</code>, <code>downtime_h</code>, <code>mttr_min</code> and <code>mtbf_h</code>.</p>
<table>
  <thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Matches columns named, for example</th></tr></thead>
  <tbody>
    <tr><td>Machine</td><td>Text</td><td><code>machine</code>, <code>machine_id</code>, <code>asset</code>, <code>equipment</code>, <code>station</code></td></tr>
    <tr><td>Started at</td><td>Date or time</td><td><code>started_at</code>, <code>start</code>, <code>start_time</code>, <code>began_at</code></td></tr>
    <tr><td>Ended at</td><td>Date or time</td><td><code>ended_at</code>, <code>end</code>, <code>end_time</code>, <code>stopped_at</code></td></tr>
  </tbody>
</table>
`,
};
