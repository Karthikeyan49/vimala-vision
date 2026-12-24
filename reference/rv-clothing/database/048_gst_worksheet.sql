-- Reviewed worksheet inputs are independent of the document-derived return.
CREATE TABLE IF NOT EXISTS gst_worksheet_inputs (
    period DATE NOT NULL,
    tax_head ENUM('igst','cgst','sgst') NOT NULL,
    opening_itc DECIMAL(14,2) NOT NULL DEFAULT 0,
    adjustment DECIMAL(14,2) NOT NULL DEFAULT 0,
    reason VARCHAR(500) NOT NULL,
    version INT UNSIGNED NOT NULL DEFAULT 0,
    entered_by INT UNSIGNED NULL,
    entered_at DATETIME NULL,
    approved_by INT UNSIGNED NULL,
    approved_at DATETIME NULL,
    approved_version INT UNSIGNED NULL,
    approved_opening_itc DECIMAL(14,2) NULL,
    approved_adjustment DECIMAL(14,2) NULL,
    PRIMARY KEY (period, tax_head)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
