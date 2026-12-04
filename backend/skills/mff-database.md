---
name: mff-database
description: How to read MFF's MariaDB with db_query_mariadb (read-only, last resort) - which database is production, how to find tables and columns before a SELECT, correct information_schema syntax, small queries, what to do on an error.
groups: General
when: The answer needs a fact that only a database holds, after the matching skill, the module's own tools and the MFF docs could not give it; or the person asks about MFF's tables or data directly.
examples:
  - Which tables does the cryoem module have?
  - How many bookings were made last month?
  - What columns does setup_users have?
---
# Reading MFF's database (read-only, last resort)

## First, something else
The database comes last. Before it: a skill that matches (read it), the module's own tools (they apply the person's rights
and know the data), then the MFF docs (search_docs). Use the database only for facts none of these give, and say so.
Never use it to find what a module tool gives (for example cryoSPARC projects and jobs: cryosparc_projects, cryosparc_jobs).

## Which database
- Production, real data: `MFF_core` (core: users, groups, roles, settings, files...), `mff_module_<id>` (one per module, e.g. `mff_module_cryoem`).
- Development: names ending in `_dev`, and any other database staff call development or test. Never use them to answer about real data.
- Databases of older systems: reference only, for history.
- Table names carry their module's prefix (`cryoem_`, `slurm_`, `ai_`...); core's are `core_` and `setup_`.
The table map (reference file table-map.md) says what the main tables hold.

## Find before you guess
1. Tables of one database: `SHOW TABLES FROM mff_module_cryoem`
   or `SELECT TABLE_NAME, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'mff_module_cryoem'`.
   Correct: `information_schema.TABLES` with `TABLE_SCHEMA = '<db>'`. Wrong: `<db>.INFORMATION_SCHEMA.TABLES` (a syntax error).
2. Columns: `DESCRIBE mff_module_cryoem.cryoem_cs_exports` BEFORE any SELECT on that table. Never assume a column name
   (an "unknown column" error means you guessed: DESCRIBE the table).
3. Then the SELECT, with the database name before each table (`db.table`).

## Small queries
- Always `LIMIT` (20 unless more are needed; the tool returns at most 200 rows).
- Only the columns needed, never `SELECT *` on a wide table. Counts with `COUNT(*)`, not by fetching rows.
- JSON columns: `JSON_EXTRACT(col, '$.key')` (or `col->>'$.key'`).
- Dates come back as stored; write them day month year in the answer.

## Errors
On an error, read the message, fix the query once. After two failed queries, stop: tell the person what you tried
and what is missing (a table, a column, a grant). Do not try a third guess.

## Privacy
- Never select password, hash, token, secret, key or recovery columns, even if the account can read them.
- Show personal data (names, e-mails) only when the person may see it; answer about other people's projects only to staff.
- Never paste long raw result tables: summarise, and give the query you used.
