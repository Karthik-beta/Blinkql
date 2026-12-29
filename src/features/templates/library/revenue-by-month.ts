import type { TemplateSite } from "../site";
import type { Template } from "../template";

// Months are calendar months of the order date. Without a group column every month is one row and
// the segment is NULL.
export const revenueByMonth: Template = {
  id: "revenue-by-month",
  title: "Revenue by month",
  description:
    "Orders, revenue and average order value for each calendar month, optionally split by a column such as region or channel.",
  tables: [
    {
      key: "orders",
      label: "Orders",
      sample: "orders",
      columns: [
        {
          key: "ordered_at",
          label: "Order date",
          type: "temporal",
          aliases: [
            "order_date",
            "ordered_on",
            "date",
            "created_at",
            "purchase_date",
            "purchased_at",
            "invoice_date",
            "sale_date",
            "transaction_date",
          ],
        },
        {
          key: "total",
          label: "Order total",
          type: "number",
          aliases: [
            "order_total",
            "total_amount",
            "amount",
            "revenue",
            "sales",
            "net_sales",
            "grand_total",
            "order_value",
          ],
        },
        {
          key: "segment",
          label: "Group by",
          type: "text",
          optional: true,
          aliases: ["region", "channel", "country", "market", "store", "category"],
        },
      ],
    },
  ],
  sql: (t) => `SELECT
  CAST(date_trunc('month', ${t.col("orders", "ordered_at")}) AS DATE) AS month,
  ${t.col("orders", "segment")} AS segment,
  count(*) AS orders,
  CAST(round(sum(${t.col("orders", "total")}), 2) AS DOUBLE) AS revenue,
  round(avg(${t.col("orders", "total")}), 2) AS avg_order
FROM ${t.table("orders")}
GROUP BY 1, 2
ORDER BY month, revenue DESC`,
  chart: { type: "line", x: "month", y: "revenue", aggregate: "sum" },
};

export default revenueByMonth;

export const site: TemplateSite = {
  group: "sales",
  order: 1,
  docs: `
<p>The number of orders, the revenue and the average order value for each calendar month. Map <strong>Group by</strong> to a column such as a region, channel or store to get one row per month for each of its values, or leave it at <strong>None</strong> for one row a month. The chart adds the groups up, so it shows the whole month's revenue. Runs on <code>orders</code>. The result has <code>month</code>, <code>segment</code>, <code>orders</code>, <code>revenue</code> and <code>avg_order</code>.</p>
<table>
  <thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Matches columns named, for example</th></tr></thead>
  <tbody>
    <tr><td>Order date</td><td>Date or time</td><td><code>ordered_at</code>, <code>order_date</code>, <code>date</code>, <code>created_at</code>, <code>invoice_date</code></td></tr>
    <tr><td>Order total</td><td>Number</td><td><code>total</code>, <code>order_total</code>, <code>amount</code>, <code>revenue</code>, <code>sales</code></td></tr>
    <tr><td>Group by (optional)</td><td>Text</td><td><code>region</code>, <code>channel</code>, <code>country</code>, <code>store</code>, <code>category</code></td></tr>
  </tbody>
</table>
`,
};
