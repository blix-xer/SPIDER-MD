# Database configuration

SPIDER-MD supports three database backends through `DATABASE_URL`:

- **SQLite** (default): `./data/database.db`; no network database is required.
- **PostgreSQL**: use a PostgreSQL connection URI, for example `postgresql://USER:PASSWORD@HOST:5432/DATABASE`.
- **MongoDB**: use a MongoDB connection URI, for example `mongodb+srv://USER:PASSWORD@HOST/DATABASE`.

Set `DATABASE_URL` in the hosting provider's private environment configuration. Do not commit database credentials, connection strings, database files, or exports to Git.

## Compatibility and migration behavior

- If `DATABASE_URL` is not set, SPIDER-MD uses the existing local SQLite file.
- Existing JSON stores remain supported. The scheduled-message and message-filter stores continue writing their JSON files and mirror the same records into the selected database.
- On first access, an existing JSON store is imported into the database. The source JSON file is kept as a backup.
- If a database driver is unavailable or the database cannot be reached, startup falls back to the existing JSON compatibility mode rather than deleting or overwriting JSON data.
- Switching backends does not automatically copy a database's private records into another backend. Keep a backup and export/import the database before changing a live deployment's `DATABASE_URL`.

## Database records

The shared adapter prepares storage for application documents, personal records, scheduled records, and per-chat settings. Existing plugins remain registered; the adapter does not remove or rename plugin files.

SQLite requires a Node.js release that provides `node:sqlite` (Node 22.5+). On older Node versions, the bot retains JSON compatibility mode.
