// Presenz web app: student pages and start (iPhone, iPad, Android and any modern browser).
import { scanQr, captureFace, prefetchModels } from './face.js';
import { el, p, button, card, show, form, api, session, deviceId, open, getLocation, signal as currentSignal, icon, pill, ring, avatar, empty, header,
  brand, roleSwitch, setTheme, steps, greeting, prettyDate, haptic, installCard, toast, whenIdle, quietly, confirmButton, run, bigTitle, googleButton, googleConfig } from './ui.js';
import { facultyLogin, facultyHome } from './faculty.js';

// ---------- first start: three short slides ----------
function onboarding() {
  setTheme('student');
  const finish = () => { localStorage.setItem('onboarded', '1'); haptic(10); login(); };
  const at = (style, node) => { node.style = style; return node; };
  const chip = (iconName, text, bg, color) => el('span', { class: 'chip' }, at(`background:${bg};color:${color}`, el('i', {}, icon(iconName))), text);
  const windowText = el('span', {}, 'in the morning window');
  const from = el('b', {}, '7:50');
  const to = el('small', {}, 'Morning window');
  const slides = [
    [el('div', { class: 'art' },
      at('left:6%;top:40px;transform:rotate(-13deg)', el('div', { class: 'pass back' })),
      at('right:6%;top:22px;transform:rotate(9deg)', el('div', { class: 'pass mid' })),
      at('left:calc(50% - 115px);top:30px;transform:rotate(-3deg)', el('div', { class: 'pass front' },
        el('small', {}, 'Student pass'), el('strong', {}, 'Morning', el('br'), 'attendance'), p('II CSE – A · Room 204', 'soft'),
        el('div', { class: 'cut' }), el('small', {}, 'Checked in'), el('div', { class: 'time' }, '7:53'),
        el('span', { class: 'stamp' }, icon('check'), 'PRESENT')))),
     el('h1', {}, 'Show up. We handle the ', el('em', {}, 'register.')),
     p('Scan the class QR and take a quick face check. Your attendance is in, in under 10 seconds.')],
    [el('div', { class: 'art' }, el('div', { class: 'orbit' }, el('span', { class: 'ringline' }), el('div', { class: 'phone' }, el('div', {}, icon('qr'))),
      at('left:0;top:14%', chip('qr', 'QR scanned', 'var(--sky)', '#0E1B2B')),
      at('right:0;top:44%', chip('pin', 'In the room', 'var(--ok-bg)', 'var(--ok)')),
      at('left:4%;bottom:8%', chip('face', 'Face matched', 'var(--lilac-l)', 'var(--lilac-d)')))),
     el('h1', {}, 'Scan. Smile. ', el('em', {}, 'Done.')),
     p('Three quiet checks: the class QR, your place in the room and your face. Nobody can mark for a friend.')],
    [el('div', { class: 'art' }, el('div', { class: 'clock' }, from, to)),
     el('h1', {}, 'One check-in, ', el('em', {}, 'every morning.')),
     el('p', {}, 'Mark your attendance ', windowText, '. The server’s clock decides, so changing your phone’s time will not help.')],
  ].map((kids) => el('section', { class: 'onb-slide' }, ...kids));
  // the real window from the server (it can be changed by the college)
  fetch('/api/health').then((r) => r.json()).then(({ window: w }) => {
    if (!w?.start) return;
    from.textContent = w.start.replace(/^0/, '');
    to.textContent = 'until ' + w.end.replace(/^0/, '');
    windowText.textContent = `between ${w.start.replace(/^0/, '')} and ${w.end.replace(/^0/, '')}`;
  }).catch(() => {});

  const track = el('div', { class: 'onb-track' }, ...slides);
  const dots = el('div', { class: 'dots', ariaHidden: 'true' }, ...slides.map(() => el('i')));
  const back = button('', () => go(i - 1), 'round', 'back');
  back.ariaLabel = 'Back';
  const next = button('Next', () => (i === slides.length - 1 ? finish() : go(i + 1)), 'cta clear', 'arrow');
  let i = 0;
  function go(n) {
    i = Math.max(0, Math.min(slides.length - 1, n));
    track.style.transform = `translateX(${-i * 100}%)`;
    slides.forEach((s, k) => s.classList.toggle('on', k === i));
    [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i));
    back.hidden = i === 0;
    next.querySelector('.label').textContent = i === slides.length - 1 ? 'Let’s start' : 'Next';
    haptic(8);
  }
  let x0 = null;
  track.addEventListener('pointerdown', (e) => { x0 = e.clientX; });
  track.addEventListener('pointerup', (e) => {
    if (x0 === null) return;
    const dx = e.clientX - x0;
    x0 = null;
    if (Math.abs(dx) > 50) go(i + (dx < 0 ? 1 : -1));
  });
  show(el('div', { class: 'onb' },
    el('div', { class: 'onb-top' }, button('Skip', finish, 'skip')),
    track,
    el('div', { class: 'onb-foot' }, dots, back, next)));
  go(0);
}

// ---------- login and sign-up ----------
function login(message) {
  setTheme('student');
  localStorage.setItem('role', 'student');
  const googleError = p('', 'bad');
  form([el('div', { class: 'auth-hero' }, bigTitle('Welcome', 'back'), p('Sign in to mark your morning attendance.'))], [
    ['loginId', 'Register number', { autocapitalize: 'characters', autocomplete: 'username', lead: 'idcard', placeholder: '24CS0616' }],
    ['password', 'Password', { type: 'password', autocomplete: 'current-password', lead: 'lock', placeholder: '••••••••' }],
  ], { text: 'Sign in', icon: 'arrow', sheet: true,
    before: [message ? p(message, 'warn center') : null, roleSwitch('student', () => facultyLogin()),
      googleButton('Continue with Google', async (idToken) => {
        session.save(await api('POST', '/api/auth/google', { role: 'student', idToken, deviceHash: deviceId() }));
        await home();
      }, googleError), googleError, el('div', { class: 'or' }, el('span', {}, 'or with register number'))],
    after: [el('div', { class: 'after-form' }, el('button', { type: 'button', class: 'plain', on: { click: signup } }, 'New here?', el('b', {}, 'Create account')))],
  }, async (v) => {
    const r = await api('POST', '/api/auth/login', { role: 'student', ...v, deviceHash: deviceId() });
    session.save(r);
    await home();
  });
  document.body.classList.add('auth-page');
}
function signup() {
  whenIdle(prefetchModels, 800); // start the download while the form is filled in
  form([header(el('span', {}, 'Create ', el('em', {}, 'account')), login), steps(1, 2, 'your details')], [
    ['name', 'Full name', { autocapitalize: 'words', autocomplete: 'name' }],
    ['registerNo', 'Register number', { autocapitalize: 'characters' }],
    ['department', 'Department', { autocapitalize: 'characters' }],
    ['section', 'Section', { autocapitalize: 'characters' }],
    ['password', 'Password (at least 6 characters)', { type: 'password', minLength: 6, autocomplete: 'new-password' }],
    ['confirm', 'Password again', { type: 'password', autocomplete: 'new-password' }],
  ], 'Next: capture my face', async ({ confirm, ...v }) => {
    if (v.password !== confirm) throw new Error('Passwords do not match.');
    faceScreen('Face enrolment', 3, async (faceEmbeddings) => {
      const r = await api('POST', '/api/auth/signup/student', { ...v, faceEmbeddings, deviceHash: deviceId() });
      session.save(r);
      toast('Account created. Welcome!');
      await home();
    }, signup, steps(2, 2, 'your face'));
  }, button('I already have an account', () => login(), 'plain'));
  document.body.classList.add('blend-page');
}

// ---------- camera screens ----------
function cameraScreen(title, kind, work, onBack, extra = null) {
  const video = el('video', { playsInline: true, muted: true, autoplay: true });
  const text = el('span', {}, '');
  const message = el('div', { class: 'say', role: 'status' }, el('i', { class: 'spinner' }), text);
  const again = button('Try again', () => start(), '', 'refresh');
  again.hidden = true;
  show(header(title, onBack), extra, el('div', { class: 'camera ' + kind }, video), message, again);
  const signal = currentSignal();
  const say = (t) => {
    if (text.textContent === t) return;
    text.textContent = t;
    message.classList.remove('tick');
    void message.offsetWidth;
    message.classList.add('tick');
  };
  async function start() {
    again.hidden = true;
    message.classList.remove('bad');
    try { await work(video, signal, say); } catch (e) {
      if (signal.aborted || e.message === 'handled') return;
      message.classList.add('bad');
      say(e.message);
      haptic([20, 40, 20]);
      again.hidden = false;
    }
  }
  start();
}
function faceScreen(title, needed, onDone, onBack, extra = null) {
  cameraScreen(title, 'mirror', async (video, signal, say) => {
    const faces = await captureFace(video, needed, signal, say);
    say('Checking with the server...');
    await onDone(faces);
  }, onBack, extra);
}

// ---------- dashboard ----------
async function home(fresh) {
  const d = fresh || await api('GET', '/api/student/dashboard'); // [fresh]: data already fetched by a live update
  const { user, window: w, today, stats } = d;
  setTheme('student');
  const look = today.marked && (today.status !== 'REJECTED' || !d.onDuty)
    ? { PRESENT: ['ok', 'check', `Present - marked at ${today.time.slice(0, 5)}`], FLAGGED: ['warn', 'clock', 'Waiting for faculty review'] }[today.status] || ['bad', 'x', 'Rejected by faculty']
    : d.onDuty ? ['od', 'briefcase', `On duty today: ${d.onDuty.place}`]
      : { OPEN: ['', 'qr', 'Not marked yet'], NOT_STARTED: ['', 'clock', `Opens at ${w.start}`] }[w.state] || ['bad', 'clock', 'Closed for today'];
  const mark = button('Mark attendance', checkIn, '', 'qr');
  mark.disabled = today.marked || !w.open || !user.faceEnrolled || !d.webCheckin;
  const why = today.marked ? null : !user.faceEnrolled ? 'Enrol your face first.' : !d.webCheckin ? 'Web check-in is turned off by your college.' : null;
  const words = { PRESENT: ['Present', 'ok'], OD: ['On duty', 'od'], FLAGGED: ['In review', 'warn'], REJECTED: ['Rejected', 'bad'], ABSENT: ['Absent', 'bad'] };
  const gone = show(
    el('div', { class: 'hello' }, avatar(user.name), el('div', {}, p(greeting() + ',', 'soft'), el('h1', {}, `Hello, ${user.name}`))),
    p(`${user.registerNo} · ${user.department} · Section ${user.section}`, 'soft'),
    el('div', { class: 'card hero' },
      el('div', { class: 'status' }, el('span', { class: 'bubble big ' + look[0] }, icon(look[1])),
        el('div', {}, p(look[2], 'big ' + look[0]), p(`Window ${w.start} - ${w.end} · now ${w.serverTime.slice(0, 5)}`, 'soft'))),
      mark, why ? p(why, 'warn') : null,
      today.marked ? null : p(d.onDuty ? 'Back in class? You can still mark attendance.' : 'You need: the QR code on the faculty screen, your location (GPS) and your face.', 'soft')),
    user.faceEnrolled ? null : button('Enrol my face', () => faceScreen('Face enrolment', 3, async (faceEmbeddings) => {
      await api('POST', '/api/student/face', { faceEmbeddings });
      toast('Face saved');
      await home();
    }, goHome), 'ghost', 'face'),
    user.email ? null : linkGoogleCard(),
    card(el('div', { class: 'stats' }, ring(stats.percent, 'attendance'),
      el('div', { class: 'numbers' }, p('Your attendance', 'soft'), p(`${stats.attended ?? stats.present} of ${stats.workingDays} days`, 'big'),
        stats.od ? p(`${stats.present} in class + ${stats.od} on duty (OD)`, 'soft') : null,
        stats.workingDays ? pill(stats.percent >= 75 ? 'On track' : 'Below 75%', stats.percent >= 75 ? 'ok' : 'warn') : null))),
    button('On duty (OD)', () => open(odPage), 'ghost', 'briefcase'),
    el('h2', {}, 'Recent days'),
    el('div', { class: 'card history' }, ...(d.history.length
      ? d.history.map((h) => el('div', { class: 'row' },
        el('span', {}, prettyDate(h.date), h.place ? el('small', {}, `${h.status === 'OD' ? 'At OD' : 'At academics'}: ${h.place}${h.time ? ' · ' + h.time.slice(0, 5) : ''}`) : null),
        pill(...words[h.status])))
      : [empty('calendar', 'No sessions yet.')])),
    installCard(),
    button('Refresh', goHome, 'plain', 'refresh'),
    button('Log out', () => { session.clear(); login(); }, 'plain', 'logout'),
  );
  if (user.faceEnrolled && w.open && !today.marked) whenIdle(prefetchModels, 2500); // get the face check ready for check-in
  if (today.status === 'FLAGGED') watchReview(gone, (now) => quietly(() => home(now)));
  // coming back to the app (or tab) shows the latest data
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) return;
    try {
      const now = await api('GET', '/api/student/dashboard');
      if (!gone.aborted) quietly(() => home(now));
    } catch { /* the next refresh will try again */ }
  }, { signal: gone });
}

// While a check-in waits for the faculty's decision, asks the server every few seconds and reports the decision at once.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function watchReview(stop, onDecided) {
  while (!stop.aborted) {
    await sleep(document.hidden ? 15_000 : 5_000);
    if (stop.aborted) return;
    try {
      const now = await api('GET', '/api/student/dashboard');
      if (stop.aborted || now.today.status === 'FLAGGED') continue;
      if (now.today.status === 'PRESENT') { toast('Approved by your faculty: you are present'); haptic([30, 50, 30]); } else { toast('Your check-in was rejected by your faculty', 'bad'); haptic([20, 40, 20]); }
      onDecided(now);
      return;
    } catch (e) { if (e.message === 'handled') return; } // no internet for a moment: try again
  }
}
const goHome = () => open(home);
// Students sign in with a register number; linking their college Google account once lets them use "Continue with Google".
function linkGoogleCard() {
  const error = p('', 'bad');
  const box = card(el('div', { class: 'status' }, el('span', { class: 'bubble' }, icon('sparkle')),
    el('div', {}, el('strong', {}, 'Sign in faster with Google'), p('Link your college Google account once.', 'soft'))),
  error, googleButton('Link Google account', async (idToken) => {
    await api('POST', '/api/student/google', { idToken });
    toast('Google account linked');
    await home();
  }, error));
  googleConfig().then((c) => { if (!c.enabled) box.remove(); });
  return box;
}

// ---------- on duty (OD) ----------
// Away for college work (an event, a sports meet...)? Ask your faculty for OD. Approved OD days count as attended.
const OD_WORDS = { PENDING: ['Waiting', 'warn'], APPROVED: ['Approved', 'od'], REJECTED: ['Rejected', 'bad'] };
const localDate = () => { const n = new Date(); return new Date(n.getTime() - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
async function odPage() {
  const { requests } = await api('GET', '/api/student/od');
  const error = p('', 'bad');
  const today = localDate();
  const list = card(...(requests.length ? requests.map((r) => el('div', { class: 'item' },
    el('div', { class: 'row' }, el('div', {}, el('strong', {}, r.from === r.to ? prettyDate(r.from) : `${prettyDate(r.from)} - ${prettyDate(r.to)} (${r.days} days)`),
      p(`${r.place}${r.purpose ? ' · ' + r.purpose : ''}${r.decidedBy ? ` · ${r.status === 'APPROVED' ? 'approved' : 'rejected'} by ${r.decidedBy}` : r.requestedBy !== 'Student' ? ` · given by ${r.requestedBy}` : ''}`, 'soft')),
    pill(...OD_WORDS[r.status])),
    r.status === 'PENDING' ? el('div', { class: 'actions' }, confirmButton('Cancel request', 'Tap again to cancel', (b) => run(b, error, async () => {
      await api('DELETE', `/api/student/od/${r.id}`);
      toast('OD request cancelled', 'warn');
      await odPage();
    }), 'small ghost', 'x')) : null))
    : [empty('briefcase', 'No OD requests yet.')]));
  form([header('On duty (OD)', goHome, 'Away for college work (an event, a sports meet...)? Ask your faculty for OD. Approved OD days count as attended.')], [
    ['from', 'From', { type: 'date', value: today }],
    ['to', 'To', { type: 'date', value: today }],
    ['place', 'Where will you be? (college, venue or city)', { autocapitalize: 'words', placeholder: 'Anna University, Chennai' }],
    ['purpose', 'Purpose', { autocapitalize: 'sentences', placeholder: 'Paper presentation, sports meet...' }],
  ], 'Send OD request', async (v) => {
    if (v.from > v.to) throw new Error('The "To" date cannot be before the "From" date.');
    await api('POST', '/api/student/od', v);
    haptic(20);
    toast('OD request sent to your faculty');
    await odPage();
  }, error, el('h2', {}, 'My OD requests'), list);
}

// ---------- check-in: location, QR, face ----------
function result(title, kind, text) {
  const mark = el('div', { class: 'mark ' + kind }, icon({ ok: 'check', warn: 'clock', bad: 'x' }[kind]));
  if (kind === 'ok') {
    const colours = ['#22C55E', '#06B6D4', '#F59E0B', '#EC4899', '#6366F1'];
    for (let i = 0; i < 18; i++) { // a little burst of confetti
      const a = (i / 18) * Math.PI * 2, d = 70 + Math.random() * 50;
      const c = el('i', { class: 'confetti' });
      c.style.setProperty('--x', `calc(-50% + ${Math.cos(a) * d}px)`);
      c.style.setProperty('--y', `calc(-50% + ${Math.sin(a) * d}px)`);
      c.style.setProperty('--r', `${Math.random() * 360}deg`);
      c.style.background = colours[i % colours.length];
      mark.append(c);
    }
  }
  haptic(kind === 'ok' ? [30, 50, 30] : kind === 'warn' ? 40 : [20, 40, 20]);
  const waiting = kind === 'warn' ? p('This page updates by itself when your faculty decides.', 'soft center live-note') : null;
  const gone = show(el('h1', {}, 'Mark attendance'), el('div', { class: 'card result' }, mark, p(title, 'big ' + kind), p(text, 'soft'), waiting), button('Done', goHome));
  if (kind === 'warn') {
    watchReview(gone, (now) => (now.today.status === 'PRESENT'
      ? result('Approved by your faculty', 'ok', `You are marked present${now.today.time ? ` (checked in at ${now.today.time.slice(0, 5)})` : ''}.`)
      : result('Rejected by your faculty', 'bad', 'Your check-in was not accepted. Talk to your faculty if this is wrong.')));
  }
}
function checkIn() {
  cameraScreen('Scan classroom QR', 'qr', async (video, signal, say) => {
    say('Finding your exact location (GPS)...');
    const evidence = { ...(await getLocation()), noWifi: true, isMock: false, deviceHash: deviceId() };
    if (signal.aborted) return;
    say("Scan the QR code on the faculty's screen");
    const qrToken = await scanQr(video, signal);
    haptic(25);
    say('Checking with the server...');
    const pre = await api('POST', '/api/student/precheck', { ...evidence, qrToken });
    if (pre.status !== 'OK') return result('Not marked', 'bad', pre.reason);
    faceScreen(pre.classroom, 1, async ([faceEmbedding]) => {
      const r = await api('POST', '/api/student/attendance', { ...evidence, ticket: pre.ticket, faceEmbedding, liveness: { passed: true, method: 'blink+head-turn' } });
      if (r.status === 'PRESENT') result('Attendance marked!', 'ok', `Recorded at ${r.time.slice(0, 5)} in ${r.classroom}.`);
      else if (r.status === 'FLAGGED') result('Sent for faculty review', 'warn', r.reason);
      else result('Not marked', 'bad', r.reason);
    }, goHome);
  }, goHome);
}

session.onExpired = (message) => (session.role === 'faculty' ? facultyLogin(message) : login(message));
document.addEventListener('presenz:student', () => login());
setTheme(session.role);
if (!session.token) (localStorage.getItem('onboarded') ? session.onExpired() : onboarding());
else if (session.role === 'faculty') open(facultyHome);
else goHome();
