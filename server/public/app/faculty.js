// Presenz faculty pages: dashboard, live QR session, classrooms, records, students, flagged check-ins, on duty (OD), Excel export.
// They work in any phone or computer browser (Android, iPhone, iPad, PC) and in the Presenz iPhone app.
import { el, p, button, card, show, form, field, select, confirmButton, api, download, run, session, deviceId, open, getLocation,
  icon, pill, ring, avatar, empty, tile, header, brand, roleSwitch, setTheme, greeting, prettyDate, countUp, toast, haptic, keepAwake, installCard, inIosApp, prefetch, bigTitle, googleButton } from './ui.js';

const STATUS = { PRESENT: ['Present', 'ok'], OD: ['On duty', 'od'], FLAGGED: ['Review', 'warn'], REJECTED: ['Rejected', 'bad'], ABSENT: ['Absent', 'bad'] };
const OD_STATUS = { PENDING: ['Waiting', 'warn'], APPROVED: ['Approved', 'od'], REJECTED: ['Rejected', 'bad'] };
/** "Fri 5 Dec" or "Fri 5 Dec - Sat 6 Dec (2 days)" */
const dates = (o) => (o.from === o.to ? prettyDate(o.from) : `${prettyDate(o.from)} - ${prettyDate(o.to)} (${o.days} days)`);
const home = () => open(facultyHome);
const small = (text, click, cls = '', iconName = '') => button(text, click, 'small ' + cls, iconName);
/** One list row: avatar and text on the left, status on the right, buttons below. */
function row(main, sub, status, ...actions) {
  return roomRow(avatar(main), main, sub, status, ...actions);
}
/** The same row with an icon instead of initials, for classrooms and sessions. */
function roomRow(picture, main, sub, status, ...actions) {
  if (typeof picture === 'string') picture = el('span', { class: 'bubble' }, icon(picture));
  return el('div', { class: 'item' },
    el('div', { class: 'row' }, el('div', { class: 'who' }, picture, el('div', {}, el('strong', {}, main), sub ? p(sub, 'soft') : null)),
      status ? pill(status[0], status[1]) : null),
    actions.length ? el('div', { class: 'actions' }, ...actions) : null);
}
const listCard = (rows, emptyIcon, emptyText) => card(...(rows.length ? rows : [empty(emptyIcon, emptyText)]));
const at = (t) => t.slice(0, 5);
/** Slides a list row away, then runs [then]. */
const slideAway = (node, then) => { node?.classList.add('leave'); return new Promise((r) => setTimeout(r, 280)).then(then); };

// ---------- login and sign-up ----------
export function facultyLogin(message) {
  setTheme('faculty');
  localStorage.setItem('role', 'faculty');
  const googleError = p('', 'bad');
  form([el('div', { class: 'auth-hero' }, bigTitle('Welcome', 'back'), p('Run the morning attendance from any phone or computer.'))], [
    ['loginId', 'College email', { type: 'email', autocomplete: 'username', lead: 'mail', placeholder: 'name@citchennai.net' }],
    ['password', 'Password', { type: 'password', autocomplete: 'current-password', lead: 'lock', placeholder: '••••••••' }],
  ], { text: 'Sign in', icon: 'arrow', sheet: true,
    before: [message ? p(message, 'warn center') : null, roleSwitch('faculty', () => document.dispatchEvent(new Event('presenz:student'))),
      googleButton('Continue with Google', async (idToken) => {
        session.save(await api('POST', '/api/auth/google', { role: 'faculty', idToken, deviceHash: deviceId() }));
        await facultyHome();
      }, googleError), googleError, el('div', { class: 'or' }, el('span', {}, 'or with college email'))],
    after: [el('div', { class: 'after-form' }, el('button', { type: 'button', class: 'plain', on: { click: signup } }, 'New faculty?', el('b', {}, 'Create account')))],
  }, async (v) => {
    session.save(await api('POST', '/api/auth/login', { role: 'faculty', ...v, deviceHash: deviceId() }));
    await facultyHome();
  });
  document.body.classList.add('auth-page');
}
function signup() {
  form([header(el('span', {}, 'Faculty ', el('em', {}, 'sign up')), () => facultyLogin()), p('You need the faculty signup code from your college.', 'soft')], [
    ['name', 'Full name', { autocapitalize: 'words', autocomplete: 'name' }],
    ['email', 'Email', { type: 'email', autocomplete: 'email' }],
    ['department', 'Department', { autocapitalize: 'characters' }],
    ['section', 'Class / section you handle (or ALL)', { autocapitalize: 'characters' }],
    ['facultyCode', 'Faculty signup code', { type: 'password', autocomplete: 'off' }],
    ['password', 'Password (at least 6 characters)', { type: 'password', minLength: 6, autocomplete: 'new-password' }],
    ['confirm', 'Password again', { type: 'password', autocomplete: 'new-password' }],
  ], 'Create account', async ({ confirm, ...v }) => {
    if (v.password !== confirm) throw new Error('Passwords do not match.');
    session.save(await api('POST', '/api/auth/signup/faculty', { ...v, deviceHash: deviceId() }));
    toast('Account created. Welcome!');
    await facultyHome();
  }, button('I already have an account', () => facultyLogin(), 'plain'));
  document.body.classList.add('blend-page');
}

// ---------- dashboard ----------
export async function facultyHome() {
  const { user, window: w, sessions, counts } = await api('GET', '/api/faculty/dashboard');
  setTheme('faculty');
  const state = { OPEN: ['Attendance is OPEN', 'ok', true], NOT_STARTED: [`Opens at ${w.start}`, '', false] }[w.state] || ['Closed for today', 'bad', false];
  const start = button('Start attendance session', () => open(startPage), '', 'play');
  start.disabled = !w.open;
  // Students on OD (and not checked in) are not expected in class, so they do not lower today's percentage
  const expected = Math.max(0, counts.students - (counts.onDutyOnly || 0));
  const percent = expected ? Math.min(100, Math.round((counts.presentToday / expected) * 100)) : 0;
  show(
    el('div', { class: 'hello' }, avatar(user.name), el('div', {}, p(greeting() + ',', 'soft'), el('h1', {}, `Welcome, ${user.name}`))),
    p(`${user.email} · ${user.department}`, 'soft'),
    el('div', { class: 'card hero' },
      el('div', { class: 'status' }, el('span', { class: 'bubble big ' + state[1] }, icon(state[2] ? 'play' : 'clock')),
        el('div', {}, pill(state[0], state[1], state[2]), p(`Window ${w.start} - ${w.end} · now ${at(w.serverTime)}`, 'soft'))),
      start),
    ...(sessions.length ? [el('h2', {}, 'Today\'s sessions'), card(...sessions.map((s) => roomRow(s.active ? 'qr' : 'door', `${s.classroom} · Section ${s.section}`,
      `${s.present} of ${s.totalStudents} present${s.onDuty ? ` · ${s.onDuty} on OD` : ''}${s.flagged ? ` · ${s.flagged} to review` : ''}`,
      s.active ? ['LIVE', 'ok'] : ['Ended', ''], small('Open', () => open(livePage, s.id), s.active ? '' : 'ghost', s.active ? 'qr' : 'next'))))] : []),
    card(el('div', { class: 'stats' }, ring(percent, 'today'),
      el('div', { class: 'numbers' }, p('Present today', 'soft'), el('div', { class: 'stat-big' }, countUp(el('span'), counts.presentToday), el('span', { class: 'soft' }, ` / ${expected}`)),
        p(`${counts.presentToday} of ${expected} students present today${counts.odToday ? ` · ${counts.odToday} on duty (OD), not counted` : ''}`, 'soft')))),
    el('div', { class: 'tiles' },
      tile('flag', 'Flagged for review', counts.pendingFlags ? `${counts.pendingFlags} waiting` : 'All clear', () => open(flagsPage), counts.pendingFlags),
      tile('briefcase', 'On duty (OD)', counts.pendingOd ? `${counts.pendingOd} to approve` : `${counts.odToday} on duty today`, () => open(odPage), counts.pendingOd),
      tile('calendar', 'Attendance records', 'By date', () => open(recordsPage)),
      tile('users', 'Students', 'Percent and face', () => open(studentsPage)),
      tile('door', 'Classrooms', `${counts.classrooms} saved`, () => open(roomsPage)),
      tile('download', 'Export Excel', 'Any date range', () => open(exportPage))),
    installCard(),
    button('Refresh', home, 'plain', 'refresh'),
    button('Log out', () => { session.clear(); facultyLogin(); }, 'plain', 'logout'),
  );
  // fetch the other pages' data in the background, so they open at once
  prefetch('/api/faculty/flags', '/api/faculty/od', '/api/faculty/sections', '/api/faculty/classrooms', '/api/faculty/attendance?section=ALL', '/api/faculty/students?section=ALL');
}

// ---------- session with live QR ----------
async function sectionItems() {
  const { sections } = await api('GET', '/api/faculty/sections');
  return [['ALL', 'All sections'], ...sections.map((s) => [s, 'Section ' + s])];
}
async function startPage() {
  const [{ classrooms }, items] = await Promise.all([api('GET', '/api/faculty/classrooms'), sectionItems()]);
  if (!classrooms.length) {
    show(header('Start session', home), el('div', { class: 'card center' }, empty('door', 'Add a classroom first. It saves the room area and Wi-Fi.'),
      button('Add classroom', () => open(roomPage, null), '', 'plus')));
    return;
  }
  const room = select('room', 'Classroom', classrooms.map((c) => [c.id, c.name]));
  const section = select('section', 'Section', items);
  const error = p('', 'bad');

  // Where students must be: the classroom's saved area, or an area set now (this phone's GPS or a Google Maps link)
  const { areaEditor } = await import('./map.js');
  const stop = new AbortController();
  const here = await areaEditor(null, stop.signal, { title: "Today's class area", intro: 'Only for this session. Stand in the class and tap "Use my location", or paste the place from Google Maps.' });
  const hereBox = el('div', {}, ...here.nodes);
  let choice = localStorage.getItem('areaChoice') === 'here' ? 'here' : 'saved';
  const savedNote = p('', 'soft');
  const describe = () => {
    const c = classrooms.find((x) => String(x.id) === room.value);
    savedNote.textContent = c ? `${c.name}: ${c.fence ? `drawn area with ${c.fence.points.length} corners` : `circle of ${c.radiusM} m`}, saved earlier.` : '';
  };
  room.nodes[1].addEventListener('change', describe);
  const tabs = el('div', { class: 'tabs', role: 'tablist' });
  let located = false;
  const pick = (k) => {
    choice = k;
    localStorage.setItem('areaChoice', k);
    for (const b of tabs.children) { b.classList.toggle('off', b.dataset.k !== k); b.setAttribute('aria-pressed', String(b.dataset.k === k)); }
    hereBox.hidden = k !== 'here';
    savedNote.hidden = k !== 'saved';
    if (k === 'here' && !located) { located = true; here.locate(); } // find the teacher's position at once
  };
  for (const [k, text, ic] of [['saved', 'Saved area', 'door'], ['here', 'Where I am now', 'pin']]) {
    const b = button(text, () => pick(k), 'small', ic);
    b.dataset.k = k;
    tabs.append(b);
  }
  let me = null; // this phone's best position so far, saved with the session for the report
  const go = button('Start', () => run(go, error, async () => {
    const body = { classroomId: Number(room.value), section: section.value, area: choice === 'here' ? here.value() : null, facultyAt: me };
    const r = await api('POST', '/api/faculty/sessions', body);
    haptic(30);
    await livePage(r.session.id);
  }), '', 'play');
  const gone = show(header('Start session', home, 'A QR code appears. Show it to the class.'),
    card(...room.nodes, ...section.nodes),
    card(el('div', { class: 'status' }, el('span', { class: 'bubble' }, icon('pin')), p('Where is the class?', 'big')), tabs, savedNote, hereBox),
    error, go, p('Your location is saved with the session, for the attendance report.', 'soft center'));
  gone.addEventListener('abort', () => stop.abort());
  // Never holds up the start: whatever position the phone has found by then is sent
  if (navigator.geolocation) {
    const watch = navigator.geolocation.watchPosition((pos) => {
      const c = pos.coords;
      if (!me || c.accuracy < me.accuracy) me = { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy };
    }, () => {}, { enableHighAccuracy: true, maximumAge: 30_000, timeout: 30_000 });
    gone.addEventListener('abort', () => navigator.geolocation.clearWatch(watch));
  }
  describe();
  pick(choice);
}
livePage.live = true; // always fresh: never shown from memory
async function livePage(id) {
  const { toCanvas } = await import('./vendor/qr.mjs');
  const first = await api('GET', `/api/faculty/sessions/${id}/live`);
  const canvas = el('canvas', { class: 'qr-code' });
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Attendance QR code');
  canvas.hidden = true;
  const frame = el('div', { class: 'qr-frame' }, canvas);
  const timer = el('div', { class: 'timer' });
  const note = p('Loading QR code...', 'soft center');
  const big = el('span', { class: 'stat-big' }, '0');
  const heading = el('span', { class: 'soft' });
  const list = el('div', { class: 'card' });
  const error = p('', 'bad');
  const full = document.fullscreenEnabled ? button('Full screen', () => frame.requestFullscreen().catch(() => {}), 'ghost', 'expand') : null;
  const end = confirmButton('End session', 'Tap again to end the session', (b) => run(b, error, async () => {
    await api('POST', `/api/faculty/sessions/${id}/end`);
    toast('Session ended');
    await facultyHome();
  }), 'danger', 'stop');
  const seen = new Set(first.records.map((r) => r.registerNo));
  let shownCount = 0;
  function render({ session: s, records }, announce = false) {
    if (s.present !== shownCount) { countUp(big, s.present); shownCount = s.present; }
    heading.textContent = `of ${s.totalStudents} present${s.onDuty ? ` · ${s.onDuty} on OD` : ''}${s.flagged ? ` · ${s.flagged} to review` : ''}`;
    end.hidden = !s.active;
    if (full) full.hidden = !s.active;
    list.replaceChildren(...(records.length
      ? records.map((r) => {
        const item = row(`${r.name} (${r.registerNo})`, `${at(r.time)}${r.reason ? ' · ' + r.reason : ''}`, STATUS[r.status]);
        if (!seen.has(r.registerNo)) {
          seen.add(r.registerNo);
          item.classList.add('new');
          if (announce) { toast(`${r.name} checked in`, r.status === 'PRESENT' ? '' : 'warn'); haptic(15); }
        }
        return item;
      })
      : [empty('users', 'No one has checked in yet.')]));
  }
  const a = first.session.area;
  const gone = show(header(`${first.session.classroom} · Section ${first.session.section}`, home,
    a ? `Area: set at the start, ${a.fence ? `drawn with ${a.fence.points.length} corners` : `${a.radiusM} m around your location`}` : 'Area: the classroom\'s saved area'),
    el('div', { class: 'card qr-card' }, frame, timer, note, full),
    el('div', { class: 'count' }, big, heading), list,
    error, button('Flagged for review', () => open(flagsPage), 'ghost', 'flag'), end);
  render(first);

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  keepAwake(gone); // keeps the screen on while the QR is shown

  (async () => { // a new signed QR code every few seconds
    while (!gone.aborted) {
      try {
        const q = await api('GET', `/api/faculty/sessions/${id}/qr`);
        if (gone.aborted) return;
        await toCanvas(canvas, q.token, { width: 640, margin: 1, errorCorrectionLevel: 'M' });
        canvas.removeAttribute('style');
        canvas.classList.remove('swap');
        void canvas.offsetWidth;
        canvas.classList.add('swap');
        canvas.hidden = false;
        const bar = el('i');
        bar.style.setProperty('--secs', `${q.secondsLeft}s`);
        timer.replaceChildren(bar);
        timer.hidden = false;
        const until = performance.now() + q.secondsLeft * 1000;
        while (!gone.aborted && performance.now() < until) {
          note.textContent = `New QR code in ${Math.ceil((until - performance.now()) / 1000)} s`;
          await wait(250);
        }
      } catch (e) {
        if (gone.aborted || e.message === 'handled') return;
        canvas.hidden = true; // never leave an old code on the screen
        timer.hidden = true;
        if ([403, 404, 409].includes(e.status)) { note.textContent = e.message; end.hidden = true; if (full) full.hidden = true; return; }
        note.textContent = 'Reconnecting... ' + e.message;
        await wait(3000);
      }
    }
  })();
  (async () => { // live list
    while (!gone.aborted) {
      await wait(4000);
      if (gone.aborted) return;
      try {
        const d = await api('GET', `/api/faculty/sessions/${id}/live`);
        if (!gone.aborted) render(d, true);
      } catch (e) { if (e.message === 'handled') return; }
    }
  })();
}

// ---------- classrooms ----------
async function roomsPage() {
  const { classrooms } = await api('GET', '/api/faculty/classrooms');
  show(header('Classrooms', home), button('Add classroom', () => open(roomPage, null), '', 'plus'),
    listCard(classrooms.map((c) => roomRow('door', c.name, `${c.fence ? `Drawn area, ${c.fence.points.length} corners` : `Circle, radius ${c.radiusM} m`} · ${c.wifiCheck ? `Wi-Fi check on (${c.bssids.length})` : 'Wi-Fi check off'}`, null,
      small('Edit', () => open(roomPage, c), 'ghost', 'edit'))), 'door', 'No classrooms yet.'));
}
const BSSID = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;
async function roomPage(room) {
  const { areaEditor } = await import('./map.js');
  let wifi = room ? [...room.bssids] : [];
  let wifiOn = !!room?.wifiCheck;
  const [nameL, name] = field('name', 'Classroom name', { value: room?.name ?? '', autocapitalize: 'words' });
  const [accL, accuracy] = field('accuracy', 'Largest GPS error allowed, in metres', { type: 'number', min: 5, max: 500, value: room?.maxAccuracyM ?? 50, inputMode: 'numeric' });
  const [bssidL, bssid] = field('bssid', 'Wi-Fi ID (BSSID), like aa:bb:cc:dd:ee:ff', { required: false, placeholder: 'aa:bb:cc:dd:ee:ff', autocomplete: 'off', spellcheck: false });
  const list = el('div');
  const error = p('', 'bad');
  const drawWifi = () => list.replaceChildren(...wifi.map((b) => el('div', { class: 'row' }, el('span', {}, icon('wifi'), ' ', b),
    small('Remove', (e) => slideAway(e.currentTarget.parentElement, () => { wifi = wifi.filter((x) => x !== b); drawWifi(); }), 'danger', 'trash'))));
  const addWifi = () => {
    const b = bssid.value.trim().toLowerCase().replaceAll('-', ':');
    if (!b) return true;
    if (!BSSID.test(b)) { error.textContent = 'Wi-Fi ID must look like aa:bb:cc:dd:ee:ff'; return false; }
    error.textContent = '';
    if (!wifi.includes(b)) wifi.push(b);
    bssid.value = '';
    drawWifi();
    return true;
  };
  // Wi-Fi check: off = students need only GPS + face (for weak college Wi-Fi). On = they must also be on these Wi-Fi IDs.
  const wifiNote = p('', 'soft');
  const wifiBox = el('div', {},
    p('Browsers cannot read the Wi-Fi ID. On a Windows PC on the classroom Wi-Fi, run: netsh wlan show interfaces, and copy the BSSID (it may be called AP BSSID). iPhone check-ins cannot read Wi-Fi either, so they go to you for review.', 'soft'),
    list, bssidL, bssid, button('Add Wi-Fi ID', addWifi, 'plain', 'plus'));
  const wifiTabs = el('div', { class: 'tabs', role: 'tablist' });
  const setWifi = (on) => {
    wifiOn = on;
    for (const b of wifiTabs.children) {
      const picked = (b.dataset.on === '1') === on;
      b.classList.toggle('off', !picked);
      b.setAttribute('aria-pressed', String(picked));
    }
    wifiBox.hidden = !on;
    wifiNote.textContent = on ? 'Students must be on one of these Wi-Fi networks to check in.' : 'Wi-Fi is not checked. Students check in with GPS location and face only.';
  };
  for (const [on, text, ic] of [[false, 'Off', 'x'], [true, 'Check Wi-Fi', 'wifi']]) {
    const b = button(text, () => setWifi(on), 'small', ic);
    b.dataset.on = on ? '1' : '0';
    wifiTabs.append(b);
  }
  setWifi(wifiOn);
  const stop = new AbortController(); // removes the map when the screen changes
  const area = await areaEditor(room, stop.signal);
  const save = button('Save', () => run(save, error, async () => {
    if (!addWifi()) throw new Error(error.textContent);
    if (!name.value.trim()) throw new Error('Enter the classroom name.');
    const place = area.value();
    if (wifiOn && !wifi.length) throw new Error('Add at least one Wi-Fi ID, or turn the Wi-Fi check off.');
    const body = { name: name.value.trim(), ...place, maxAccuracyM: Number(accuracy.value), bssids: wifi, wifiCheck: wifiOn };
    await (room ? api('PUT', `/api/faculty/classrooms/${room.id}`, body) : api('POST', '/api/faculty/classrooms', body));
    toast(room ? 'Classroom updated' : 'Classroom saved');
    await roomsPage();
  }), '', 'check');
  const gone = show(header(room ? 'Edit classroom' : 'Add classroom', () => open(roomsPage)),
    card(nameL, name),
    card(...area.nodes, accL, accuracy),
    card(el('div', { class: 'status' }, el('span', { class: 'bubble' }, icon('wifi')), p('Classroom Wi-Fi (optional)', 'big')),
      wifiTabs, wifiNote, wifiBox),
    error, save,
    room ? confirmButton('Delete classroom', 'Tap again to delete', (b) => run(b, error, async () => {
      await api('DELETE', `/api/faculty/classrooms/${room.id}`);
      toast('Classroom deleted', 'warn');
      await roomsPage();
    }), 'plain bad', 'trash') : null);
  gone.addEventListener('abort', () => stop.abort());
  drawWifi();
}

// ---------- flagged check-ins ----------
function decisionButtons(id, error, refresh) {
  const decide = (decision) => (e) => {
    const item = e.currentTarget.closest('.item');
    return run(e.currentTarget, error, async () => {
      await api('POST', `/api/faculty/flags/${id}`, { decision });
      haptic(20);
      toast(decision === 'approve' ? 'Approved: marked present' : 'Rejected', decision === 'approve' ? '' : 'warn');
      await slideAway(item, refresh);
    });
  };
  return [small('Approve', decide('approve'), '', 'check'), small('Reject', decide('reject'), 'danger', 'x')];
}
async function flagsPage() {
  const { flags } = await api('GET', '/api/faculty/flags');
  const error = p('', 'bad');
  show(header('Flagged for review', home, 'Approve only students you can see in class.'), error,
    listCard(flags.map((f) => row(`${f.name} (${f.registerNo})`, `${prettyDate(f.date)} ${at(f.time)} · Section ${f.section} · ${f.reason}`, null,
      ...decisionButtons(f.attendanceId, error, flagsPage))), 'check', 'Nothing to review. All clear!'),
    button('Refresh', () => open(flagsPage), 'plain', 'refresh'));
}

// ---------- records ----------
async function recordsPage(date = '', section = 'ALL', tab = 'all') {
  const [d, items] = await Promise.all([api('GET', `/api/faculty/attendance?section=${encodeURIComponent(section)}${date ? '&date=' + date : ''}`), sectionItems()]);
  const od = d.od || [];
  const lists = { present: d.present, od, absent: d.absent, review: [...d.flagged, ...d.rejected] };
  lists.all = [...d.present, ...od, ...d.flagged, ...d.rejected, ...d.absent].sort((a, b) => a.registerNo.localeCompare(b.registerNo));
  const kind = (s) => (d.present.includes(s) ? 'PRESENT' : od.includes(s) ? 'OD' : d.flagged.includes(s) ? 'FLAGGED' : d.rejected.includes(s) ? 'REJECTED' : 'ABSENT');
  const error = p('', 'bad');
  const reload = (changes = {}) => open(recordsPage, changes.date ?? d.date, changes.section ?? section, changes.tab ?? tab);
  const again = () => recordsPage(d.date, section, tab);
  const [dateL, dateI] = field('date', 'Date', { type: 'date', value: d.date, on: { change: (e) => { if (e.target.value) reload({ date: e.target.value }); } } });
  const pick = select('section', 'Section', items, section, (v) => reload({ section: v }));
  // A student who could not check in (phone not working...) can be marked by hand; the report shows who did it
  const markPresent = (s) => confirmButton('Mark present', 'Tap again to mark present', (b) => run(b, error, async () => {
    await api('POST', '/api/faculty/attendance/manual', { studentId: s.id, date: d.date });
    haptic(20);
    toast(`${s.name} marked present`);
    await slideAway(b.closest('.item'), again);
  }), 'small', 'check');
  const giveOd = (s) => small('Give OD', () => open(giveOdPage, { registerNos: s.registerNo, from: d.date, to: d.date }), 'ghost', 'briefcase');
  const undo = (s) => confirmButton('Undo', 'Tap again to undo', (b) => run(b, error, async () => {
    await api('DELETE', `/api/faculty/attendance/${s.attendanceId}`);
    toast(`Mark removed for ${s.name}`, 'warn');
    await slideAway(b.closest('.item'), again);
  }), 'small ghost', 'x');
  const detail = (s) => {
    const k = kind(s);
    if (k === 'OD') return `At OD: ${s.place}${s.purpose ? ' · ' + s.purpose : ''}`;
    const when = k === 'PRESENT' && s.manual ? `marked by ${s.markedBy || 'faculty'}` : [s.room && `in ${s.room}`, s.time && `at ${at(s.time)}`].filter(Boolean).join(' ');
    return [`${s.registerNo} · Section ${s.section}`, when, k !== 'PRESENT' || !s.manual ? s.reason : ''].filter(Boolean).join(' · ');
  };
  const actions = (s) => {
    const k = kind(s);
    if (k === 'FLAGGED') return decisionButtons(s.attendanceId, error, again);
    if (k === 'PRESENT') return s.manual ? [undo(s)] : [];
    if (k === 'ABSENT' || k === 'REJECTED') return [markPresent(s), ...(k === 'ABSENT' ? [giveOd(s)] : [])];
    return [];
  };
  show(header('Attendance records', home, prettyDate(d.date)), card(dateL, dateI, ...pick.nodes),
    el('div', { class: 'tabs five', role: 'tablist' }, ...[['all', 'All'], ['present', 'Present'], ['od', 'OD'], ['absent', 'Absent'], ['review', 'Review']].map(([k, text]) => {
      const b = small(`${text} (${lists[k].length})`, () => reload({ tab: k }), k === tab ? '' : 'off');
      b.setAttribute('aria-pressed', String(k === tab));
      return b;
    })),
    d.sessionHeld ? null : p('No session was held on this date.', 'warn'), error,
    listCard(lists[tab].map((s) => row(s.name, detail(s), STATUS[kind(s)], ...actions(s))), 'users', 'No students in this list.'),
    (tab === 'absent' || tab === 'all') && lists.absent.length ? p('Mark present: for a student you saw in class who could not check in. Give OD: for a student away on college work.', 'soft') : null);
}

// ---------- on duty (OD) ----------
async function odPage(tab = 'PENDING') {
  const { requests } = await api('GET', '/api/faculty/od');
  const lists = { PENDING: [], APPROVED: [], REJECTED: [] };
  for (const r of requests) lists[r.status].push(r);
  const error = p('', 'bad');
  const again = () => odPage(tab);
  const decide = (r, decision) => (e) => {
    const item = e.currentTarget.closest('.item');
    return run(e.currentTarget, error, async () => {
      await api('POST', `/api/faculty/od/${r.id}`, { decision });
      haptic(20);
      toast(decision === 'approve' ? `OD approved for ${r.name}` : `OD rejected for ${r.name}`, decision === 'approve' ? '' : 'warn');
      await slideAway(item, again);
    });
  };
  const actions = (r) => (r.status === 'PENDING' ? [small('Approve', decide(r, 'approve'), '', 'check'), small('Reject', decide(r, 'reject'), 'danger', 'x')]
    : r.status === 'APPROVED' ? [confirmButton('Cancel OD', 'Tap again to cancel the OD', (b) => decide(r, 'reject')({ currentTarget: b }), 'small danger', 'x')]
      : [small('Approve', decide(r, 'approve'), 'ghost', 'check')]);
  show(header('On duty (OD)', home, 'Approved OD days count as attended. The Excel report shows where each student was.'),
    button('Give OD to students', () => open(giveOdPage), '', 'plus'),
    el('div', { class: 'tabs', role: 'tablist' }, ...[['PENDING', 'To approve'], ['APPROVED', 'Approved'], ['REJECTED', 'Rejected']].map(([k, text]) => {
      const b = small(`${text} (${lists[k].length})`, () => open(odPage, k), k === tab ? '' : 'off');
      b.setAttribute('aria-pressed', String(k === tab));
      return b;
    })),
    error,
    listCard(lists[tab].map((r) => row(`${r.name} (${r.registerNo})`,
      `${dates(r)} · ${r.place}${r.purpose ? ' · ' + r.purpose : ''} · Section ${r.section} · ${r.requestedBy === 'Student' ? 'asked by the student' : 'given by ' + r.requestedBy}${r.decidedBy && r.requestedBy === 'Student' ? ' · decided by ' + r.decidedBy : ''}`,
      OD_STATUS[r.status], ...actions(r))), 'briefcase', tab === 'PENDING' ? 'No OD requests to approve.' : 'Nothing here yet.'));
}
function giveOdPage(fill = {}) {
  const today = localDate();
  form([header('Give OD', () => open(odPage), 'For students away on college work: events, sports, symposiums. Approved at once.')], [
    ['registerNos', 'Register numbers (one or more, separated by commas)', { autocapitalize: 'characters', autocomplete: 'off', spellcheck: false, value: fill.registerNos ?? '', placeholder: '24CS0616, 24CS0697' }],
    ['from', 'From', { type: 'date', value: fill.from ?? today }],
    ['to', 'To', { type: 'date', value: fill.to ?? fill.from ?? today }],
    ['place', 'Where (college, venue or city)', { autocapitalize: 'words', placeholder: 'Anna University, Chennai' }],
    ['purpose', 'Purpose', { autocapitalize: 'sentences', required: false, placeholder: 'Symposium, sports meet...' }],
  ], 'Give OD', async (v) => {
    if (v.from && v.to && v.from > v.to) throw new Error('The "To" date cannot be before the "From" date.');
    const r = await api('POST', '/api/faculty/od', v);
    haptic(20);
    toast(`OD given to ${r.count} student${r.count === 1 ? '' : 's'}`);
    await odPage('APPROVED');
  });
}
/** Today on this phone, as YYYY-MM-DD */
const localDate = () => { const n = new Date(); return new Date(n.getTime() - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

// ---------- students ----------
async function studentsPage(section = 'ALL') {
  const [{ students }, items] = await Promise.all([api('GET', `/api/faculty/students?section=${encodeURIComponent(section)}`), sectionItems()]);
  const error = p('', 'bad');
  const pick = select('section', 'Section', items, section, (v) => open(studentsPage, v));
  const told = p('', 'warn center'); // the new password after a reset, until the page is left
  const resetPassword = (s) => confirmButton('Reset password', 'Tap again for a new password', (b) => run(b, error, async () => {
    const r = await api('POST', `/api/faculty/students/${s.id}/reset-password`);
    haptic(20);
    told.textContent = `New password for ${s.name} (${s.registerNo}): ${r.password}. Tell the student. They log in with it now.`;
    told.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }), 'small ghost', 'key');
  show(header('Students', home, `${students.length} student${students.length === 1 ? '' : 's'}`), card(...pick.nodes), error, told,
    listCard(students.map((s) => row(s.name, `${s.registerNo} · Section ${s.section} · attended ${s.attended ?? s.present} of ${s.workingDays} days${s.od ? ` (${s.od} OD)` : ''}${s.faceEnrolled ? '' : ' · face not enrolled'}${s.sameFaceAs?.length ? ` · same face as ${s.sameFaceAs.join(', ')}: reset the wrong one` : ''}${s.samePhoneAs?.length ? ` · same phone as ${s.samePhoneAs.join(', ')}` : ''}`,
      s.sameFaceAs?.length ? ['Same face', 'bad'] : s.samePhoneAs?.length ? ['Shared phone', 'warn'] : [`${s.percent}%`, !s.workingDays ? '' : s.percent >= 75 ? 'ok' : s.percent >= 60 ? 'warn' : 'bad'],
      ...(s.faceEnrolled ? [confirmButton('Reset face', 'Tap again to reset', (b) => run(b, error, async () => {
        await api('POST', `/api/faculty/students/${s.id}/reset-face`);
        toast(`Face reset for ${s.name}`, 'warn');
        await studentsPage(section);
      }), 'small danger', 'face')] : []), resetPassword(s))), 'users', 'No students yet.'));
}

// ---------- Excel export ----------
async function exportPage() {
  const [items, { window: w }] = await Promise.all([sectionItems(), api('GET', '/api/faculty/dashboard')]);
  const [fromL, from] = field('from', 'From', { type: 'date', value: w.today.slice(0, 8) + '01' });
  const [toL, to] = field('to', 'To', { type: 'date', value: w.today });
  const section = select('section', 'Section', items);
  const message = p('', 'bad');
  const ready = el('div');
  const go = button('Download Excel', () => run(go, message, async () => {
    if (!from.value || !to.value || from.value > to.value) throw new Error('Choose a valid date range.');
    const res = await download(`/api/faculty/export?from=${from.value}&to=${to.value}&section=${encodeURIComponent(section.value)}`);
    const name = res.headers.get('X-File-Name') || 'Attendance.xlsx';
    const blob = await res.blob();
    const file = new File([blob], name, { type: blob.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const save = () => {
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    };
    // Home-screen apps on iPhone cannot download, so they share the file instead (Save to Files, WhatsApp, mail...)
    const share = !inIosApp() && navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/.test(navigator.userAgent)
      ? button('Share or save file', () => navigator.share({ files: [file], title: name }).catch(() => {}), 'ghost', 'share') : null;
    if (!(navigator.standalone && share)) save();
    toast('Excel file ready');
    ready.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'status' }, el('span', { class: 'bubble ok' }, icon('check')),
      el('div', {}, el('strong', {}, name), p(`${Math.max(1, Math.round(blob.size / 1024))} KB`, 'soft'))),
    el('div', { class: 'actions' }, share, button('Download again', save, 'small ghost', 'download'))));
  }), '', 'download');
  show(header('Export Excel', home, 'Choose the dates and the section.'), card(fromL, from, toL, to, ...section.nodes, message, go), ready);
}
