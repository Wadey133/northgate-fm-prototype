-- 028_board_revenue_all_income: the Board's revenue counts every income account (Prompt 23b).
-- board.revenue_by_month counted only hard FM income (5110 planned, 5120 reactive). With contract fees for cleaning
-- (5210) and security (5220) the Board would understate revenue, so total_revenue and total_revenue_gbp now count every
-- account whose type is income, and a new last column, soft_fm_revenue, shows cleaning and security. The existing
-- columns keep their names, order and meaning. No table or row changes.
-- The ledger_by_month comment no longer lists accounts (there are many more now): account_name says what each is.
SET search_path = fm, public;

CREATE OR REPLACE VIEW board.revenue_by_month AS
SELECT date_trunc('month', l.posted_at AT TIME ZONE 'Europe/London')::date AS month, e.code AS entity_code, e.currency,
       sum(l.credit - l.debit) FILTER (WHERE l.account = '5120')::numeric(12,2) AS reactive_revenue,
       sum(l.credit - l.debit) FILTER (WHERE l.account = '5110')::numeric(12,2) AS planned_revenue,
       sum(l.credit - l.debit)::numeric(12,2) AS total_revenue,
       sum(fm.to_gbp(l.credit - l.debit, e.currency, (l.posted_at AT TIME ZONE 'Europe/London')::date))::numeric(12,2) AS total_revenue_gbp,
       sum(l.credit - l.debit) FILTER (WHERE l.account IN ('5210','5220'))::numeric(12,2) AS soft_fm_revenue
  FROM fm.ledger_lines l JOIN fm.legal_entities e ON e.id = l.entity_id
 WHERE l.account_type = 'income'
 GROUP BY 1, 2, 3;
COMMENT ON VIEW board.revenue_by_month IS 'Revenue (net of VAT) recognised in the ledger when invoices are approved, by calendar month and company, in the company currency: every income account. planned_revenue is planned maintenance (5110, including hard FM contract fees), reactive_revenue reactive works (5120), soft_fm_revenue cleaning and security contract fees (5210, 5220); total_revenue is all income. total_revenue_gbp converts each posting to pounds at its day''s rate: add it up across companies for the group. Reversals are netted off.';

COMMENT ON VIEW board.ledger_by_month IS 'Double-entry ledger totals by company, natural account and month, in the company currency; net_debit_gbp in pounds at each posting''s daily rate. account_code is the natural account (seg2), account_name its name and account_type asset, liability, equity, income or expense. Income is a credit (negative net_debit); costs are debits.';
