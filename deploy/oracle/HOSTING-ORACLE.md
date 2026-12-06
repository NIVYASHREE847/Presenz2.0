# Host Presenz on Oracle Cloud (free, always on)

After this, Presenz runs on an Oracle Cloud machine all day, every day, with a permanent https link such as `https://presenz-cit.duckdns.org/app/`. Your laptop can be closed or switched off.

Time needed: about 1 hour the first time.
You need: a debit or credit card (Oracle uses it only to check your identity), a phone number and an email address.

What you will do:

1. Create an Oracle Cloud account.
2. Create a free machine.
3. Open ports 80 and 443.
4. Get a free web address from DuckDNS.
5. Upload Presenz and run one setup command.
6. Move everyone to the new link.

---

## 1. Create the Oracle Cloud account

1. Go to https://www.oracle.com/cloud/free/ and click **Start for free**.
2. Fill in the form. For **Home Region**, choose **India South (Hyderabad)** or **India West (Mumbai)**. You cannot change the home region later, and the free machine must be in it.
3. Add the card. Oracle may hold a small amount and then release it. Always Free resources are not charged.
4. Wait for the "Your account is ready" email (from a few minutes to a few hours), then sign in at https://cloud.oracle.com.

**Recommended: upgrade to Pay As You Go.** Oracle can reclaim (stop and later delete) an Always Free machine that stays idle for 7 days. An attendance app is idle most of the day, so this can happen. Pay As You Go accounts are not reclaimed, and Always Free resources stay free on them.

1. Open the menu, then **Billing & Cost Management › Upgrade and Manage Payment**, and choose **Pay As You Go**.
2. Then open **Billing › Budgets** and create a budget of ₹100 with an email alert. You get an email if anything ever starts to cost money.

---

## 2. Create the free machine

1. In the console, open the menu, then **Compute › Instances › Create instance**.
2. **Name:** `presenz`.
3. **Image:** click **Change image**, then choose **Ubuntu** and **Canonical Ubuntu 24.04**.
4. **Shape:** click **Change shape**, then choose **Ampere** and **VM.Standard.A1.Flex**. Set **1 OCPU** and **6 GB memory**, which is plenty for Presenz.
   - If Oracle says **Out of capacity**, try another availability domain (AD-2, AD-3) or try again later.
   - You can also choose **Specialty and previous generation › VM.Standard.E2.1.Micro**, which is also Always Free. It has 1 GB of memory, and the setup script adds swap for it.
5. **Networking:** keep **Create new virtual cloud network** and **Create new public subnet**. Make sure **Assign a public IPv4 address** is **Yes**.
6. **Add SSH keys:** choose **Generate a key pair for me**, then click **Save private key**. Move the downloaded file to `C:\Users\<you>\.ssh\presenz.key` (create the `.ssh` folder if it does not exist).
7. Leave the boot volume as it is and click **Create**.
8. Wait until the status is **Running**. On the instance page, copy the **Public IP address** (for example `140.245.12.34`). The guide calls it `<PUBLIC-IP>` from here on.

---

## 3. Open ports 80 and 443 (for the website)

1. On the instance page, under **Primary VNIC**, click the **Subnet** link.
2. Open **Security** (or **Security Lists**), then **Default Security List for ...**.
3. Click **Add Ingress Rules** and fill in:
   - **Source CIDR:** `0.0.0.0/0`
   - **IP Protocol:** TCP
   - **Destination Port Range:** `80`
4. Click **Add Ingress Rules** again with the same values, but with **Destination Port Range** `443`.

The firewall inside the machine is opened by the setup script.

---

## 4. Get a free web address (DuckDNS)

Phones only allow the camera and GPS on https, and https needs a web address.

1. Go to https://www.duckdns.org and sign in (Google or GitHub).
2. Type a name in **sub domain** (for example `presenz-cit`) and click **add domain**.
3. In the **current ip** box next to it, type `<PUBLIC-IP>` and click **update ip**.
4. Your address is now `presenz-cit.duckdns.org`. The guide calls it `<DOMAIN>` from here on.

To check it, run this in PowerShell. It should show your `<PUBLIC-IP>`:

```powershell
nslookup <DOMAIN>
```

---

## 5. Upload Presenz and install it

Run all of these in **PowerShell on your laptop**.

**5.1 Protect the key file** (ssh refuses a key that other Windows users can read). Do this once:

```powershell
icacls "$HOME\.ssh\presenz.key" /inheritance:r
icacls "$HOME\.ssh\presenz.key" /grant:r "$($env:USERNAME):(R)"
```

**5.2 Check that you can log in to the machine.** Type `yes` the first time, then `exit`:

```powershell
ssh -i "$HOME\.ssh\presenz.key" ubuntu@<PUBLIC-IP>
```

**5.3 Pack the server:**

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Users\ivin7\Downloads\SmartAttendence\Presenz_Harniv\deploy\oracle\pack.ps1"
```

This creates the folder `deploy\oracle\upload`, with the code, `setup.sh` and your settings from `server\.env` (including the faculty signup code). Do not share this folder.

**5.4 Upload and install:**

```powershell
ssh -i "$HOME\.ssh\presenz.key" ubuntu@<PUBLIC-IP> "rm -rf ~/presenz-upload"
scp -i "$HOME\.ssh\presenz.key" -r "C:\Users\ivin7\Downloads\SmartAttendence\Presenz_Harniv\deploy\oracle\upload" ubuntu@<PUBLIC-IP>:~/presenz-upload
ssh -i "$HOME\.ssh\presenz.key" ubuntu@<PUBLIC-IP> "sudo bash ~/presenz-upload/setup.sh <DOMAIN>"
```

The setup takes 3–5 minutes. It does all of this:

- installs Node.js 24 and Caddy (Caddy makes and renews the https certificate automatically)
- opens ports 80 and 443 in the machine's firewall
- puts the code in `/opt/presenz` and the database in `/var/lib/presenz`
- starts Presenz as a service that starts again by itself after a crash or a reboot
- makes a database backup every day
- adds the `presenz` admin command

At the end it prints `Done. Open https://<DOMAIN>/app/`.

**5.5 Test it.** Open `https://<DOMAIN>/app/` on your phone. The first visit can take a minute while the certificate is made.

---

## 6. Move everyone to the new link

1. Send everyone the new link: `https://<DOMAIN>/app/`. On iPhone, remove the old home-screen icon, open the new link in Safari, then **Share › Add to Home Screen**. On Android (Chrome), open the link and tap **Install**.
2. **Android app:** dashboard menu **⋮ › Server address**, then enter `https://<DOMAIN>`.
3. **iPhone app (Sideloadly):** enter the new address in the app.
4. The cloud server starts with an empty database, so everyone signs up once.
5. On the laptop, stop the old server and the cloudflared tunnel (close their windows). This means only one server is in use.

**Before real use**, set the real attendance window. Your laptop settings currently allow check-in all day (00:00–24:00).

```powershell
ssh -t -i "$HOME\.ssh\presenz.key" ubuntu@<PUBLIC-IP> "sudo presenz settings"
```

Change `WINDOW_START=07:20` and `WINDOW_END=08:05`, then save with **Ctrl+O, Enter, Ctrl+X**. Presenz restarts by itself.

---

## 7. Everyday admin

Log in to the machine first, then use the commands below:

```powershell
ssh -i "$HOME\.ssh\presenz.key" ubuntu@<PUBLIC-IP>
```

| Task | Command (on the machine) |
|---|---|
| Is it running? | `sudo presenz status` |
| Live log (Ctrl+C to stop) | `sudo presenz logs` |
| Restart | `sudo presenz restart` |
| Change settings (window, faculty code, Wi-Fi rule) | `sudo presenz settings` |
| Reset a forgotten password | `sudo presenz reset-password 24CS0616 NewPass123` (a student) or `sudo presenz reset-password faculty@cit.edu NewPass123` (a faculty member) |
| Set a faculty member's section | `sudo presenz set-faculty-section faculty@cit.edu L` |
| Make a backup now | `sudo presenz backup` |

**Download a backup to your laptop** (in PowerShell on the laptop):

```powershell
ssh -i "$HOME\.ssh\presenz.key" ubuntu@<PUBLIC-IP> "sudo presenz backup"
scp -i "$HOME\.ssh\presenz.key" ubuntu@<PUBLIC-IP>:~/presenz-latest.db "$HOME\Downloads\presenz-backup.db"
```

Daily backups (the newest 14) are also kept on the machine in `/var/lib/presenz/backups`.

---

## 8. Update the code after a change

The database and the settings are kept. Only the code is replaced. In PowerShell on the laptop:

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Users\ivin7\Downloads\SmartAttendence\Presenz_Harniv\deploy\oracle\pack.ps1"
ssh -i "$HOME\.ssh\presenz.key" ubuntu@<PUBLIC-IP> "rm -rf ~/presenz-upload"
scp -i "$HOME\.ssh\presenz.key" -r "C:\Users\ivin7\Downloads\SmartAttendence\Presenz_Harniv\deploy\oracle\upload" ubuntu@<PUBLIC-IP>:~/presenz-upload
ssh -i "$HOME\.ssh\presenz.key" ubuntu@<PUBLIC-IP> "sudo bash ~/presenz-upload/setup.sh <DOMAIN>"
```

---

## 9. Problems

| Problem | Fix |
|---|---|
| `Permissions for 'presenz.key' are too open` | Do step 5.1 again |
| ssh: `Connection timed out` | Check the public IP. Check that the instance is **Running**. Port 22 is open by default; if you edited the security list, make sure the SSH rule (TCP 22) is still there |
| The site does not open, or there is a certificate error | Check that `nslookup <DOMAIN>` shows `<PUBLIC-IP>`. Check that the ports 80 and 443 rules (step 3) exist. Then run `sudo systemctl restart caddy` and wait 1 minute. See `sudo journalctl -u caddy -n 50` |
| "The server did not start" at the end of setup | `sudo journalctl -u presenz -n 50` shows why |
| Out of capacity when creating the machine | Try another availability domain, try later, or use VM.Standard.E2.1.Micro |
| The public IP changed (only if the machine was deleted and created again) | Put the new IP in DuckDNS (step 4) |
| Forgot the faculty signup code | `sudo presenz settings` shows it (`FACULTY_SIGNUP_CODE=`) |
