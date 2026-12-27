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
