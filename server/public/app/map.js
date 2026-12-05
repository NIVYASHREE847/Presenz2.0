// Classroom area on a map: faculty draw a circle or a shape (polygon). Leaflet + OpenStreetMap tiles.
import { el, p, button, icon, getLocation, haptic, api } from './ui.js';

let leaflet = null;
function loadLeaflet() {
  leaflet ??= new Promise((resolve, reject) => {
    document.head.append(el('link', { rel: 'stylesheet', href: 'vendor/leaflet/leaflet.css' }));
    const script = el('script', { src: 'vendor/leaflet/leaflet.js' });
    script.onload = () => resolve(window.L);
    script.onerror = () => { leaflet = null; reject(new Error('Could not load the map. Check your internet and try again.')); };
    document.head.append(script);
  });
  return leaflet;
}

// ---------- the same geometry as the server (src/security.js) ----------
const RAD = Math.PI / 180;
export function distance(lat1, lng1, lat2, lng2) {
  const a = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lng2 - lng1) * RAD) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}
const toMetres = (lat, lng, lat0, lng0) => [(lng - lng0) * RAD * 6371000 * Math.cos(lat0 * RAD), (lat - lat0) * RAD * 6371000];
function outsidePolygon(lat, lng, points) {
  const [lat0, lng0] = points[0];
  const [px, py] = toMetres(lat, lng, lat0, lng0);
  const c = points.map(([a, b]) => toMetres(a, b, lat0, lng0));
  let inside = false, nearest = Infinity;
  for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    const [xi, yi] = c[i], [xj, yj] = c[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    const dx = xj - xi, dy = yj - yi, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((px - xi) * dx + (py - yi) * dy) / len)) : 0;
    nearest = Math.min(nearest, Math.hypot(px - (xi + t * dx), py - (yi + t * dy)));
  }
  return inside ? 0 : nearest;
}
function polygonArea(points) {
  const [lat0, lng0] = points[0];
  const c = points.map(([a, b]) => toMetres(a, b, lat0, lng0));
  let s = 0;
  for (let i = 0, j = c.length - 1; i < c.length; j = i++) s += c[j][0] * c[i][1] - c[i][0] * c[j][1];
  return Math.abs(s / 2);
}
const metres = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

/**
 * The area editor. [room] gives the starting area ({ lat, lng, radiusM, fence }, or null for a new classroom).
 * Returns { nodes, value() } once the map is ready. value() gives { lat, lng, radiusM, fence } or throws a message.
 * The map is removed when [stop] is aborted (the screen changes).
 */
export async function areaEditor(room, stop, { title = 'Classroom area', intro = 'Students can check in only inside this area. Draw it a little bigger than the room, because phone GPS can be off by 10-20 m.' } = {}) {
  const L = await loadLeaflet();
  let mode = room?.fence ? 'shape' : 'circle';
  let centre = room ? [room.lat, room.lng] : null;
  let radius = room?.radiusM ?? 40;
  let corners = room?.fence ? room.fence.points.map((c) => [...c]) : [];
  let me = null; // last location from "Use my location"

  const box = el('div', { class: 'map-box' });
  const map = L.map(box, { zoomControl: true, attributionControl: true }).setView(centre || [20.6, 78.9], centre ? 18 : 4);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap contributors', referrerPolicy: 'strict-origin-when-cross-origin', crossOrigin: false,
  }).addTo(map);
  const shapes = L.layerGroup().addTo(map); // circle or polygon, redrawn while dragging
  const handles = L.layerGroup().addTo(map); // draggable points
  const mine = L.layerGroup().addTo(map); // your position
  const resize = new ResizeObserver(() => map.invalidateSize()); // the map is built before it is on the screen
  resize.observe(box);
  stop.addEventListener('abort', () => { resize.disconnect(); map.remove(); });

  const info = p('', 'soft');
  const radiusText = el('strong', {}, `${radius} m`);
  const slider = el('input', { type: 'range', min: 10, max: 300, step: 5, value: Math.min(300, Math.max(10, radius)), id: 'f-radius', ariaLabel: 'Allowed distance in metres' });
  const radiusRow = el('div', { class: 'range-row' }, el('label', { htmlFor: 'f-radius' }, 'Allowed distance: ', radiusText), slider);
  const check = p('', 'soft');
  const handleIcon = (cls) => L.divIcon({ className: 'handle ' + cls, iconSize: [26, 26], iconAnchor: [13, 13] });

  function drawShapes() {
    shapes.clearLayers();
    if (mode === 'circle' && centre) L.circle(centre, { radius, className: 'area' }).addTo(shapes);
    if (mode === 'shape' && corners.length >= 2) (corners.length >= 3 ? L.polygon : L.polyline)(corners, { className: 'area' }).addTo(shapes);
    if (mode === 'circle') info.textContent = centre ? `Circle of ${radius} m around the centre. Drag the centre or tap the map to move it.` : 'Tap "Use my location" inside the classroom, or tap the map to set the centre.';
    else info.textContent = corners.length >= 3 ? `${corners.length} corners · about ${Math.round(polygonArea(corners))} m². Drag a corner to adjust it.` : `Tap the map at each corner of the classroom (${corners.length} of at least 3).`;
  }
  function drawHandles() {
    handles.clearLayers();
    const pins = mode === 'circle' ? (centre ? [centre] : []) : corners;
    pins.forEach((pin, i) => {
      const m = L.marker(pin, { draggable: true, icon: handleIcon(mode === 'circle' ? 'centre' : 'corner'), keyboard: false }).addTo(handles);
      m.on('drag', (e) => {
        const { lat, lng } = e.target.getLatLng();
        if (mode === 'circle') centre = [lat, lng]; else corners[i] = [lat, lng];
        drawShapes();
      });
      m.on('dragend', () => haptic(10));
    });
    drawShapes();
  }
  map.on('click', (e) => {
    const point = [e.latlng.lat, e.latlng.lng];
    if (mode === 'circle') centre = point;
    else if (corners.length < 40) corners.push(point);
    haptic(10);
    drawHandles();
  });
  slider.addEventListener('input', () => { radius = Number(slider.value); radiusText.textContent = `${radius} m`; drawShapes(); });

  const error = p('', 'bad');
  const locate = button('Use my location', async () => {
    locate.disabled = true;
    locate.classList.add('busy');
    error.textContent = '';
    try {
      me = await getLocation();
      mine.clearLayers();
      L.circle([me.lat, me.lng], { radius: me.accuracy, className: 'me-area', interactive: false }).addTo(mine);
      L.circleMarker([me.lat, me.lng], { radius: 7, className: 'me-dot', interactive: false }).addTo(mine);
      map.setView([me.lat, me.lng], 19);
      if (mode === 'circle' && !centre) centre = [me.lat, me.lng];
      drawHandles();
      check.className = me.accuracy > 30 ? 'warn' : 'ok';
      check.textContent = `Your location: ±${Math.round(me.accuracy)} m${me.accuracy > 30 ? '. Not exact: go near a window or outside and try again.' : ''}`;
    } catch (e) { error.textContent = e.message; } finally { locate.disabled = false; locate.classList.remove('busy'); }
  }, 'small ghost', 'pin');
  // Another way to draw: walk to each corner of the room and tap this
  const here = button('Add my spot', async () => {
    here.disabled = true;
    error.textContent = '';
    try {
      const l = await getLocation();
      corners.push([l.lat, l.lng]);
      map.setView([l.lat, l.lng], Math.max(map.getZoom(), 18));
      check.className = l.accuracy > 30 ? 'warn' : 'ok';
      check.textContent = `Corner added (±${Math.round(l.accuracy)} m).`;
      drawHandles();
    } catch (e) { error.textContent = e.message; } finally { here.disabled = false; }
  }, 'small ghost', 'plus');
  const undo = button('Undo', () => { corners.pop(); drawHandles(); }, 'small ghost', 'back');
  const clear = button('Clear', () => { corners = []; drawHandles(); }, 'small danger', 'trash');
  const test = button('Am I inside?', async () => {
    test.disabled = true;
    try {
      const l = await getLocation();
      const v = value();
      const out = v.fence ? outsidePolygon(l.lat, l.lng, v.fence.points) : Math.max(0, distance(l.lat, l.lng, v.lat, v.lng) - v.radiusM);
      const ok = out <= Math.min(l.accuracy, 25);
      check.className = ok ? 'ok' : 'bad';
      check.textContent = ok ? `Inside the area (±${Math.round(l.accuracy)} m). Students here can check in.` : `${metres(out)} outside the area (±${Math.round(l.accuracy)} m).`;
      haptic(ok ? 20 : [20, 40, 20]);
    } catch (e) { check.className = 'bad'; check.textContent = e.message; } finally { test.disabled = false; }
  }, 'small ghost', 'check');

  const shapeTools = el('div', { class: 'tools three' }, here, undo, clear);

  // A place from Google Maps: a shared link (Share > Copy link) or the numbers shown after pressing and holding a spot
  const link = el('input', { id: 'f-maplink', placeholder: 'Google Maps link or 13.0201, 80.1053', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, required: false });
  const go = button('Go', async () => {
    const text = link.value.trim();
    if (!text) return;
    go.disabled = true;
    go.classList.add('busy');
    error.textContent = '';
    try {
      const at = await api('POST', '/api/faculty/map-link', { text });
      const point = [at.lat, at.lng];
      if (mode === 'circle') centre = point;
      map.setView(point, 18);
      drawHandles();
      check.className = 'ok';
      check.textContent = `Place from the link: ${at.lat.toFixed(6)}, ${at.lng.toFixed(6)}${mode === 'shape' ? '. Now tap the corners around it.' : ''}`;
      haptic(15);
    } catch (e) { if (e.message !== 'handled') error.textContent = e.message; } finally { go.disabled = false; go.classList.remove('busy'); }
  }, 'small', 'next');
  link.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } });
  const linkRow = [el('label', { htmlFor: 'f-maplink' }, 'Or paste a place from Google Maps'), el('div', { class: 'link-row' }, link, go)];
  const tabs = el('div', { class: 'tabs', role: 'tablist' });
  function setMode(m) {
    mode = m;
    for (const b of tabs.children) {
      const on = b.dataset.mode === m;
      b.classList.toggle('off', !on);
      b.setAttribute('aria-pressed', String(on));
    }
    radiusRow.hidden = m !== 'circle';
    shapeTools.hidden = m !== 'shape';
    if (m === 'shape' && !corners.length && centre) map.setView(centre, Math.max(map.getZoom(), 18));
    drawHandles();
  }
  for (const [m, text, ic] of [['circle', 'Circle', 'pin'], ['shape', 'Draw shape', 'edit']]) {
    const b = button(text, () => setMode(m), 'small', ic);
    b.dataset.mode = m;
    tabs.append(b);
  }
  setMode(mode);

  function value() {
    if (mode === 'circle') {
      if (!centre) throw new Error('Set the classroom area: tap "Use my location" or tap the map.');
      return { lat: centre[0], lng: centre[1], radiusM: radius, fence: null };
    }
    if (corners.length < 3) throw new Error('Draw the classroom area: tap at least 3 corners on the map.');
    const lat = corners.reduce((s, c) => s + c[0], 0) / corners.length;
    const lng = corners.reduce((s, c) => s + c[1], 0) / corners.length;
    const far = Math.max(...corners.map(([a, b]) => distance(lat, lng, a, b)));
    return { lat, lng, radiusM: Math.min(1000, Math.max(5, Math.ceil(far))), fence: { type: 'polygon', points: corners } };
  }

  return {
    nodes: [el('div', { class: 'status' }, el('span', { class: 'bubble' }, icon('pin')), p(title, 'big')),
      p(intro, 'soft'),
      tabs, box, info, radiusRow, el('div', { class: 'tools' }, locate, test), shapeTools, ...linkRow, check, error],
    value,
    locate: () => locate.click(),
  };
}
