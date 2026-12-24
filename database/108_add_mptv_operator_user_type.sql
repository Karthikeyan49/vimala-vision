-- MP TV: add 'operator' to users.user_type so an Operator can log in to their
-- own portal with their own JWT guard (req.md §5.2).
-- Run AFTER auth_tables.sql and add_employee_user_type.sql

ALTER TABLE `users`
  MODIFY COLUMN `user_type` enum('customer','dealer','admin','employee','operator')
  NOT NULL DEFAULT 'customer';
