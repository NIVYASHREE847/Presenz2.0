# Presenz on iPhone and iPad (free)

Students and faculty can both use Presenz on iPhone, iPad and Android, in the browser or added to the home screen. On the login page, choose **Student** or **Faculty**. Faculty can also use the Android app.
Browsers cannot read the Wi-Fi ID, so faculty type the BSSID once for each classroom.
iPhones cannot prove the classroom Wi-Fi for free, so every iPhone check-in waits in **Flagged** until a faculty member approves it.

## 1. Start the server

1. In `server/`, copy `.env.example` to `.env`.
2. In `.env`, set `FACULTY_SIGNUP_CODE` to a private code and set `ALLOW_NO_WIFI=true`.
3. Run `npm start`.
4. Get an https address. For testing: `cloudflared tunnel --url http://localhost:4000`. Its address changes after every restart, and each new address needs a new login. For real use, get a permanent address.

## 2A. Way A: Safari (recommended, no Apple account)

1. Open `https://YOUR-ADDRESS/app/` in Safari.
2. Tap Share, then **Add to Home Screen**.
3. Open Presenz and log in there.
4. Allow Camera and Location. Keep **Precise Location** on.

The first face check downloads a large file (tens of MB), so use Wi-Fi.

On Android (Chrome): open the address, then tap **Install** on the Presenz card, or open the Chrome menu and tap **Add to Home screen**.

Faculty tips:
- The QR page keeps the screen on. Tap **Full screen** to show the QR to the class (on Android and computers).
- On an iPhone home-screen app, **Export Excel** shows **Share or save file**. Use it to save to Files or send the file.

## 2B. Way B: iPhone app with a free Apple account

Good for your own devices only. The app stops after 7 days and must be installed again.

1. Push this project to a GitHub repository you can use.
2. On GitHub: **Actions > iPhone app > Run workflow**. Download `Presenz-ipa` and unzip it to get `Presenz.ipa`.
3. On Windows, install iTunes and Sideloadly from their official sites.
4. Connect the iPhone by USB and tap **Trust**.
5. In Sideloadly, choose `Presenz.ipa`, enter your Apple ID and press Start. Sideloadly is not made by Apple, so a spare Apple ID is safer.
6. On the iPhone: **Settings > General > VPN & Device Management** > trust your Apple ID. On iOS 16 or newer also turn on **Settings > Privacy & Security > Developer Mode**.
7. Open Presenz and enter your https address. Students and faculty use the same app. In this app the Excel export opens the share sheet, and the screen stays on while the QR code is shown.
8. Install again with the same Apple ID before 7 days pass. Do not delete the app first.
