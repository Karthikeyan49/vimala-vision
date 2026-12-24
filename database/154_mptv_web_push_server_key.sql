-- MP TV: remember which VAPID key each push subscription was created with.
--
-- WHY
--
-- A browser push subscription is bound to ONE application server key. The
-- subscription a handset hands us was minted against whatever VAPID_PUBLIC_KEY
-- the API was serving at the time, and the push service will only accept a
-- delivery signed by that same key pair. So the moment VAPID_PUBLIC_KEY changes
-- — the first time it is set at all, or any later rotation — every row in this
-- table is already dead, and nothing in the schema said so.
--
-- What that looked like in practice: assignment pushes were attempted against
-- stale endpoints on every single assignment, the push service answered 403
-- (which is NOT a 404/410 and so was never pruned), and the technician was
-- never told. The row would sit there being retried forever.
--
-- Recording the key alongside the subscription lets delivery skip and delete a
-- row that provably cannot work, instead of paying an HTTPS round trip to be
-- told so. Rows written before this column existed are left NULL and are still
-- attempted — we genuinely do not know which key they carry, and a 404/410 from
-- the push service prunes them the way it always did.
--
-- VARCHAR(128): a P-256 public key is 65 raw bytes, 87 characters base64url.
--
-- Guarded and idempotent in the project's usual style: safe to re-run, and a
-- no-op if 138_mptv_web_push_subscriptions.sql has not been applied yet.

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'web_push_subscriptions') = 1
  AND
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'web_push_subscriptions'
      AND COLUMN_NAME = 'server_key') = 0,
  'ALTER TABLE `web_push_subscriptions`
     ADD COLUMN `server_key` VARCHAR(128) NULL DEFAULT NULL
       COMMENT ''base64url VAPID public key this subscription was created against''
       AFTER `auth_secret`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
