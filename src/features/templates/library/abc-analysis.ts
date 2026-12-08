import type { Template } from "../template";

export const abcAnalysis: Template = {
  id: "abc-analysis",
  title: "ABC analysis of products by revenue",
  description:
    "Revenue per product, largest first, with each product's share, the running share, and the A, B or C class from the cut-offs you choose.",
  tables: [
    {
      key: "lines",
      label: "Order lines",
      sample: "sales_lines",
      columns: [
        {
          key: "sku",
          label: "Product",
          type: "text",
          aliases: [
            "sku",
            "product",
            "item",
            "item_code",
            "product_id",
            "product_code",
            "stock_code",
            "code",
          ],
        },
        {
          key: "quantity",
          label: "Quantity",
          type: "number",
          aliases: ["quantity", "qty", "units", "count"],
        },
        {
          key: "unit_price",
          label: "Unit price",
          type: "number",
          aliases: ["unit_price", "price", "rate", "amount"],
        },
      ],
    },
  ],
  params: [
    {
      key: "a_cutoff",
      label: "A class cut-off (%)",
      type: "number",
      default: 80,
      description: "Products up to this running share of revenue are A.",
    },
    {
      key: "b_cutoff",
      label: "B class cut-off (%)",
      type: "number",
      default: 95,
      description: "Products above A and up to this running share are B; the rest are C.",
    },
  ],
  sql: (t) => {
    // Both orderings break ties on the product, so the running share follows the rows' order.
    const order = "revenue DESC NULLS LAST, product";
    return `WITH per_product AS (
  SELECT
    ${t.col("lines", "sku")} AS product,
    sum(${t.col("lines", "quantity")} * ${t.col("lines", "unit_price")}) AS revenue
  FROM ${t.table("lines")}
  GROUP BY 1
),
with_share AS (
  SELECT
    product,
    revenue,
    round(100 * revenue / sum(revenue) OVER (), 2) AS share_pct,
    sum(revenue) OVER (ORDER BY ${order} ROWS UNBOUNDED PRECEDING) AS cumulative
  FROM per_product
)
SELECT
  product,
  round(revenue, 2) AS revenue,
  share_pct,
  round(100 * cumulative / sum(revenue) OVER (), 2) AS cumulative_pct,
  CASE
    WHEN 100 * cumulative / sum(revenue) OVER () <= ${t.param("a_cutoff")} THEN 'A'
    WHEN 100 * cumulative / sum(revenue) OVER () <= ${t.param("b_cutoff")} THEN 'B'
    ELSE 'C'
  END AS abc_class
FROM with_share
ORDER BY ${order}`;
  },
  chart: { type: "pareto", x: "product", y: "revenue", aggregate: "sum" },
};
