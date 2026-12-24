# Database

`install.sql` is the only database file for a new install. It has the structure and a few starting settings.
It has no customer data and no login.

1. Make an empty MySQL or MariaDB database.
2. `mysql <database> < database/install.sql`
3. Fill in `.env` in the project root (copy `.env.example`).
4. Create the first admin: `php backend/cli/create_admin.php "Name" email@example.com 9876543210`

Later changes to the structure go in new numbered files next to `install.sql`, and into `install.sql` too.
