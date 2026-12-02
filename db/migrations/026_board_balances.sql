-- 026_board_balances: the monthly balances for the Board's read-only role, for the sunburst charts (Prompt 20b; Part 1 of
-- the colleagues' document).
--  * board.account_balances: fm.account_balances (025) with the company's code and currency and the account's kind, so the
--    Board's charts read their figures as northgate_board, as the headline figures do. No pounds: each company in its own
--    currency (a monthly total cannot be converted at each posting's own day's rate).
--  * Not in Board Ask's data dictionary: the model keeps to the ledger views it already knows (board.ledger_by_month). The
--    dictionary leaves this view out by name (server/src/board/service.ts), so the SQL guard refuses a query that names it.
--  * No table, column or data changes: a view only.
SET search_path = fm, public;

CREATE VIEW board.account_balances AS
SELECT b.month, e.code AS entity_code, e.currency, b.journal_type, v.account_type,
       b.seg1, b.seg2, b.seg3, b.seg4, b.seg5, b.seg6, b.seg7, b.seg8, b.debit, b.credit, b.lines
  FROM fm.account_balances b JOIN fm.legal_entities e ON e.id = b.entity_id JOIN fm.seg2_values v ON v.code = b.seg2;
COMMENT ON VIEW board.account_balances IS 'Monthly debits and credits per company, journal type and eight-segment account code, in the company''s own currency, kept by the database from the ledger. For the Board''s charts only; not offered to Board Ask.';

GRANT SELECT ON board.account_balances TO northgate_board, northgate_app;
