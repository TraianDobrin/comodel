# Comodel

Live at **https://comodel.app**. Design a database schema together in real time (tables, columns, PK/FK, links), synced over WebSockets.

## Accounts
- Sign in with email and password (Supabase Auth) at `/login`; create an account there too. Forgot password sends a reset link.
- Everyone must sign in to open canvases or use the API.
- **Continue with Google** appears on the sign-in page once Google is turned on in Supabase
  (Authentication -> Sign In / Providers -> Google, with a Client ID and secret from Google Cloud). New Google accounts
  get their Google name and photo link on their profile; an existing account with the same email gets Google added to it.

## Who can open a canvas
Each canvas has its own people, each with a role:

| Role | Can |
|---|---|
| View | see the canvas live; can't change anything |
| Edit | change tables, columns and links |
| Admin | also rename, share (add people, change roles, approve requests) and delete the canvas |

- Whoever creates a canvas is its admin. A canvas always keeps at least one admin.
- **General access** (in **Share**, like Google Docs): *Restricted* (only people added) or *Anyone with the link*,
  who can then **view** or **edit** (never admin), **without signing in**: they join as "Guest". People added keep
  their own role if it's higher. Link visitors aren't added to the people list, and switching back to Restricted
  closes the canvas for them right away (guests then see "Sign in to open this canvas"). Every other page still
  needs sign-in. Stored on the canvas itself (`link` in the `boards` row), so no extra table.
- People who aren't on a canvas can't see it: it's not in their list, and its link shows "You don't have access"
  with a **Request access** button. Admins see requests under **Share** and approve them with a role (or deny).
- **Invite people** (Share): type a name or email. Suggestions are only people you already share a canvas with
  (never a search of all accounts, so nobody can find out who has an account); picking one gives access right away.
  Any other email (paste several at once, separated by commas) becomes an invite that turns into access when that
  person signs in or signs up with it. The lookup is the private database function in `supabase-collaborators.sql`.
- Stored in Supabase tables `canvas_members`, `canvas_invites`, `canvas_requests` (only the server can read them);
  locally in `boards/access.json`. The server checks the role for every change, not just the screen.
- Each account has a profile (`profiles` table, created automatically on sign-up, see `supabase-profiles.sql`):
  display name and color, editable from the round account button in the top bar. People on a canvas show as colored initials.
- Turned on by `SUPABASE_URL` + `SUPABASE_PUBLISHABLE_KEY`. Without them (e.g. plain local runs) there's no sign-in.
- Supabase settings: Authentication -> URL Configuration -> Site URL = the app's address, and add
  `https://<app>/**` and `http://localhost:3000/**` to Redirect URLs (used by confirmation and reset emails).

## Canvases
- **`/boards`** lists every canvas and has **New canvas**. Each canvas has its own link, `/b/<id>`, and its own live room.
- The site's address (`/`) is the landing page (`public/landing.html`): what Comodel is, with Create account / Sign in.
  Signed-in visitors go straight on to `/boards`. `robots.txt` and `sitemap.xml` list only the landing page for search engines;
  `og.png` is the preview image when the link is shared. The first canvas is at `/b/main`; it's an ordinary canvas like any other. Click a canvas's name at the top to rename it.
- Saved as one row per canvas in the Supabase `boards` table (locally: `schema.json` for the main canvas, `boards/<id>.json` for others).
- A wrong `/b/...` link shows "This canvas doesn't exist" instead of creating one.
- **Delete** a canvas from `/boards` (it asks to confirm; it can't be undone). Anyone who has it open is told it was deleted.
  Signed-in visitors can still see the landing page at `/?home`.

## Try it without an account (`/try`)
- **Try it, no account** on the landing page opens a *draft*: a real canvas saved on the server, opened only by the
  browser that made it (it holds a secret key in localStorage; the server stores only a hash). One draft per browser:
  `/try` reopens it.
- A bar on the canvas says it's not saved to an account and the date it will be deleted: **30 days after its last
  change** (a clean-up runs at start and every 6 hours). Drafts can't be shared and have no comments or versions.
- **Create account** / **Sign in** from that bar (or signing in later on the same browser) turns the draft into a normal
  canvas you're admin of; it appears on `/boards`.
- Limits: 10 new drafts an hour per address, 300 tables per draft.

## Site stats (/stats)
Only site admins (Supabase table `site_admins`; just the owner) can open `/stats` (also linked from Canvases).
It shows visitors today / 7 days / 30 days, page views, accounts, people active on canvases, a 30-day chart,
and tables of people and canvases. Counted by the server (ad blockers can't hide visits): each browser gets an
anonymous `sbv` cookie, no IP addresses are stored, obvious bots are skipped. Data: `site_events` (see
`supabase-stats.sql`); locally `boards/events.jsonl`.

## Visitor counts (GoatCounter)
Visits are counted with [GoatCounter](https://www.goatcounter.com) (no cookies, no personal data).
Set `GOATCOUNTER_CODE` in Render to your GoatCounter name (e.g. `schemaboard` for `schemaboard.goatcounter.com`)
and the stats appear in your GoatCounter dashboard. Canvas links are counted as `/canvas`, so canvas ids
aren't sent. Without the setting, nothing is counted. Who has an account: Supabase -> Authentication -> Users.

## Logo
The logo (two overlapping blocks; the shared corner is the part people share) is in `public/logo/` in light and dark
versions; page headers show the one that fits the theme in use (`theme.js`). `favicon.svg` follows the browser's
light/dark mode; `favicon-32.png`, `apple-touch-icon.png` (iPhone home screen) and `icon-192/512.png` are PNG versions.

## Themes
The palette button in the top bar (board, Canvases, login) picks a theme: System, Light, Dark, Blueprint, Forest,
Lavender or High contrast. It's remembered per browser (`public/theme.js` holds the colors).

## Using the board
- **Zoom:** mouse wheel or the − / + / Fit buttons. **Pan:** drag empty space (or right-drag anywhere). The canvas grows in every direction.
- **Primary key:** the bar under a table's name shows its key; click **Edit** and tick one column, or several for a composite key.
- **Nullable / not null:** columns can be empty (NULL) by default. Click **NN** on a row to make it required
  (NOT NULL). Primary key columns (every column of a composite key too) are always NOT NULL and have no NN.
  A foreign key that can be empty makes the relationship optional: a circle and "0..1" at the parent end.
- **Relationships:** set a column to **FK** and pick the column it points to. Lines are drawn from the FKs, with crow's-foot ends (bar = one, fork = many). Hover a line to see which columns it joins.
- **Canvas tools:** the button at the bottom left opens a panel with Add table, Link tables and Tidy up (remembered open/closed).
- **Tidy up:** rearranges the tables so lines cross as little as possible (tables a table points to go to its left,
  each column ordered by its connections). Moves the tables for everyone; the toast shows crossings before → after.
- **Undo / redo:** Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z; Cmd on Mac) for your own changes. A Tidy up, deleting a table
  with its columns, or applying code is one step. While typing in a field they undo the text as usual.
- **Who is here:** colored circles (or Google photos) in the top bar; click them for the list with roles. Other people's
  cursors show on the canvas with their names, a table someone is typing in gets their color and "… is editing", and a
  circle lights up for a few seconds when that person changes something. Nothing of this is saved.
- **Profile:** the round button at the top right: photo, name, color, how you sign in, change or add a password.
- **Code:** the **Code** button opens the schema as text. Edit it and press **Apply** (Ctrl+Enter):

      memories {
        user_id uuid pk > pop_participants.user_id
        pop_id uuid pk > pop_participants.pop_id
        photo_path text
      }

  `pk` marks key columns, `not null` a column that must always have a value, `> table.column` makes a foreign key. Tables and columns are matched by name, so
  positions are kept; renaming a table in the code replaces it (it moves to the right of the board).

## Import and export
- **Export** (top bar): the canvas as **SQL** (CREATE TABLE), **DBML** (dbdiagram.io) or **Comodel code**; Copy or Download.
- **Export → Image**: the diagram as **PNG** (2× for sharp screens, capped at 8000 px) or **SVG**, in **Light** colors or the
  **current theme**. Drawn from the canvas as it is (same places, lines, colors), without the edit buttons, in plain system
  fonts so it looks the same everywhere; a small "Made with Comodel" line sits in the corner. **Copy image** puts a PNG on
  the clipboard for pasting into docs and chats.
- **Table colors**: the palette button in a table's header (on hover) picks one of 9 colors, or none. Saved on the table
  (`entities[id].color`, a name like `blue`), live for everyone, and kept in image exports.
- **Import** (top bar, editors and admins): paste or choose a file in **SQL** (Postgres, MySQL, SQLite, SQL Server, including
  pg_dump output with ALTER TABLE ... ADD FOREIGN KEY), **DBML** or **Comodel code**; the format is detected. A preview shows
  what will be added, updated or removed, and anything that couldn't be carried over (unknown types become varchar,
  many-to-many refs need a table in between). **Add to this canvas** keeps other tables (foreign keys may point at them);
  **Replace this canvas** removes tables that aren't in the import. It's one Ctrl+Z step, and everyone sees it live.
- Converters: `public/formats.js`; schema rules shared by the browser and the server: `public/schema-code.js`.

## Comments and notes
- **Comments** (Google Docs style): a quiet count badge on a table's corner shows open discussions; hover a table and
  click the speech bubble in its header, or use **Comments** in the top bar. Threads are on a table or one of its
  columns, with replies, **Resolve** (a new reply reopens), and **@mentions** of people on the canvas (a dot on
  Comments when someone mentions you). Anyone signed in who can open the canvas can comment, viewers too; you edit and
  delete your own (admins can delete any); editors and the author can resolve. The panel never redraws under you while
  you type ("New activity · Show"). Stored with the canvas (`comments`), not in versions.
- **Notes**: a short note on a table (shown as a grey line under its name) and on columns (dotted name; hover for it),
  edited in the Comments panel by editors. Exported as `COMMENT ON` in SQL and `Note` / `note:` in DBML.

## Column types
- Grouped in the type list: **Numbers** int, smallint, bigint, serial, bigserial (auto-increment), decimal, real, float ·
  **Text** varchar, char, text · **Date and time** date, time, timestamp, timestamptz, interval · **Other** boolean, uuid,
  json, jsonb, blob (BYTEA), inet, geography.
- **Custom…** takes any other type written as one word: `citext`, `varchar(100)`, `numeric(12,2)`, `text[]`, an enum's name.
  It goes to SQL as written, so your database must know it. Works in the Code panel too (`email citext not null`).
- A foreign key copies its target's type, but a serial id is pointed at with a plain int.
- Import keeps sizes that differ from Comodel's (varchar(100) stays varchar(100)) and keeps unknown one-word types
  (hstore, an enum) as custom types. Migrations turn an existing column into auto-increment with an identity column
  (serial only exists when a column is made).

## Defaults, unique, on delete, indexes, enums
- **Column details** (the `⋯` that appears on a column on hover): a **default value** (a number, true/false, text,
  or a function like `now()` / `gen_random_uuid()`), **unique**, and for a foreign key **what happens on delete**
  (cascade, set null, restrict, set default; none = the database's default). What's set shows in a small line under
  the column (`= now() · unique · on delete cascade`); click it to change. Saved on the column as `default`, `unique`,
  `onDelete`.
- **Indexes**: **+ index** at the bottom of a table; tick columns in the order queries use them, optionally unique and
  named (default name: PostgreSQL's own, `table_col_idx`). Listed at the bottom of the table; click one to edit or
  delete it. Saved on the table as `indexes: [{ name, unique, cols: [column ids] }]`, so renaming a column keeps them.
- **Enum types**: in a column's type list, **New enum… / Enum types…** opens a dialog to add, rename (columns follow)
  and edit them. Kept in the canvas's `enums` collection (`{ name, values }`), live for everyone, and in versions.
- **Comodel code**: `enum status (todo, doing, done)` above the tables; in a column `unique`, `default 'x'`,
  `> table.column on delete cascade`; in a table `index (a, b)` / `unique index name (a)`.
- **SQL**: `CREATE TYPE … AS ENUM` first, `DEFAULT` and `UNIQUE` in the tables, `ON DELETE` on the foreign keys,
  `CREATE [UNIQUE] INDEX` at the end. A default is written as an expression only when it clearly is one (number,
  'text', true/false/null, CURRENT_TIMESTAMP, a function call, (…), or any of these ::cast) and nothing in it could
  end the statement; anything else is quoted as text, so a default typed by a collaborator can't add SQL to your export.
- **Migrations** handle all of it: defaults set/dropped (dropped and set again around a type change), unique
  constraints, ON DELETE changes (the foreign key is replaced), indexes added/changed/dropped, new enums, new enum values
  (`ALTER TYPE … ADD VALUE … BEFORE …`); removing or renaming an enum value can't be done by PostgreSQL in place, so the
  migration explains the manual steps instead.
- **Import** reads them from SQL (pg_dump: `DEFAULT … ::type`, `ALTER … SET DEFAULT nextval(…)` → serial,
  `CREATE TYPE … AS ENUM`, `CREATE [UNIQUE] INDEX`, `UNIQUE (…)`, `ON DELETE`; MySQL: `AUTO_INCREMENT` → serial,
  inline `ENUM('a','b')` → an enum type, `KEY` / `UNIQUE KEY`) and DBML (`Enum`, `default:`, `unique`, `increment`,
  `indexes { }`, `Ref … [delete: cascade]`). Indexes on expressions (`lower(email)`) are skipped with a note.
- Checked on PostgreSQL 16 (PGlite): exports run and behave (defaults fill in, unique rejects duplicates, cascade
  deletes), and every migration ends exactly like a fresh build.

## SQL details (PostgreSQL)
- Export SQL creates every table first and adds the foreign keys afterwards (like pg_dump), so table order and tables
  that point at each other never matter. Columns that point at another table's whole composite key are one foreign key.
- Reserved words (`order`, `user`, …) are quoted; `blob` is BYTEA; `geography` adds `CREATE EXTENSION IF NOT EXISTS postgis`.
- A foreign key to a column that isn't its table's key gets the UNIQUE constraint PostgreSQL needs there. A foreign key
  between mismatched types (int -> uuid) is left out with a comment instead of failing the whole script.
- Migrations drop the foreign keys in the way of a change (removed or changed tables, columns, keys) first and add
  back the ones that still exist; a type PostgreSQL can't convert (uuid -> bigint) is emptied, with a warning.
- Checked on a real PostgreSQL 16 (PGlite): the Tadah schema, migrations both ways, and that a migrated database ends
  up exactly like one built fresh.

## Versions and migrations
- **Versions** (top bar): save the canvas as a named version ("v1 MVP"): tables, columns, links and positions.
- **Compare** any version with the current canvas or another version: a list of changes and the **migration SQL**
  (PostgreSQL ALTER TABLE ..., in a safe order: keys dropped first, new tables before the foreign keys that use them,
  warnings where existing rows could get in the way). Copy or download it as .sql. A rename shows as removed + added.
- **Restore** a version: it first saves the current canvas as "Before restoring ...", then puts the version back, live
  for everyone. Viewers can list and compare; editors can save and restore; admins (or whoever saved it) can delete.
  Up to 50 versions per canvas. Stored in `canvas_versions` (supabase-versions.sql); locally `boards/versions.json`.

## AI assistants (MCP)
Comodel is an MCP server at **`https://comodel.app/mcp`**, so AI assistants (Claude Code, Cursor, Claude Desktop, and
other MCP clients) can read and change your canvases. The assistant acts as you, with your role on each canvas, and its
changes show live to everyone on the canvas.

**Set it up:** profile menu (round button, top right) -> **AI access (MCP)…** -> **Create token**. Copy the token (it's
shown once), then add Comodel to your assistant; the window shows the exact text for each one:

- **Claude Code:** `claude mcp add --transport http comodel https://comodel.app/mcp --header "Authorization: Bearer cm_..."`
- **Cursor** (`~/.cursor/mcp.json`):
  `{ "mcpServers": { "comodel": { "url": "https://comodel.app/mcp", "headers": { "Authorization": "Bearer cm_..." } } } }`
- **Claude Desktop** (Settings -> Developer -> Edit Config; needs Node.js):
  `{ "mcpServers": { "comodel": { "command": "npx", "args": ["-y", "mcp-remote", "https://comodel.app/mcp", "--header", "Authorization:${AUTH_HEADER}"], "env": { "AUTH_HEADER": "Bearer cm_..." } } } }`

**Tools**

| Tool | What it does |
|---|---|
| `list_canvases` | your canvases, with id and your role |
| `get_schema` | a canvas as Comodel code |
| `get_sql` | the CREATE TABLE SQL (same as the SQL button) |
| `update_schema` | change a canvas with Comodel code. `merge` (default): only the tables in the code are added/changed, the rest stay. `replace`: the code is the whole schema; missing tables are removed |
| `create_canvas` | a new canvas (you're its admin), optionally with code |

**How it works:** `mcp.js` (JSON-RPC over HTTP, "Streamable HTTP" without sessions; answers are plain JSON) and
`public/schema-code.js` (the Code panel's rules, shared with the browser). Tokens (`cm_...`) are random, stored only as SHA-256 hashes
(`supabase-tokens.sql`, server-only), at most 10 per person, 120 requests a minute each; a revoked token stops working
at once. A token can only be used for `/mcp`, never to manage tokens or anything else. Viewers' assistants can read but
not change. Sign-in with OAuth (for adding Comodel as a connector inside claude.ai) isn't there yet.

## Run locally
    npm install
    npm start

Open http://localhost:3000. Locally the board is saved to `schema.json`.
The first time there's no saved board, it starts from `seed-schema.json` (the Tadah schema).

## Tests
    npm test                 # everything (about 2 minutes)
    npm test -- formats      # only files whose name contains "formats"

`tests/` holds about 330 checks; nothing touches the real Supabase project. The server tests start an in-memory
fake of Supabase (Auth + the tables) and a real server against it; the SQL tests run on PostgreSQL 16 in memory
(PGlite, a dev dependency).
- `access` sharing, roles, invites, links, guests, who's here, AI access (MCP), versions, comments
- `account` deleting an account · `drafts` Try it without an account
- `formats`, `rich-formats` import and export (SQL from Postgres/MySQL/SQLite/SQL Server, DBML, Comodel code)
- `postgres`, `postgres-rich` Export SQL and migrations on a real PostgreSQL: they run, and a migrated database ends
  up exactly like a fresh build

GitHub runs them on every push (`.github/workflows/test.yml`; results under the repository's Actions tab).

## Deleting an account
Profile menu → **Delete account…** lists what will happen and asks you to type DELETE. Canvases only you are on are
deleted; on shared ones you're removed, and if you were the only admin the longest-standing member (editors first)
becomes admin. Your comments stay, signed "Deleted user"; your AI tokens stop at once. Last, the sign-in account is
deleted with Supabase's admin API (secret key), which also removes your profile and requests (on delete cascade).
`GET /api/me/delete` is the preview, `DELETE /api/me` with `{ "confirm": "delete" }` does it.

## Security notes
- Every table has row-level security on and no policies: only the server (secret key) reads and writes them.
- `supabase-security.sql`: the `rls_auto_enable` helper can't be called through the API.
- Supabase Auth → "Leaked password protection" (HaveIBeenPwned) is worth turning on where the plan allows it.

## Deploy to Render (free) with Supabase saving
Render's free servers lose their files on every restart, so the board is saved in Supabase instead.

1. **Supabase:** SQL Editor -> run `supabase-boards.sql` once.
   Then copy from Project Settings -> API: the **Project URL** and the **service_role** key.
   The service_role key is secret: only put it in Render, never in the code or the page.
2. **GitHub:** push this folder to a repo (`.gitignore` keeps `node_modules`, `.env` and local data out).
3. **Render:** New -> **Blueprint** -> pick the repo (it reads `render.yaml`).
   Fill in `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` when asked, then deploy.
4. Open the `https://schema-board-xxxx.onrender.com` link. The first visit loads the Tadah seed,
   which is then saved in the `boards` table (row `main`).

Free plan: the server sleeps after 15 minutes without visitors; the next visit takes 30-60 seconds to wake it.
Anyone with the link can edit the board, so share it only with your team.

## Settings (environment variables)
| Variable | What it does |
|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Save the board in Supabase (table `boards`). Without them, saves to `DATA_FILE`. |
| `SUPABASE_PUBLISHABLE_KEY` | Public key; turns on sign-in. |
| `GOATCOUNTER_CODE` | Your GoatCounter name; turns on visitor counting. |
| `CANONICAL_HOST` | The site's own domain (`comodel.app`); page visits to the old `*.onrender.com` address are redirected there. |
| `DEMO_CANVAS` | Optional: id of a canvas shared with anyone who has the link; the landing page then shows **See an example**. |
| `GOOGLE_CLIENT_ID` | The Google Web Client ID (same as in Supabase; public). The sign-in page then uses Google's own button, so Google's screen names comodel.app instead of the Supabase address. |
| `BOARD_ID` | Which row of `boards` to use (default `main`). |
| `DATA_FILE` | Local save file (default `schema.json`). |
| `PORT` | Set by Render automatically. |

## Same Wi-Fi / tunnel (without deploying)
- Same network: open the `http://192.168.x.x:3000` address the terminal prints.
- Other network: `ngrok http 3000` and share the https link.
