# Smart Attendance – Backend API

Node.js REST API + SQLite database for the Multi-Factor Mobile Attendance Management System.
**No `npm install` needed** – it uses only features built into Node.js 22.13+ (HTTP server, SQLite, crypto).

## Run

```bash
cd server
cp .env.example .env        # Windows: copy .env.example .env
npm start
```

Health check: open `http://localhost:4000/api/health` in a browser.
Automated test (138 checks, uses temporary databases): `npm test`

## What the server enforces

| Rule | Where |
|---|---|
| Attendance only between `WINDOW_START` and `WINDOW_END` (default 07:20–08:05, Asia/Kolkata), using the **server clock** | `presenceChecks()` in `server.js` |
| Only **one** attendance per student per day | `UNIQUE(student_id, date)` in the `attendance` table + check before insert |
| Dynamic QR, HMAC‑SHA256 signed, new code every 15 s (current + 1 previous window accepted) | `src/security.js` → `makeQrToken / checkQrToken` |
| Wi‑Fi BSSID must be one of the classroom's registered access points (only when the classroom's Wi‑Fi check is on) | `presenceChecks()` step 4 |
| GPS inside classroom radius, accuracy limit, mock location rejected | `presenceChecks()` step 5 |
| Face embedding must match the enrolled template (cosine ≥ `FACE_MATCH_THRESHOLD`) | `/api/student/attendance` |
| Same phone used for a second student on the same day, or a phone another student logged in or checked in on in the last 30 days → **FLAGGED** for faculty review | `/api/student/attendance` step 7, `device_uses` table |
| One face, one account: a face already enrolled on another account is refused | `sameFace()` |
| Approved **OD** (on duty) counts as attended on class days without a check-in | `attendanceSummary()` |
| Attendance marked by hand is recorded with the faculty member's name; only those marks can be undone | `/api/faculty/attendance/manual` |
| Face templates stored encrypted (AES‑256‑GCM), never photos | `encryptEmbedding()` |
| Passwords hashed with scrypt; login token (JWT HS256) valid 365 days | `src/security.js` |

## API

| Method & path | Who | Purpose |
|---|---|---|
| `GET /api/health` | anyone | server status + attendance window |
| `POST /api/auth/signup/student` | student | name, registerNo, department, section, password, faceEmbeddings[] |
| `POST /api/auth/signup/faculty` | faculty | name, email, department, password, facultyCode |
| `POST /api/auth/login` | both | role, loginId, password |
| `GET /api/me` | both | current user |
| `GET /api/student/dashboard` | student | today status, %, history |
| `POST /api/student/precheck` | student | QR + Wi‑Fi + GPS → 120 s check-in ticket |
| `POST /api/student/attendance` | student | ticket + Wi‑Fi + GPS + face → PRESENT / FLAGGED / REJECTED |
| `POST /api/student/face` | student | re-enrol face after faculty reset |
| `GET/POST /api/student/od`, `DELETE /api/student/od/:id` | student | ask for OD (from, to, place, purpose), see or cancel requests |
| `GET /api/faculty/dashboard` | faculty | window, today's sessions, counts |
| `GET/POST/PUT/DELETE /api/faculty/classrooms` | faculty | classroom geofence + Wi‑Fi APs |
| `POST /api/faculty/sessions` | faculty | start today's session (window must be open) |
| `GET /api/faculty/sessions/:id/qr` | faculty | current signed QR token |
| `GET /api/faculty/sessions/:id/live` | faculty | students checked in |
| `POST /api/faculty/sessions/:id/end` | faculty | end session |
| `GET /api/faculty/attendance?date=&section=` | faculty | present / on duty / absent / flagged lists |
| `POST /api/faculty/attendance/manual`, `DELETE /api/faculty/attendance/:id` | faculty | mark a student present by hand (studentId, date, note), undo it |
| `GET /api/faculty/od`, `POST /api/faculty/od/:id` | faculty | OD requests; approve or reject |
| `POST /api/faculty/od` | faculty | give OD to students (registerNos, from, to, place, purpose) |
| `GET /api/faculty/flags`, `POST /api/faculty/flags/:id` | faculty | review flagged check-ins |
| `GET /api/faculty/students?section=` | faculty | students with attendance % |
| `POST /api/faculty/students/:id/reset-face` | faculty | force face re-enrolment |
| `POST /api/faculty/students/:id/reset-password` | faculty | new password for a student who forgot it (shown once to the faculty) |
| `GET /api/faculty/export?from=&to=&section=` | faculty | **Excel (.xlsx) download**: Summary, Day-wise, Check-ins, Sessions, On duty |

## Files

```
server/
├── server.js          routes + attendance rules + Excel report
├── src/config.js      reads .env, creates secrets on first run
├── src/db.js          SQLite schema (data/attendance.db)
├── src/security.js    passwords, JWT, dynamic QR, ticket, face encryption/matching, distance
├── src/time.js        server-clock time window (time zone aware)
├── src/xlsx.js        dependency-free Excel writer
└── test/e2e.js        end-to-end test of every rule
```

Hosting free on Render + Turso: see `../deploy/render/HOSTING-RENDER.md` (`npm run start:cloud`; `E2E_CLOUD=1 npm test` checks the Turso copy).

Back up `data/` (database + secrets). Deleting `data/secrets.json` logs everyone out and makes stored face templates unreadable.
