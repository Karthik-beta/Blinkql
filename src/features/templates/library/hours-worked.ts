import type { TemplateSite } from "../site";
import type { Template } from "../template";

export const hoursWorked: Template = {
  id: "hours-worked",
  title: "Hours worked per operator",
  description:
    "Closed shifts, hours worked and open shifts for each operator, most hours first. A night shift that ends after midnight counts in full.",
  tables: [
    {
      key: "attendance",
      label: "Attendance",
      sample: "attendance",
      columns: [
        {
          key: "operator_id",
          label: "Operator",
          type: "text",
          aliases: ["operator", "employee", "employee_id", "worker", "badge"],
        },
        {
          key: "clock_in",
          label: "Clock in",
          type: "temporal",
          aliases: ["clock_in_at", "punch_in", "time_in", "check_in"],
        },
        {
          key: "clock_out",
          label: "Clock out",
          type: "temporal",
          aliases: ["punch_out", "time_out", "check_out"],
        },
        {
          key: "shift",
          label: "Shift",
          type: "text",
          optional: true,
          aliases: ["shift_name", "shift_code"],
        },
      ],
    },
  ],
  sql: (t) => {
    const worked = `date_diff('second', ${t.col("attendance", "clock_in")}, ${t.col("attendance", "clock_out")})`;
    const clockIn = t.col("attendance", "clock_in");
    const clockOut = t.col("attendance", "clock_out");
    return `SELECT
  ${t.col("attendance", "operator_id")} AS operator_id,
  count(*) FILTER (WHERE ${clockIn} IS NOT NULL AND ${clockOut} IS NOT NULL) AS shifts,
  round(coalesce(sum(${worked}) / 3600, 0), 2) AS hours,
  round(avg(${worked}) / 3600, 2) AS avg_shift_hours,
  count(*) FILTER (WHERE ${clockOut} IS NULL) AS open_shifts
FROM ${t.table("attendance")}
GROUP BY 1
ORDER BY hours DESC NULLS LAST, 1`;
  },
  chart: { type: "bar", x: "operator_id", y: "hours" },
};

export default hoursWorked;

export const site: TemplateSite = {
  group: "workforce",
  order: 6,
  docs: `
<p>Closed shifts, hours worked from the clock-in and clock-out timestamps, and shifts still open, most hours first. A night shift that ends after midnight counts in full, and a row with no clock-out counts as an open shift and adds no hours. Runs on <code>attendance</code>. The result has <code>shifts</code>, <code>hours</code>, <code>avg_shift_hours</code> and <code>open_shifts</code>.</p>
<table>
  <thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Matches columns named, for example</th></tr></thead>
  <tbody>
    <tr><td>Operator</td><td>Text</td><td><code>operator_id</code>, <code>operator</code>, <code>employee</code>, <code>employee_id</code>, <code>worker</code>, <code>badge</code></td></tr>
    <tr><td>Clock in</td><td>Date or time</td><td><code>clock_in</code>, <code>clock_in_at</code>, <code>punch_in</code>, <code>time_in</code>, <code>check_in</code></td></tr>
    <tr><td>Clock out</td><td>Date or time</td><td><code>clock_out</code>, <code>punch_out</code>, <code>time_out</code>, <code>check_out</code></td></tr>
    <tr><td>Shift (optional)</td><td>Text</td><td><code>shift</code>, <code>shift_name</code>, <code>shift_code</code></td></tr>
  </tbody>
</table>
`,
};
