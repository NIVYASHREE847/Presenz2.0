# Project brief: Presenz / Smart Attendance (for preparing presentation content)

You are going to help prepare the content for a presentation about a student project. This document gives you every fact about the project. Use only these facts. Where a fact is missing (team member names, guide name, college name, register numbers, dates of review), leave a clear placeholder such as [Team member names] instead of inventing it. Do not claim results, accuracy percentages or user numbers that are not written here.

---

## 1. One-line summary

Presenz (also called Smart Attendance) is a multi-factor, proxy-proof attendance system for colleges. A student is marked present only when the server confirms all of these at the same moment: the correct time window, a live QR code shown by the faculty, the student's GPS position inside the classroom area, the student's own face (with a liveness check), and, optionally, the classroom Wi-Fi access point. It runs as a web app (any phone or computer, including iPhone), an Android app, and an optional iPhone app shell, all talking to one Node.js server with an SQLite database.

Full academic title used in the guide: "Multi-Factor Mobile Attendance Management System for Proxy Prevention".

## 2. Problem being solved

- Manual roll call wastes class time, and paper or simple digital registers allow proxy attendance: a friend answers or signs for an absent student.
- Simple QR attendance is easy to cheat: a photo of the QR code can be shared on WhatsApp, and students outside the room can scan it.
- Single-factor systems (only QR, only GPS, only face) each have a known bypass. Combining several independent factors, checked on the server, makes proxy attendance very hard.
- Faculty also need clean reports: who was present, when, where, who ran the session, and who was on duty (OD) elsewhere.

## 3. Objectives

1. Mark attendance in seconds, without roll call.
2. Prevent proxy attendance with several independent checks (time, dynamic QR, location, face + liveness, device, optional Wi-Fi).
3. Make the server the only authority: the phone collects evidence, the server decides and writes attendance. A modified app cannot write attendance directly.
4. Work on the phones students actually have: Android, iPhone and any browser.
5. Give faculty live monitoring, review of doubtful check-ins, manual correction, OD (on-duty) management and a detailed Excel report.
6. Protect personal data: no face photos are stored; passwords and face data are protected with strong cryptography.

## 4. Users and roles

- **Student:** signs up with name, register number, department, section and password, then enrols their face. Marks attendance, sees their percentage and history, requests OD.
- **Faculty:** signs up with name, email, department, password and a private faculty signup code (set by the institution). A faculty member can be tied to one section (sees only that class) or handle ALL sections. Faculty set up classrooms, run sessions, review flagged check-ins, mark attendance by hand, manage OD, see student percentages and export Excel.
- Colour themes: student screens are blue, faculty screens are green. The web app also has a dark theme.

## 5. How attendance is marked (end-to-end flow)

**Faculty side (start of class)**
1. The faculty member opens the app and taps Start attendance session.
2. They choose the classroom and section. They can use the classroom's saved area, or set today's class area on the spot (their phone's current GPS, or a place pasted from Google Maps).
3. The app records where the faculty member's phone was when the session started (if location permission is given). This goes into the report.
4. A QR code appears on the faculty screen. It changes every 15 seconds. The screen stays awake; there is a Full screen button for projecting it.
5. A live list shows students as they check in.

**Student side**
1. The student taps Mark attendance (enabled only inside the time window and only if their face is enrolled).
2. The phone gets a fresh high-accuracy GPS fix.
3. The student scans the QR code on the faculty screen.
4. **Server pre-check:** the server verifies time, QR, section, Wi-Fi (if required) and location, and returns a check-in ticket valid for 120 seconds, bound to that student and session.
5. **Face + liveness step:** the front camera opens. The student must blink and turn their head (random order), then look straight. The app computes a face embedding (a list of 192 numbers) on the phone.
6. **Final check:** the server re-verifies everything with the ticket, compares the face with the enrolled template, checks the device, and records the result.
7. The result is shown: **PRESENT** (with a small confetti animation), **FLAGGED** (sent for faculty review; the page updates by itself when the faculty decides), or **REJECTED** (with the exact reason).

## 6. The security checks, in the order the server applies them

1. **Time window (server clock):** attendance and session start are allowed only between 07:20 and 08:05, Asia/Kolkata time, by default (configurable). The phone's clock is never trusted.
2. **One attendance per student per day:** enforced by the database itself (UNIQUE constraint on student + date) and checked before insert.
3. **Dynamic QR code:** the server signs session id + classroom id + the current 15-second time slot with HMAC-SHA256. Only the current and the previous slot are accepted, so a QR photo shared on WhatsApp expires within about 15–30 seconds. Forged or edited codes fail the signature check. The session must be today's and still running.
4. **Section check:** a session for section L accepts only section L students (or everyone if the session is for ALL).
5. **Wi-Fi access point (optional, per classroom):** off by default because many college Wi-Fi networks are weak. When the faculty turns Check Wi-Fi on for a classroom, the phone's connected access point (BSSID) must be in that classroom's registered list. Browsers (including iPhone) cannot read the BSSID; for Wi-Fi-checked classrooms such web check-ins are accepted only if the server allows it, and then always go to faculty review.
6. **GPS geofence:** the position must be inside the classroom area, which can be a circle (centre + radius) or a shape drawn on a map (polygon). The reported GPS accuracy must be within the classroom's limit. Fake (mock) GPS is rejected on Android. Because phone GPS can be off by a few metres, the server allows the phone's reported accuracy as slack, up to a maximum of 25 m. Error messages tell the student how far away they are.
7. **Liveness:** blink + head turn in random order; a face that suddenly jumps (possible photo swap) or a second face in view restarts the check.
8. **Face match:** the embedding is compared with the student's enrolled template by cosine similarity; the default threshold is 0.60. Below that the check-in is rejected and the score is shown.
9. **Single-device monitoring:** the server remembers which phones each student account has used (signup, login, check-in). If the phone was used by another student in the last 30 days, or for another student's attendance today, the check-in is FLAGGED for faculty review (the typical proxy pattern: one student marking for a friend on their own phone). The faculty Students page labels such accounts "Shared phone".
10. **One face, one account:** a face that is already enrolled on another account is refused at signup and at face re-enrolment. If two old accounts share a face, their check-ins are FLAGGED and the faculty Students page marks them "Same face".

Every attempt, accepted or rejected, is logged with the reason and the reported location, so a disputed "you are far away" can be looked into later.

## 7. Feature list

**Student**
- Sign up, face enrolment (3 face samples averaged into one template), one-time login (stays logged in for up to 365 days).
- Dashboard: today's status, the time window and server time, attendance ring with percentage, "On track" or "Below 75%" label.
- Mark attendance (QR + GPS + face + liveness).
- Recent days: each day shows "At academics: classroom · time" or "At OD: place".
- On duty (OD) requests: from/to dates, place, purpose; can cancel while waiting. Home page shows "On duty today: place".
- Live update: a flagged check-in updates by itself when the faculty approves or rejects it.

**Faculty**
- Dashboard tiles with counts (present today, waiting for review, OD requests waiting, on duty today).
- Classrooms: name, area on a map (Leaflet + OpenStreetMap; circle or drawn shape), GPS accuracy limit, optional Wi-Fi check with access point list.
- Start session: saved area or today's area (own GPS or Google Maps link); live 15-second QR; live check-in list; end session.
- Attendance records by date and section with five tabs: All, Present, OD, Absent, Review.
- Review flagged check-ins: approve or reject, with the evidence (distance, face score, reason).
- Mark present by hand (for example when a student's phone fails), with a note; recorded with the faculty member's name; can be undone. A student's own check-in can never be deleted.
- OD management: approve, reject, or cancel an approved OD; give OD to several students at once by register number (all-or-nothing: one wrong number saves nothing).
- Students list: attendance percentage per student (attended X of Y days, including OD), reset face for re-enrolment, "Same face" warning.
- Excel export for any date range and section (see section 8).

**Attendance rules**
- Working days = days on which a session was held for the student's section, counted from the student's signup date.
- Attended = days present + approved OD days without a check-in.
- Percentage = attended ÷ working days. Below 75% is highlighted.
- Class percentage for a day (faculty dashboard and live session): students on OD who did not check in are left out of the class strength, so OD never lowers the class percentage.
- Status priority in the report: Present > OD > In review (flagged) > Absent.

## 8. Excel report (.xlsx, five sheets)

1. **Summary:** one row per student, one column per class day with P (present), OD, A (absent) or F (in review); then Present, OD, Attended, Working days and % (below 75% in red), plus a legend.
2. **Day-wise:** for every student and class day: date, weekday, register number, name, section, status, At (Academics or OD), Where (classroom or OD place), check-in time, classroom the QR belonged to, which faculty member ran the session and the session time, how it was marked (QR check-in, by a faculty member, or OD approved by whom), OD purpose and notes.
3. **Check-ins:** every record with the class area, a clickable Google Maps link to the class centre and to the student's position, distance, whether the student was inside the area (or within GPS error), GPS accuracy, Wi-Fi access point, face score, reviewer and note.
4. **Sessions:** classroom, section, who started it (name and email), start and end time, duration, area type, class centre map link, where the faculty member's phone was at the start (map link or "Not shared"), its accuracy and distance from the class area, number present, number in review, number of students.
5. **On duty:** every OD request in the period with dates, place, purpose, status, who requested it and who decided.

The Excel writer is built into the project (no external library); map links are HYPERLINK formulas built only from numbers, so typed text can never become a formula.

## 9. Technology and architecture

```
 Student phone / browser            Faculty phone / browser
   GPS, camera, QR scan,              live QR, live list,
   face + liveness on device          records, OD, export
            \                              /
             \        HTTPS JSON REST     /
              v                          v
        Node.js server (server.js, port 4000)
          - all rules and decisions
          - signed QR codes and tickets
          - face matching, report building
        SQLite database (data/attendance.db)
```

- **Backend:** Node.js (22.13 or newer; runs on Node 24), using only built-in modules: HTTP server, node:sqlite, crypto. No npm packages needed. Single file `server.js` plus modules in `src/`: config, db (schema and migrations), security (passwords, tokens, QR, tickets, face encryption and matching, distance and area maths), time (window on the server clock, time-zone aware), xlsx (Excel writer).
- **Database (SQLite) tables:** users, classrooms, sessions, attendance (UNIQUE student + date), attempts (audit log of every check-in attempt), od_requests, device_uses (which phones each student account used), meta (a random id per database file, used to tie login tokens to the database).
- **Web app (the main client, at /app/):** plain JavaScript modules, no framework. Works on Android, iPhone, iPad and computers; can be added to the home screen as an installable web app (PWA manifest). Face detection, blink and head-pose tracking with Google MediaPipe Face Landmarker; face embedding with the MobileFaceNet model run in the browser by LiteRT (TensorFlow Lite for the web); QR scanning with jsQR; maps with Leaflet and OpenStreetMap. The face models download once (tens of MB) and are then cached; the app starts downloading them early so check-in is quick.
- **Android app:** Kotlin, Android Studio, minimum Android 8.0 (API 26). CameraX, ML Kit face detection and barcode scanning, TensorFlow Lite MobileFaceNet (192-number embedding), Google Play Services location with mock-location detection, Wi-Fi BSSID reading, OkHttp, Material 3.
- **iPhone app (optional):** a small SwiftUI app that wraps the web app; built on GitHub Actions and installed with a free Apple ID (must be reinstalled every 7 days). The recommended iPhone path is Safari + Add to Home Screen, which needs no Apple account.
- **Hosting used during development:** the server runs on a laptop; a free Cloudflare quick tunnel gives it a public https link so phones on any network can reach it. That link changes when the tunnel restarts; a permanent domain is future work.

## 10. Security and privacy design

- The server is the single authority. Every factor is re-checked on the final submit; the client's claims are never trusted on their own.
- Passwords hashed with scrypt.
- Login tokens: JWT signed with HMAC-SHA256, valid 365 days, tied to the account id, role, account creation time, a token version (changing the password logs out other phones) and the database instance. A token from a deleted account or an earlier database never works on a new account that gets the same id number.
- QR codes and check-in tickets are signed with a separate secret; tickets last 120 seconds and are bound to one student and one session.
- Face templates: no photos are stored. Only the averaged embedding, encrypted with AES-256-GCM. Secrets are generated automatically on first run and kept in `data/secrets.json`.
- Brute-force protection: login is blocked after 8 wrong attempts and the faculty signup code after 20, for 15 minutes.
- Faculty signup needs a private code chosen by the institution; the old published example code is refused.
- Faculty are scoped to their own section when they have one.
- Every check-in attempt is logged (audit trail).
- Excel cells are written so that user text can never run as a formula.

## 11. Testing

- An automated end-to-end test (`npm test`) starts real servers on temporary databases and runs **138 checks**, all passing. It covers: correct check-in; outside the time window; expired and forged QR codes; the wrong section; second attempt on the same day; outside the geofence (circle and drawn shape, with the GPS error allowance); fake GPS; poor GPS accuracy; failed liveness; a different face; the same face on two accounts; the same phone for two students (flagged); Wi-Fi required vs not required; OD requests, approvals, bulk OD and overlaps; marking present by hand and undo; faculty location saved with the session; and the content of every Excel sheet.
- The generated Excel report was opened in Microsoft Excel and checked visually (colours, map links, no repair warnings).
- The web app pages were exercised in a headless mobile browser as both student and faculty.
- The system was used by a few real students and faculty during development (test data has since been cleared).
- An iPhone issue found in use (an old login matching a new account after the database was cleared) was fixed by tying tokens to the database and account creation time; this is a good example of a real bug found and fixed.

## 12. Real problems met during development and how they were solved (good material for "challenges")

- **Weak college Wi-Fi:** the Wi-Fi check was made optional per classroom (off by default); location + face + QR remain mandatory.
- **iPhones and browsers cannot read the Wi-Fi access point:** the web app works without it; where a classroom still needs Wi-Fi, web check-ins go to faculty review.
- **GPS inaccuracy indoors:** the server allows the phone's reported accuracy as slack (capped at 25 m), faculty can draw the class area larger than the room, set an area for one session from their own phone's position, and the error message tells the student the distance.
- **Several students enrolled the same face:** one face per account is now enforced at signup.
- **Students away on college duty were shown absent:** the OD feature was added, and OD counts as attended.
- **A student's phone fails on the day:** faculty can mark present by hand, recorded with their name and undoable.
- **Faculty wanted richer reports:** check-in times, session creator, faculty location, classroom of the QR, and At academics / At OD with the place were added to the Excel export.

## 13. Known limitations (be honest about these in the presentation)

- The liveness check runs on the phone; the server receives its result plus the face embedding. A determined attacker with a modified client and a good face replay could try to bypass it. Server-side liveness or anti-spoofing models are future work.
- Mock-location detection is only possible in the Android app; browsers cannot detect fake GPS.
- In the web app the device id is a random value stored in the browser; clearing browser data creates a new id.
- The Cloudflare quick-tunnel link changes on restart; a permanent domain or cloud hosting is needed for real deployment.
- The Android app has not been rebuilt with the newest features (it shows OD days in history but has no OD management pages); the web app has every feature.
- The newest features have been tested automatically and in a desktop mobile emulator, not yet in a full real classroom trial.
- One attendance per day (not per period/hour).

## 14. Future scope

- Period-wise (hour-wise) attendance instead of one mark per day.
- Leave and medical-leave requests (like OD, but not counted as attended).
- Holiday calendar so holidays never count as working days.
- Automatic weekly alerts for students below 75% (to students, faculty or parents).
- Bulk student import from a spreadsheet.
- Permanent cloud hosting with a fixed domain.
- Server-side face anti-spoofing; integration with the college ERP or LMS.
- Analytics dashboards (attendance trends per class, per subject).

## 15. Comparison points (existing approaches vs this project)

- Manual roll call: slow, proxy possible. This project: about a few seconds per student, proxy blocked by several independent factors.
- Biometric fingerprint machines: queue at one device, hygiene issues, hardware cost. This project uses the students' own phones; no extra hardware.
- Plain QR attendance apps: QR photo can be shared remotely. This project: the QR changes every 15 seconds and also needs location and face.
- GPS-only apps: fake GPS apps defeat them. This project: mock detection (Android) plus face plus QR.
- Firebase-based designs (mentioned in the original project report): this build uses its own Node.js REST server with SQLite instead, so it costs nothing to run and all logic stays on the institution's own machine.

## 16. Default settings (configurable in the server's .env file)

- Attendance window 07:20–08:05, time zone Asia/Kolkata.
- QR changes every 15 seconds.
- Face match threshold 0.60 (cosine similarity).
- Check-in ticket valid 120 seconds.
- GPS slack up to 25 m; each classroom has its own radius and maximum GPS error.
- Login valid 365 days.
- Faculty signup code: private, set by the institution.

## 17. Placeholders to fill in (do not invent)

- [Project team member names and register numbers]
- [Project guide / supervisor name and designation]
- [College name and department]
- [Review number / date]
- [Screenshots to insert: student login, face enrolment, live QR session, student check-in result, faculty records tabs, OD page, Excel sheets]
