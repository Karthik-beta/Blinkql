import type { TemplateSite } from "../site";
import type { Template } from "../template";

export const freightSpend: Template = {
  id: "freight-spend",
  title: "Freight spend by month and carrier",
  description:
    "Shipments, freight spend and each carrier's share of the month's spend, by month and carrier.",
  tables: [
    {
      key: "shipments",
      label: "Shipments",
      sample: "shipments",
      columns: [
        {
          key: "ship_date",
          label: "Shipped",
          type: "temporal",
          aliases: [
            "shipped_at",
            "shipped_on",
            "shipped_date",
            "shipment_date",
            "dispatch_date",
            "dispatched_at",
            "dispatched_on",
            "pickup_date",
            "picked_up_at",
          ],
        },
        {
          key: "carrier",
          label: "Carrier",
          type: "text",
          aliases: [
            "carrier_name",
            "carrier_id",
            "carrier_code",
            "scac",
            "haulier",
            "hauler",
            "transporter",
            "courier",
            "forwarder",
          ],
        },
        {
          key: "cost",
          label: "Freight cost",
          type: "number",
          aliases: [
            "freight",
            "freight_charge",
            "freight_amount",
            "charge",
            "charges",
            "total_cost",
            "shipping_cost",
            "transport_cost",
            "amount",
          ],
        },
      ],
    },
  ],
  sql: (t) => {
    const month = `CAST(date_trunc('month', CAST(${t.col("shipments", "ship_date")} AS DATE)) AS DATE)`;
    const spend = `sum(${t.col("shipments", "cost")})`;
    return `SELECT
  ${month} AS month,
  ${t.col("shipments", "carrier")} AS carrier,
  count(*) AS shipments,
  round(${spend}, 2) AS spend,
  round(100 * ${spend} / nullif(round(sum(${spend}) OVER (PARTITION BY ${month}), 2), 0), 2) AS share_pct
FROM ${t.table("shipments")}
GROUP BY 1, 2
ORDER BY 1, spend DESC, 2`;
  },
  chart: { type: "bar", x: "carrier", y: "spend", aggregate: "sum" },
};

export default freightSpend;

export const site: TemplateSite = {
  group: "logistics",
  order: 4,
  docs: `
<p>Shipments and freight spend for each carrier in each month, ordered by month then largest spend, with each carrier's share of that month's spend. The month is the first day of the shipped month, as a date. Runs on <code>shipments</code>. The result has <code>month</code>, <code>carrier</code>, <code>shipments</code>, <code>spend</code> and <code>share_pct</code>.</p>
<table>
  <thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Matches columns named, for example</th></tr></thead>
  <tbody>
    <tr><td>Shipped</td><td>Date or time</td><td><code>ship_date</code>, <code>shipped_at</code>, <code>shipped_on</code>, <code>shipment_date</code>, <code>dispatch_date</code></td></tr>
    <tr><td>Carrier</td><td>Text</td><td><code>carrier</code>, <code>carrier_name</code>, <code>scac</code>, <code>haulier</code>, <code>courier</code></td></tr>
    <tr><td>Freight cost</td><td>Number</td><td><code>freight_cost</code>, <code>cost</code>, <code>freight</code>, <code>total_cost</code>, <code>amount</code></td></tr>
  </tbody>
</table>
`,
};
