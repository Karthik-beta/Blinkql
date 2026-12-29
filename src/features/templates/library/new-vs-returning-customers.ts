import type { TemplateSite } from "../site";
import type { Template } from "../template";

// "New" means the customer's first-ever order falls in that calendar month. Anyone who ordered
// in an earlier month and orders again here is "returning". A customer who orders several times
// in the same month is counted once, but every order's total counts towards that month's revenue.
export const newVsReturningCustomers: Template = {
  id: "new-vs-returning-customers",
  title: "New vs returning customers by month",
  description:
    "New and returning customers for each calendar month, with the revenue each group brought in.",
  tables: [
    {
      key: "orders",
      label: "Orders",
      sample: "orders",
      columns: [
        {
          key: "customer",
          label: "Customer",
          type: "text",
          aliases: [
            "customer_id",
            "customer",
            "client_id",
            "client",
            "user_id",
            "user",
            "account_id",
            "account",
            "buyer",
            "email",
          ],
        },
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
      ],
    },
  ],
  sql: (t) => `WITH orders AS (
  SELECT
    CAST(date_trunc('month', ${t.col("orders", "ordered_at")}) AS DATE) AS month,
    ${t.col("orders", "customer")} AS customer,
    ${t.col("orders", "total")} AS total
  FROM ${t.table("orders")}
  WHERE ${t.col("orders", "customer")} IS NOT NULL
    AND ${t.col("orders", "ordered_at")} IS NOT NULL
),
classified AS (
  SELECT
    *,
    month = min(month) OVER (PARTITION BY customer) AS is_new
  FROM orders
)
SELECT
  month,
  count(DISTINCT customer) FILTER (WHERE is_new) AS new_customers,
  count(DISTINCT customer) FILTER (WHERE NOT is_new) AS returning_customers,
  CAST(coalesce(round(sum(total) FILTER (WHERE is_new), 2), 0) AS DOUBLE) AS new_revenue,
  CAST(coalesce(round(sum(total) FILTER (WHERE NOT is_new), 2), 0) AS DOUBLE) AS returning_revenue,
  round(
    100.0 * count(DISTINCT customer) FILTER (WHERE NOT is_new)
      / nullif(count(DISTINCT customer), 0),
    1
  ) AS returning_pct
FROM classified
GROUP BY month
ORDER BY month`,
  chart: { type: "bar", x: "month", y: "new_customers", aggregate: "sum" },
};

export default newVsReturningCustomers;

export const site: TemplateSite = {
  group: "sales",
  order: 2,
  docs: `
<p>How many customers were new in each calendar month, how many were returning, and how much revenue each group brought in. A customer is <strong>new</strong> in the month of their first-ever order; if they order again in a later month they are <strong>returning</strong> that month. A customer who orders several times in the same month is counted once, but every order's total counts towards that month's revenue. <code>returning_pct</code> is the share of distinct customers active in that month who were returning: returning distinct customers divided by all distinct customers active in that month, multiplied by 100. Orders without a customer or an order date are excluded from this analysis. Runs on <code>orders</code>. The result has <code>month</code>, <code>new_customers</code>, <code>returning_customers</code>, <code>new_revenue</code>, <code>returning_revenue</code> and <code>returning_pct</code>.</p>
<table>
  <thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Matches columns named, for example</th></tr></thead>
  <tbody>
    <tr><td>Customer</td><td>Text</td><td><code>customer_id</code>, <code>customer</code>, <code>client_id</code>, <code>email</code></td></tr>
    <tr><td>Order date</td><td>Date or time</td><td><code>ordered_at</code>, <code>order_date</code>, <code>date</code>, <code>created_at</code>, <code>invoice_date</code></td></tr>
    <tr><td>Order total</td><td>Number</td><td><code>total</code>, <code>order_total</code>, <code>amount</code>, <code>revenue</code>, <code>sales</code></td></tr>
  </tbody>
</table>
`,
};
