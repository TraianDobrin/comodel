# Schema Board

Design a database schema together in real time (tables, columns, PK/FK, links), synced over WebSockets.

## Run locally
    npm install
    npm start

Open http://localhost:3000. Locally the board is saved to `schema.json`.
The first time there's no saved board, it starts from `seed-schema.json` (the Tadah schema).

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
| `BOARD_ID` | Which row of `boards` to use (default `main`). |
| `DATA_FILE` | Local save file (default `schema.json`). |
| `PORT` | Set by Render automatically. |

## Same Wi-Fi / tunnel (without deploying)
- Same network: open the `http://192.168.x.x:3000` address the terminal prints.
- Other network: `ngrok http 3000` and share the https link.
