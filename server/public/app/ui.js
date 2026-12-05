// Helpers shared by the student and faculty pages: building blocks, page changes with animation, server calls.
const screen = document.getElementById('screen');
let cancel = new AbortController(); // aborted when the screen changes, which stops cameras and refresh loops
export const signal = () => cancel.signal;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
// The app is laid out for phones, so pinch zoom is turned off (iPhone Safari ignores user-scalable=no). CSS touch-action stops double-tap zoom.
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

// ---------- building blocks ----------
export function el(tag, props = {}, ...children) {
  const { class: cls, on = {}, ...rest } = props;
  const e = Object.assign(document.createElement(tag), rest);
  if (cls) e.className = cls;
  for (const [k, f] of Object.entries(on)) e.addEventListener(k, f);
  e.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return e;
}
export const p = (text, cls = '') => el('p', { class: cls }, text);
export const card = (...nodes) => el('div', { class: 'card' }, ...nodes);

const ICONS = {
  student: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c0 1.5 3 3 6 3s6-1.5 6-3v-5"/>',
  faculty: '<path d="M3 4h18v11H3z"/><path d="M12 15v5M8 20h8M7 9h6"/>',
  qr: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2M14 18h2M18 18h2v2"/>',
  calendar: '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5c2 .6 3.5 2.3 3.5 5.5"/>',
  door: '<path d="M6 21V4h12v17M3 21h18M14 12h.01"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  logout: '<path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  wifi: '<path d="M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0M12 19h.01"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  stop: '<path d="M6 6h12v12H6z"/>',
  face: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M9 10h.01M15 10h.01M9 15c1.5 1.3 4.5 1.3 6 0"/>',
  expand: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  phone: '<path d="M7 2h10v20H7zM11 18h2"/>',
  share: '<path d="M12 3v12M8 7l4-4 4 4M5 12v8h14v-8"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M2 20h20"/>',
  sparkle: '<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/>',
};
export function icon(name, cls = '') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'icon ' + cls);
  s.innerHTML = ICONS[name] || '';
  return s;
}
/** A button. The text is in a span, so an icon can sit beside it. */
export function button(text, click, cls = '', iconName = '') {
  return el('button', { type: 'button', class: cls, on: { click } }, iconName ? icon(iconName) : null, el('span', { class: 'label' }, text));
}
/** A button for actions that cannot be undone: the first tap asks, the second tap does it. */
export function confirmButton(text, ask, action, cls = 'plain bad', iconName = '') {
  let timer = null;
  const b = button(text, () => {
    const label = b.querySelector('.label');
    if (timer) {
      clearTimeout(timer);
      timer = null;
      label.textContent = text;
      b.classList.remove('asking');
      action(b);
      return;
    }
    label.textContent = ask;
    b.classList.add('asking');
    haptic(15);
    timer = setTimeout(() => { timer = null; label.textContent = text; b.classList.remove('asking'); }, 5000);
  }, cls, iconName);
  return b;
}
export function pill(text, kind = '', live = false) {
  return el('span', { class: `pill ${kind}` }, live ? el('i', { class: 'dot' }) : null, text);
}
export function avatar(name = '?') {
  const words = name.replace(/\(.*?\)|<[^>]*>/g, ' ').match(/[\p{L}\p{N}]+/gu) || ['?'];
  const a = el('span', { class: 'avatar', ariaHidden: 'true' }, (words[0][0] + (words.length > 1 ? words.at(-1)[0] : '')).toUpperCase());
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  a.style.setProperty('--h', h);
  return a;
}
/** A round progress ring that fills up when it appears. */
export function ring(percent, caption = '') {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<circle class="track" cx="60" cy="60" r="52"/><circle class="value" cx="60" cy="60" r="52" pathLength="100"/>';
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  const r = el('div', { class: 'ring ' + (value >= 75 ? 'good' : value >= 60 ? 'mid' : 'low') },
    svg, el('div', { class: 'ring-text' }, countUp(el('strong'), value, '%'), caption ? el('small', {}, caption) : null));
  r.style.setProperty('--value', value);
  r.setAttribute('role', 'img');
  r.setAttribute('aria-label', `${value}% ${caption}`);
  return r;
}
/** Shows a number that counts up from 0. */
export function countUp(node, to, suffix = '') {
  const end = Number(to) || 0;
  const text = (n) => (Number.isInteger(end) ? Math.round(n) : n.toFixed(1)) + suffix;
  if (calm.matches || still || end === 0) { node.textContent = text(end); return node; }
  const t0 = performance.now();
  node.textContent = text(0);
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 800);
    node.textContent = text(end * (1 - (1 - k) ** 3));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return node;
}
export function empty(iconName, text) {
  return el('div', { class: 'empty' }, el('span', { class: 'bubble' }, icon(iconName)), p(text, 'soft'));
}
/** A big square menu button with an icon, a label and an optional number badge. */
export function tile(iconName, label, sub, click, badge = 0) {
  return el('button', { type: 'button', class: 'tile', on: { click } },
    el('span', { class: 'bubble' }, icon(iconName)), el('span', { class: 'label' }, label), sub ? el('small', {}, sub) : null,
    badge ? el('b', { class: 'badge' }, String(badge)) : null);
}
export const haptic = (pattern) => { try { navigator.vibrate?.(pattern); } catch {} };

export function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}
export function prettyDate(ymd) {
  return new Date(ymd + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

// ---------- theme and page header ----------
export function setTheme(role) {
  document.body.classList.toggle('faculty', role === 'faculty');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', role === 'faculty' ? '#0B8F6A' : '#2563EB');
}
export function brand() {
  return el('div', { class: 'brand' }, el('img', { src: 'icon.png', alt: '', width: 56, height: 56 }),
    el('div', {}, el('strong', {}, 'Presenz'), el('span', {}, 'Smart attendance in a few taps')));
}
/** Student / Faculty switch on the login pages. */
export function roleSwitch(current, onSwitch) {
  const box = el('div', { class: 'switch', role: 'tablist', ariaLabel: 'I am a' });
  box.dataset.role = current;
  for (const [role, text] of [['student', 'Student'], ['faculty', 'Faculty']]) {
    const b = el('button', { type: 'button', role: 'tab', class: 'switch-btn', on: { click: () => {
      if (box.dataset.role === role) return;
      box.dataset.role = role;
      haptic(10);
      setTimeout(() => onSwitch(role), calm.matches ? 0 : 150); // let the pill slide first
    } } }, icon(role), el('span', { class: 'label' }, text));
    b.setAttribute('aria-selected', String(role === current));
    box.append(b);
  }
  return box;
}
/** Page title with a Back button above it. */
export function header(title, onBack, sub = '') {
  return el('div', { class: 'page-head' },
    onBack ? el('button', { type: 'button', class: 'back-btn', on: { click: () => { goingBack(); onBack(); } } }, icon('back'), el('span', { class: 'label' }, 'Back')) : null,
    el('h1', {}, title), sub ? p(sub, 'soft') : null);
}
export function steps(now, total, text) {
  return el('div', { class: 'steps' }, el('div', { class: 'dots' }, ...Array.from({ length: total }, (_, i) => el('i', { class: i < now ? 'on' : '' }))),
    el('span', {}, `Step ${now} of ${total}: ${text}`));
}

// ---------- changing the screen ----------
let direction = 'in';
let shown = 0;
let still = false; // true while a page is drawn again with newer data: no animation, same scroll position
export const goingBack = () => { direction = 'back'; };
export function show(...nodes) {
  cancel.abort();
  cancel = new AbortController();
  const items = nodes.filter((n) => n !== null && n !== undefined && n !== false);
  items.forEach((n, i) => n.style?.setProperty('--i', Math.min(i, 6)));
  const y = window.scrollY;
  screen.replaceChildren(...items);
  if (still) {
    screen.className = 'still';
    window.scrollTo(0, y);
  } else {
    screen.className = '';
    void screen.offsetWidth; // restart the entrance animation
    screen.className = direction === 'back' ? 'enter-back' : 'enter';
    window.scrollTo(0, 0);
  }
  direction = 'in';
  still = false;
  shown++;
  return cancel.signal;
}
export const whenIdle = (f, delay = 0) => setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(() => f(), { timeout: 3000 }) : f()), delay);
function skeleton() {
  const bar = (cls) => el('div', { class: 'skeleton ' + cls });
  return [bar('title'), bar('line'), el('div', { class: 'card' }, bar('line'), bar('block')), el('div', { class: 'card' }, bar('line'), bar('line short'))];
}
let loadBar = null;
function loading(on) {
  loadBar ??= document.body.appendChild(el('div', { class: 'loadbar', ariaHidden: 'true' }));
  document.body.classList.toggle('loading', on);
}
/**
 * Opens a page. A page seen before opens at once with the data from last time, then is drawn again quietly
 * if the server has newer data. A loading shimmer shows if a new page is slow; if it fails, Try again shows.
 */
export function open(page, ...args) {
  const before = shown;
  const way = direction;
  const hits = [];
  const draw = (fromMemory) => {
    let result;
    memoryHits = fromMemory ? hits : null; // the page asks for its data at once, so only its own requests see this
    try { result = page(...args); } catch (e) { result = Promise.reject(e); } finally { memoryHits = null; }
    return Promise.resolve(result);
  };
  loading(true);
  const timer = setTimeout(() => {
    if (shown !== before) return;
    show(...skeleton());
    direction = way; // the real page keeps the same slide direction
  }, 160);
  const done = () => { clearTimeout(timer); loading(false); };
  draw(!page.live).then(async () => {
    done();
    if (!hits.length) return;
    const drawn = shown;
    const fresh = await Promise.all(hits.map((path) => request('GET', path).then((r) => r.text()).catch(() => null)));
    let newer = false;
    hits.forEach((path, i) => { if (fresh[i] !== null && fresh[i] !== memory.get(path)) { memory.set(path, fresh[i]); newer = true; } });
    if (newer && shown === drawn) {
      still = true;
      draw(true).catch(() => {}).finally(() => { still = false; });
    }
  }, (e) => {
    done();
    if (e.message === 'handled') return;
    direction = way;
    show(header('Something went wrong'), el('div', { class: 'card center' }, el('span', { class: 'bubble big bad' }, icon('wifi')), p(e.message, 'bad')),
      button('Try again', () => open(page, ...args), '', 'refresh'));
  });
}

// ---------- small messages at the top ----------
let toastBox = null;
export function toast(text, kind = '') {
  toastBox ??= document.body.appendChild(el('div', { class: 'toasts', role: 'status' }));
  const t = el('div', { class: 'toast ' + kind }, icon(kind === 'bad' ? 'x' : kind === 'warn' ? 'flag' : 'check'), el('span', {}, text));
  toastBox.append(t);
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 400);
  }, 2800);
}

// ---------- login state and server calls ----------
const memory = new Map(); // server answers (GET path -> JSON text), so pages seen before open at once
let memoryHits = null; // while a page opens from memory: the paths it took from memory
export const session = {
  get token() { return localStorage.getItem('token'); },
  get role() { return localStorage.getItem('role') || 'student'; },
  save(r) { memory.clear(); localStorage.setItem('token', r.token); localStorage.setItem('role', r.user.role); },
  clear() { memory.clear(); localStorage.removeItem('token'); },
  onExpired: () => {}, // set by app.js: shows the login page
};
export function deviceId() {
  let id = localStorage.getItem('device');
  if (!id) {
    id = 'web-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('device', id);
  }
  return id;
}

async function request(method, path, body) {
  const token = session.token;
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new Error('Cannot reach the server. Check your internet.'); }
  if (res.ok) return res;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) { session.clear(); session.onExpired(data.error); throw new Error('handled'); }
  throw Object.assign(new Error(data.error || `Server error (${res.status})`), { status: res.status });
}
export async function api(method, path, body) {
  if (method !== 'GET') {
    const answer = await (await request(method, path, body)).json();
    memory.clear(); // something changed on the server
    return answer;
  }
  if (memoryHits && memory.has(path)) {
    memoryHits.push(path);
    return JSON.parse(memory.get(path));
  }
  const text = await (await request(method, path)).text();
  memory.set(path, text);
  return JSON.parse(text);
}
/** Fetches pages' data in the background, so they open at once later. */
export function prefetch(...paths) {
  whenIdle(() => {
    for (const path of paths) {
      if (!memory.has(path)) request('GET', path).then((r) => r.text()).then((t) => memory.set(path, t)).catch(() => {});
    }
  }, 600);
}
export const download = (path) => request('GET', path);

/** Runs an action with its button busy and shows any problem in [box]. */
export async function run(btn, box, action) {
  btn.disabled = true;
  btn.classList.add('busy');
  box.textContent = '';
  try { await action(); } catch (e) {
    if (e.message !== 'handled') {
      box.textContent = e.message;
      box.classList.remove('shake');
      void box.offsetWidth;
      box.classList.add('shake');
      haptic([20, 40, 20]);
    }
  } finally { btn.disabled = false; btn.classList.remove('busy'); }
}
/** A label and an input. Password inputs get a show/hide button. Returns [label, input, node to put on the page]. */
export function field(key, label, props = {}) {
  const input = el('input', { id: 'f-' + key, required: true, autocapitalize: 'off', ...props });
  const l = el('label', { htmlFor: 'f-' + key }, label);
  if (props.type !== 'password') return [l, input, input];
  const eye = el('button', { type: 'button', class: 'eye', ariaLabel: 'Show password' }, icon('eye'));
  eye.addEventListener('click', () => {
    const hidden = input.type === 'password';
    input.type = hidden ? 'text' : 'password';
    eye.replaceChildren(icon(hidden ? 'eyeOff' : 'eye'));
    eye.ariaLabel = hidden ? 'Hide password' : 'Show password';
  });
  return [l, input, el('div', { class: 'pw' }, input, eye)];
}
/** A card with inputs and a submit button. [head] is a title or a list of nodes shown above the card. */
export function form(head, fields, submitText, onSubmit, ...extra) {
  const inputs = {};
  const error = p('', 'bad');
  const submit = el('button', { type: 'submit' }, el('span', { class: 'label' }, submitText));
  const f = el('form', { class: 'card', on: { submit: (e) => {
    e.preventDefault();
    const values = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.dataset.secret ? i.value : i.value.trim()]));
    run(submit, error, () => onSubmit(values));
  } } });
  for (const [key, label, props] of fields) {
    const [l, input, node] = field(key, label, props);
    if (props?.type === 'password') input.dataset.secret = '1';
    inputs[key] = input;
    f.append(l, node);
  }
  f.append(error, submit);
  show(...(typeof head === 'string' ? [el('h1', {}, head)] : head), f, ...extra);
}
export function select(key, label, items, chosen, onChange = () => {}) {
  const s = el('select', { id: 'f-' + key }, ...items.map(([value, text]) => el('option', { value, selected: String(value) === String(chosen) }, text)));
  s.addEventListener('change', () => onChange(s.value));
  return { nodes: [el('label', { htmlFor: 'f-' + key }, label), s], get value() { return s.value; } };
}
export function getLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Location is not available in this browser.'));
    navigator.geolocation.getCurrentPosition(
      ({ coords: c }) => resolve({ lat: c.latitude, lng: c.longitude, accuracy: c.accuracy }),
      (e) => reject(new Error(e.code === 1 ? 'Allow location for this site, with Precise Location on.' : 'Could not get your location. Try near a window.')),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 });
  });
}

// ---------- phone features ----------
const iosApp = () => window.webkit?.messageHandlers?.presenz; // the Presenz iPhone app (see ios/)
export const inIosApp = () => !!iosApp();
/** Keeps the screen on until [stop] is aborted (browser Wake Lock, or the Presenz iPhone app). */
export function keepAwake(stop) {
  let lock = null;
  const ask = () => {
    iosApp()?.postMessage({ keepAwake: true });
    navigator.wakeLock?.request('screen').then((l) => { if (stop.aborted) l.release(); else lock = l; }).catch(() => {});
  };
  ask();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ask(); }, { signal: stop });
  stop.addEventListener('abort', () => { lock?.release().catch(() => {}); iosApp()?.postMessage({ keepAwake: false }); });
}

let installEvent = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; });
/** A card that explains how to put Presenz on the home screen, or null when it is already an app. */
export function installCard() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone || inIosApp();
  if (standalone || localStorage.getItem('installHidden')) return null;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!ios && !installEvent && !/Android/.test(navigator.userAgent)) return null;
  const box = el('div', { class: 'card install' });
  const hide = button('Not now', () => { localStorage.setItem('installHidden', '1'); box.classList.add('leave'); setTimeout(() => box.remove(), 300); }, 'plain small');
  const how = ios ? 'Tap Share, then "Add to Home Screen".' : installEvent ? 'Open it like an app, full screen.' : 'Open the browser menu, then "Add to Home screen" or "Install app".';
  box.append(el('span', { class: 'bubble' }, icon('phone')), el('div', {}, el('strong', {}, 'Add Presenz to your home screen'), p(how, 'soft')),
    el('div', { class: 'actions' }, installEvent ? button('Install', async () => { installEvent.prompt(); await installEvent.userChoice.catch(() => {}); installEvent = null; box.remove(); }, 'small') : null, hide));
  return box;
}
