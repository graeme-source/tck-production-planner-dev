-- Olive Oil: stock-checked weekly on Tuesday, like Tomato Puree (paste)
-- (Graeme, 8 Dec 2026). Objective C.
--
-- Both are ordered from A D Maria every Tuesday on a stock count, with a
-- kanban as the safety net. The tomato paste had its weekly Tuesday stock
-- check switched on, so it came up on the order by itself; the olive oil had
-- no stock check at all, so it only appeared when its kanban was pulled —
-- and was missed off the order on 8 Dec.
--
-- Only the stock check is changed. The kanban, pack size and surplus are
-- left as they are. Safe to run twice.

UPDATE ingredients i
   SET stock_check_enabled = TRUE,
       stock_check_frequency = 'weekly',
       stock_check_day = 'Tuesday'
  FROM suppliers s
 WHERE s.id = i.supplier_id
   AND lower(s.name) = 'a d maria'
   AND lower(i.name) = 'olive oil'
   AND i.stock_check_enabled = FALSE;
