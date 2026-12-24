-- MP TV: one ITM number for an item, whatever kind of thing it is.
--
-- WHY
--
-- The Items page lists the three kinds MP TV buys — assets, stock and vehicles
-- — as one register, and every row needs an identifier a person can quote. Only
-- stock had one. A product IS an item, so its SKU is allocated from the ITM
-- sequence (Mptv::insertWithCode('products','sku','ITM')) and a stock row has
-- read ITM-0001 all along.
--
-- Assets and vehicles had nothing to show, because their codes are minted PER
-- UNIT: AST-0001 and AST-0002 are two switches, not two names for the item
-- "Switch". The list fell back to printing the lowest unit code, which named a
-- unit while standing in for the item, and before that a bare count, which was
-- not an identifier at all.
--
-- So: `item_code` on both tables, allocated from the SAME ITM run as products,
-- and shared by every unit of one item. AST-0001 and AST-0002 both carry
-- ITM-0002, and the Items page can name every row the same way while the Assets
-- and Vehicles pages go on showing the per-unit codes that identify the things
-- somebody actually picks up.
--
-- ## Why a stored column and not a number worked out on the page
--
-- Because it has to survive. A number derived by counting rows in display order
-- would renumber every item below whichever one was added or deleted next, and
-- an identifier that changes is not one — it would be quoted down a phone and
-- be wrong by the afternoon.
--
-- ## Why one sequence across three tables
--
-- The page is one register, so ITM-0007 must mean one item, not three. The
-- allocator (Mptv::nextItemCode) therefore reads the highest ITM number across
-- products, machines and vehicles together rather than per table, which is why
-- this backfill also starts from the highest number products already hold.
--
-- Guarded and idempotent in the project's usual style: safe to re-run. The
-- backfill only ever touches rows whose item_code is still blank, so re-running
-- cannot renumber an item that already has one.

-- ── the column ──────────────────────────────────────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
      AND COLUMN_NAME = 'item_code') = 0,
  'ALTER TABLE `machines`
     ADD COLUMN `item_code` VARCHAR(40) NOT NULL DEFAULT ''''
       COMMENT ''ITM-0002 — the ITEM this unit is one of; shared by its siblings'',
     ADD KEY `idx_machines_item_code` (`tenant_id`, `item_code`)',
  'SELECT "machines.item_code already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicles'
      AND COLUMN_NAME = 'item_code') = 0,
  'ALTER TABLE `vehicles`
     ADD COLUMN `item_code` VARCHAR(40) NOT NULL DEFAULT ''''
       COMMENT ''ITM-0003 — the ITEM this vehicle is one of'',
     ADD KEY `idx_vehicles_item_code` (`tenant_id`, `item_code`)',
  'SELECT "vehicles.item_code already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── where the run has got to ────────────────────────────────────────────────
-- The highest ITM number anywhere, so the backfill continues the products
-- sequence instead of colliding with it. Hand-typed SKUs of other shapes
-- (STB-001) are excluded by the LIKE, exactly as nextCode() excludes them.
SET @itm := (
  SELECT COALESCE(MAX(n), 0) FROM (
    SELECT CAST(SUBSTRING(`sku`, 5) AS UNSIGNED) AS n
      FROM `products`  WHERE `sku`       LIKE 'ITM-%'
    UNION ALL
    SELECT CAST(SUBSTRING(`item_code`, 5) AS UNSIGNED)
      FROM `machines`  WHERE `item_code` LIKE 'ITM-%'
    UNION ALL
    SELECT CAST(SUBSTRING(`item_code`, 5) AS UNSIGNED)
      FROM `vehicles`  WHERE `item_code` LIKE 'ITM-%'
  ) all_itm
);

-- ── assets and spares ───────────────────────────────────────────────────────
-- Grouped exactly as the Items page groups them — by name, falling back to make
-- and model and then to the unit code — so a group here is the row a person
-- sees there. Stock units are excluded: their item is the product, and the
-- product's SKU is already the item's ITM code.
UPDATE `machines` m
  JOIN (
    SELECT g.tenant_id, g.grp,
           CONCAT(
             'ITM-',
             LPAD(CAST(@itm + ROW_NUMBER() OVER (ORDER BY g.tenant_id, g.first_id) AS UNSIGNED), 4, '0')
           ) AS code
      FROM (
        SELECT x.tenant_id, x.grp, MIN(x.id) AS first_id
          FROM (
            SELECT mm.id, mm.tenant_id,
                   COALESCE(
                     NULLIF(TRIM(mm.`name`), ''),
                     NULLIF(TRIM(CONCAT_WS(' ', NULLIF(TRIM(mm.`make`), ''), NULLIF(TRIM(mm.`model`), ''))), ''),
                     mm.`machine_id`
                   ) AS grp
              FROM `machines` mm
             WHERE mm.`inventory_class` <> 'stock'
               AND (mm.`item_code` IS NULL OR mm.`item_code` = '')
          ) x
         GROUP BY x.tenant_id, x.grp
      ) g
  ) t
    ON  t.tenant_id = m.tenant_id
    AND COALESCE(
          NULLIF(TRIM(m.`name`), ''),
          NULLIF(TRIM(CONCAT_WS(' ', NULLIF(TRIM(m.`make`), ''), NULLIF(TRIM(m.`model`), ''))), ''),
          m.`machine_id`
        ) = t.grp
   SET m.`item_code` = t.code
 WHERE m.`inventory_class` <> 'stock'
   AND (m.`item_code` IS NULL OR m.`item_code` = '');

-- Move the marker on before the vehicles pass, so the two do not both start
-- from the same number.
SET @itm := (
  SELECT COALESCE(MAX(n), 0) FROM (
    SELECT CAST(SUBSTRING(`sku`, 5) AS UNSIGNED) AS n
      FROM `products`  WHERE `sku`       LIKE 'ITM-%'
    UNION ALL
    SELECT CAST(SUBSTRING(`item_code`, 5) AS UNSIGNED)
      FROM `machines`  WHERE `item_code` LIKE 'ITM-%'
    UNION ALL
    SELECT CAST(SUBSTRING(`item_code`, 5) AS UNSIGNED)
      FROM `vehicles`  WHERE `item_code` LIKE 'ITM-%'
  ) all_itm
);

-- ── vehicles ────────────────────────────────────────────────────────────────
-- Grouped by make and model, then registration, then the vehicle code — the
-- Items page's own rule for a vehicle row.
UPDATE `vehicles` v
  JOIN (
    SELECT g.tenant_id, g.grp,
           CONCAT(
             'ITM-',
             LPAD(CAST(@itm + ROW_NUMBER() OVER (ORDER BY g.tenant_id, g.first_id) AS UNSIGNED), 4, '0')
           ) AS code
      FROM (
        SELECT x.tenant_id, x.grp, MIN(x.id) AS first_id
          FROM (
            SELECT vv.id, vv.tenant_id,
                   COALESCE(
                     NULLIF(TRIM(CONCAT_WS(' ', NULLIF(TRIM(vv.`make`), ''), NULLIF(TRIM(vv.`model`), ''))), ''),
                     NULLIF(TRIM(vv.`registration`), ''),
                     vv.`vehicle_code`
                   ) AS grp
              FROM `vehicles` vv
             WHERE (vv.`item_code` IS NULL OR vv.`item_code` = '')
          ) x
         GROUP BY x.tenant_id, x.grp
      ) g
  ) t
    ON  t.tenant_id = v.tenant_id
    AND COALESCE(
          NULLIF(TRIM(CONCAT_WS(' ', NULLIF(TRIM(v.`make`), ''), NULLIF(TRIM(v.`model`), ''))), ''),
          NULLIF(TRIM(v.`registration`), ''),
          v.`vehicle_code`
        ) = t.grp
   SET v.`item_code` = t.code
 WHERE (v.`item_code` IS NULL OR v.`item_code` = '');

-- MariaDB can preserve the DECIMAL scale of @itm when it is added to the
-- ROW_NUMBER(), making LPAD receive `2.00` instead of `2`. Early runs of this
-- migration therefore produced ITM-2.00 / ITM-3.00. Normalise only that exact
-- malformed shape so this migration also repairs a server where it was
-- applied before the explicit UNSIGNED cast above was added.
UPDATE `machines`
   SET `item_code` = CONCAT(
         'ITM-', LPAD(CAST(SUBSTRING_INDEX(SUBSTRING(`item_code`, 5), '.', 1) AS UNSIGNED), 4, '0')
       )
 WHERE `item_code` REGEXP '^ITM-[0-9]+[.]00$';

UPDATE `vehicles`
   SET `item_code` = CONCAT(
         'ITM-', LPAD(CAST(SUBSTRING_INDEX(SUBSTRING(`item_code`, 5), '.', 1) AS UNSIGNED), 4, '0')
       )
 WHERE `item_code` REGEXP '^ITM-[0-9]+[.]00$';
