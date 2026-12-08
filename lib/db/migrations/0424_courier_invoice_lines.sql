-- Courier invoices, consignment by consignment (Graeme, 8 Dec 2026;
-- Objective I). "There are some fringe postcodes that get charged out at a
-- much higher rate ... collate a list of postcodes" — so every past and
-- future courier invoice can be totalled by postcode district.
--
-- courier_invoice_reads: one row per invoice the reader has looked at (so it
-- is only read once), with whether the lines add up to the invoice's own
-- goods total. courier_invoice_lines: one row per consignment. Only the
-- postcode DISTRICT is kept (the outward half) — a full postcode is a
-- customer's address and the analysis doesn't need it.
--
-- Which invoices are courier invoices is a setting, not code: any invoice
-- whose supplier name contains one of the comma-separated pieces of text in
-- app_settings 'courier_invoice_supplier_match'.

CREATE TABLE IF NOT EXISTS courier_invoice_reads (
  invoice_id   INTEGER PRIMARY KEY REFERENCES fin_invoices(id) ON DELETE CASCADE,
  read_at      TIMESTAMP NOT NULL DEFAULT NOW(),
  line_count   INTEGER NOT NULL DEFAULT 0,
  lines_total  NUMERIC(12,2) NOT NULL DEFAULT 0,
  fuel_pct     NUMERIC(6,2),
  goods_total  NUMERIC(12,2),
  adds_up      BOOLEAN,
  note         TEXT
);

CREATE TABLE IF NOT EXISTS courier_invoice_lines (
  id            SERIAL PRIMARY KEY,
  invoice_id    INTEGER NOT NULL REFERENCES fin_invoices(id) ON DELETE CASCADE,
  consignment   TEXT NOT NULL,
  sent_date     DATE NOT NULL,
  outward_code  TEXT NOT NULL,
  kg            INTEGER NOT NULL,
  service       TEXT NOT NULL,
  price         NUMERIC(10,2) NOT NULL,
  order_ref     TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_courier_invoice_lines_invoice_consignment
  ON courier_invoice_lines (invoice_id, consignment);
CREATE INDEX IF NOT EXISTS ix_courier_invoice_lines_outward ON courier_invoice_lines (outward_code);
CREATE INDEX IF NOT EXISTS ix_courier_invoice_lines_sent ON courier_invoice_lines (sent_date);

INSERT INTO app_settings (key, value) VALUES ('courier_invoice_supplier_match', 'action express')
ON CONFLICT (key) DO NOTHING;
