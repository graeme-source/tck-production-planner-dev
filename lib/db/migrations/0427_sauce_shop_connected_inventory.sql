-- Switch Connected Inventory on for the Sauce Shop retail bottles that are
-- already linked to their Shopify product (Graeme, 8 Dec 2026: "Can you
-- switch on the connected inventory for those Sauce Shop products, please?").
-- Objective C.
--
-- Until now only Original Hot Sauce was on, so pulling the Honey Sriracha
-- kanban ordered Honey Sriracha alone instead of topping every bottle up to
-- its maximum in the one delivery, as the Cakehead bakes do.
--
-- Only this supplier's items that are linked to Shopify AND have a complete
-- kanban (which is what sets the maximum they fill to). Anything not linked
-- (Burger Sauce 285ml, the catering sizes) is left alone. Safe to run twice.

UPDATE ingredients i
   SET connected_inventory = TRUE
  FROM suppliers s
 WHERE s.id = i.supplier_id
   AND lower(s.name) = 'the sauce shop'
   AND i.connected_inventory = FALSE
   AND coalesce(trim(i.shopify_variant_id), '') <> ''
   AND i.kanban_enabled = TRUE
   AND i.kanban_quantity > 0
   AND coalesce(i.kanban_order_amount, 0) > 0;
