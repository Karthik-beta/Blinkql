import type { TemplateSite } from "../site";
import type { Template } from "../template";

// A session counts once per device, and converts if any of its events there is the conversion.
export const conversionByDevice: Template = {
  id: "conversion-by-device",
  title: "Conversion rate by device",
  description:
    "The share of sessions on each device that reach a conversion event, such as purchase.",
  tables: [
    {
      key: "events",
      label: "Events",
      sample: "web_events",
      columns: [
        {
          key: "session",
          label: "Session",
          type: "text",
          aliases: ["session_id", "sessionid", "visit", "visit_id", "ga_session_id"],
        },
        {
          key: "event",
          label: "Event",
          type: "text",
          aliases: ["event_name", "event_type", "action", "step", "stage"],
        },
        {
          key: "device",
          label: "Device",
          type: "text",
          aliases: ["device_type", "device_category"],
        },
      ],
    },
  ],
  params: [
    { key: "conversion_event", label: "Conversion event", type: "text", default: "purchase" },
  ],
  sql: (t) => `WITH sessions AS (
  SELECT
    coalesce(nullif(CAST(${t.col("events", "device")} AS VARCHAR), ''), '(none)') AS device,
    ${t.col("events", "session")} AS session,
    bool_or(CAST(${t.col("events", "event")} AS VARCHAR) = ${t.param("conversion_event")}) AS converted
  FROM ${t.table("events")}
  GROUP BY 1, 2
)
SELECT
  device,
  count(*) AS sessions,
  count(*) FILTER (WHERE converted) AS converted_sessions,
  round(100 * count(*) FILTER (WHERE converted) / count(*), 1) AS conversion_pct
FROM sessions
GROUP BY 1
ORDER BY conversion_pct DESC, device`,
  chart: { type: "bar", x: "device", y: "conversion_pct", aggregate: "sum" },
};

export default conversionByDevice;

export const site: TemplateSite = {
  group: "sales",
  docs: `
<p>The share of sessions on each device that reach a conversion event. <strong>Conversion event</strong> is its name, <code>purchase</code> to start with. A session counts once for each device it appears on, and events with no device show as <code>(none)</code>. Runs on <code>web_events</code>. The result has <code>device</code>, <code>sessions</code>, <code>converted_sessions</code> and <code>conversion_pct</code>, highest rate first.</p>
<table>
  <thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Matches columns named, for example</th></tr></thead>
  <tbody>
    <tr><td>Session</td><td>Text</td><td><code>session</code>, <code>session_id</code>, <code>visit_id</code></td></tr>
    <tr><td>Event</td><td>Text</td><td><code>event</code>, <code>event_name</code>, <code>event_type</code>, <code>action</code></td></tr>
    <tr><td>Device</td><td>Text</td><td><code>device</code>, <code>device_type</code>, <code>device_category</code></td></tr>
  </tbody>
</table>
`,
};
