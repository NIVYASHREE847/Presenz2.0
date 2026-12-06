# Host Presenz free on Render + Turso (no card)

Presenz runs on Render's free plan at a permanent link like `https://presenz.onrender.com/app/`. Your laptop can be off.

**Why two services?** Render's free disk is wiped on every restart, so the database is kept in **Turso**, a free hosted SQLite database. At start-up, Presenz copies the database from Turso. After that, every change is sent back to Turso straight away. If Turso cannot be reached for a moment, the changes wait and are sent again.

**Limits of the free plans:**
- **Sleep:** Render's free plan sleeps after 15 minutes with no visitors, and waking up takes about a minute. A free "pinger" (step 5) visits the site every 10 minutes so it never sleeps. 750 free hours a month is enough for one service running all month.
- **Restarts:** Render may restart the service at any time. This is safe: all data is in Turso.
- **No shell:** the free plan has no command line. To reset a forgotten password, run the tool on the laptop with the Turso settings (step 7).

---

## 1. Put the code on GitHub

Render deploys from a GitHub repository. Commit and push this project, including `render.yaml`, `server/cloud.js`, `server/src/replica.js` and `server/package-lock.json`. `server/.env` and `server/data/` are ignored, so they are never uploaded.

## 2. Turso: create the database

1. Go to https://turso.tech and sign up with GitHub (no card).
2. **Create database:** name `presenz`. For the location, choose the one closest to Singapore or India (for example AWS Mumbai `ap-south-1`, or Singapore).
3. Open the database and copy its **URL**, which starts with `libsql://`.
4. Click **Create token** (read and write, no expiry) and copy the token. Keep it secret.

## 3. Render: create the service

1. Go to https://render.com and sign up with GitHub (no card).
2. Click **New › Blueprint**, then choose your GitHub repository. Render reads `render.yaml`.
3. Render asks for 3 values:
   - `TURSO_DATABASE_URL`: the `libsql://...` URL from step 2
   - `TURSO_AUTH_TOKEN`: the token from step 2
   - `FACULTY_SIGNUP_CODE`: your private faculty code
4. Click **Apply**. The first build takes a few minutes.
5. When it shows **Live**, open `https://<your-service>.onrender.com/app/`.

`JWT_SECRET`, `QR_SECRET` and `FACE_KEY` are made by Render once. **Never change or delete them.** Changing `FACE_KEY` makes every saved face unreadable. Changing the other two logs everyone out.

## 4. Settings

Go to **Render › presenz › Environment**. Changing a value restarts the service. Nothing is lost.
- **Attendance window:** `WINDOW_START` / `WINDOW_END` (00:00–24:00 = all day; for real use 07:20 / 08:05)
- **Faculty signup code:** `FACULTY_SIGNUP_CODE`
- **iPhone / web check-in when a classroom has the Wi-Fi check on:** `ALLOW_NO_WIFI`

## 5. Keep it awake (free pinger)

1. Go to https://cron-job.org and create a free account.
2. Click **Create cronjob**:
   - **URL:** `https://<your-service>.onrender.com/api/health`
   - **Schedule:** every 10 minutes
3. Save it.

## 6. Updates

Push to GitHub. Render rebuilds and restarts by itself, and the data stays in Turso.

## 7. Forgotten passwords

- **Student:** a faculty member opens **Students** and taps **Reset password** on that student. The app shows a new password to tell the student.
- **Faculty, or setting a faculty member's section:** run this on the laptop, in PowerShell, in the `server` folder (run `npm install` there once first):

```powershell
$env:TURSO_DATABASE_URL = "libsql://..."; $env:TURSO_AUTH_TOKEN = "..."
node tools/cloud-run.js reset-password.js faculty@cit.edu NewPass123
node tools/cloud-run.js set-faculty-section.js faculty@cit.edu L
```

This writes the change to Turso. Then, on Render, click **Manual Deploy › Restart service** so the server reads it.

## 8. Check that the copy is healthy

Open `https://<your-service>.onrender.com/api/health`. `"cloudCopy":{"waiting":0}` means every change has reached Turso. In Render's **Logs**, `Database copied from Turso: N rows` appears at each start.
