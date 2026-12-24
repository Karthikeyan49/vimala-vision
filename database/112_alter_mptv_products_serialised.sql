-- MP TV: mark which sales items are tracked one unit at a time — req.md §6.7/§6.8.
--
-- Receiving a purchase has to put the goods somewhere, and where depends on the
-- item. A set-top box or a modem becomes a row in `machines` with a compulsory
-- Make and Serial No (§6.7), because it is later issued to one customer and
-- carries its own expiry and maintenance. A drum of coaxial cable or a box of
-- remotes has no serial worth recording and is only ever a quantity, so it moves
-- `products.stock_qty`.
--
-- Without this flag the receiving step would have to guess from the category
-- name, which breaks the first time somebody adds a category.

SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products'
      AND COLUMN_NAME = 'is_serialised') = 0,
  'ALTER TABLE `products`
     ADD COLUMN `is_serialised` TINYINT(1) NOT NULL DEFAULT 0
       COMMENT ''1 = received as machines with serial numbers, 0 = received as stock quantity''',
  'SELECT "products.is_serialised already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Seed the flag from what the existing catalogue plainly is. Anything added
-- later is set on the Sales Item form.
--
-- The accessories exclusion is not fussiness: "Set-top Box Remote" matches a
-- naive '%Set-top%' and a remote has no serial number worth chasing. Name
-- matching is a starting point, not a rule — the form is the source of truth.
UPDATE `products`
   SET `is_serialised` = 1
 WHERE `is_serialised` = 0
   AND (`category` LIKE '%Set-top%' OR `category` LIKE '%Modem%'
        OR `name` LIKE '%Set-top%' OR `name` LIKE '%Modem%')
   AND `name`     NOT LIKE '%Remote%'
   AND `name`     NOT LIKE '%Cable%'
   AND `category` NOT LIKE '%Others%';
