// Spur – Desktop-Oberfläche (Schritt 1: Anmeldung, Mitarbeiter, Einstellungen)

import { canPickFolder, rememberedFolder, pickFolder, ensureWrite, planExport, writePlan, buildZip } from './foto-export.js';

const $ = (id) => document.getElementById(id);

let token = null;
let me = null;

// --- Hilfen ---------------------------------------------------------------
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

function storage(op, key, value) {
  try {
    if (op === 'get') return localStorage.getItem(key);
    if (op === 'set') localStorage.setItem(key, value);
    if (op === 'del') localStorage.removeItem(key);
  } catch {
    return null;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) {
    signOutLocally();
    throw new Error('Bitte neu anmelden');
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `Fehler ${res.status}`), { data });
  return data;
}

// Zahl aus Eingabe lesen, auch mit deutschem Komma ("2,5").
function num(value) {
  const s = String(value ?? '').trim().replace(',', '.');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
const showNum = (n) => (n == null ? '' : String(n).replace('.', ','));

// Google Maps liefert Koordinaten als ein Text wie „47.96138, 11.30548“. Wird so etwas ins Feld Breite
// eingefügt, teilen wir es auf Breite und Länge auf.
function splitPair(text) {
  const s = String(text ?? '').trim();
  let m = s.match(/^(-?\d+\.\d+)\s*[,;]\s*(-?\d+\.\d+)$/); // Google-Schreibweise mit Punkten: 47.96, 11.30
  if (!m) m = s.match(/^(-?\d+,\d+)\s+(-?\d+,\d+)$/); // deutsche Schreibweise mit Leerzeichen: 47,96 11,30
  if (!m) m = s.match(/^(-?\d+(?:[.,]\d+)?)\s*[;/]\s*(-?\d+(?:[.,]\d+)?)$/);
  return m ? [m[1].replace('.', ','), m[2].replace('.', ',')] : null;
}
const isLink = (v) => /^https?:\/\//i.test(String(v ?? '').trim());

// Holt Breite und Länge aus einem Google-Maps-Link (der Server öffnet den Link).
async function fillFromLink(url, latEl, lngEl, say) {
  say?.('Liest die Position aus dem Link …', 'hint');
  try {
    const r = await api(`/maplink?url=${encodeURIComponent(url.trim())}`);
    latEl.value = showNum(Number(r.lat.toFixed(6)));
    lngEl.value = showNum(Number(r.lng.toFixed(6)));
    say?.('Position aus dem Link übernommen ✓', 'ok');
    return true;
  } catch (ex) {
    say?.(ex.message, 'error');
    return false;
  }
}

// Ins Feld Breite darf man einfügen: einen Google-Maps-Link, oder „47.96, 11.30“ in einem Stück.
function watchPair(latEl, lngEl, say) {
  let last = latEl.value; // Wert vor dem Einfügen, falls der Link nicht funktioniert
  latEl.addEventListener('input', () => {
    const v = latEl.value.trim();
    if (isLink(v)) {
      latEl.value = last;
      fillFromLink(v, latEl, lngEl, say).then(() => { last = latEl.value; });
      return;
    }
    const pair = splitPair(v);
    if (pair) {
      latEl.value = pair[0];
      lngEl.value = pair[1];
    }
    last = latEl.value;
  });
}

// Ein Feld „Position“: Google-Maps-Link ODER „47.96138, 11.30548“ in einem Stück einfügen.
// Breite und Länge werden darunter ausgefüllt; der Link „In Google Maps prüfen“ zeigt den Punkt.
function positionBox(latEl, lngEl, say, onSet) {
  const input = h('input', { type: 'text', placeholder: 'Link oder Koordinaten aus Google Maps hier einfügen', autocomplete: 'off', style: 'max-width:none' });
  const check = h('a', { class: 'hint', target: '_blank', rel: 'noopener', style: 'display:none' }, 'In Google Maps prüfen ↗');
  const refresh = () => {
    const la = num(latEl.value);
    const ln = num(lngEl.value);
    const ok = la != null && ln != null && !Number.isNaN(la) && !Number.isNaN(ln);
    check.style.display = ok ? '' : 'none';
    if (ok) check.href = `https://www.google.com/maps?q=${la},${ln}`;
  };
  const apply = async () => {
    const v = input.value.trim();
    if (!v) return;
    if (isLink(v)) {
      if (await fillFromLink(v, latEl, lngEl, say)) { input.value = ''; onSet?.(); }
    } else {
      const pair = splitPair(v);
      if (pair) {
        latEl.value = pair[0];
        lngEl.value = pair[1];
        input.value = '';
        say?.('Position übernommen ✓', 'ok');
        onSet?.();
      } else {
        say?.('Das ist weder ein Link noch Koordinaten. Beispiel: 47.96138, 11.30548', 'error');
      }
    }
    refresh();
  };
  input.addEventListener('input', () => {
    const v = input.value.trim();
    if (isLink(v) || splitPair(v)) apply();
  });
  input.addEventListener('change', apply);
  latEl.addEventListener('input', refresh);
  lngEl.addEventListener('input', refresh);
  refresh();
  const box = h('div', {}, h('label', {}, 'Position'), input, check);
  box.refresh = refresh;
  return box;
}

function openDialog(...content) {
  const d = $('dialog');
  d._reset?.(); // Markierung und Platz neben dem Balken vom vorigen Fenster wegnehmen
  d.replaceChildren(...content.flat().filter((c) => c != null && c !== false));
  d.showModal();
  return d;
}
// Klick auf die graue Fläche neben dem Fenster schließt es (nur wenn Maustaste und Loslassen beide außerhalb sind).
{
  const d = document.querySelector('dialog');
  const outside = (e) => { const r = d.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
  let downOutside = false;
  d.addEventListener('mousedown', (e) => { downOutside = e.target === d && outside(e); });
  d.addEventListener('click', (e) => { if (downOutside && e.target === d && outside(e)) d.close(); downOutside = false; });
}

// --- Anmeldung -------------------------------------------------------------
function signOutLocally() {
  token = null;
  me = null;
  storage('del', 'spur-token');
  $('shell').classList.add('hidden');
  $('login').classList.remove('hidden');
  $('code').value = '';
  $('code').focus();
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  try {
    const res = await api('/login', { method: 'POST', body: { code: $('code').value } });
    if (res.user.role !== 'admin') {
      $('login-error').textContent = 'Die Desktop-Ansicht ist nur für den Chef. Mitarbeiter nutzen die Handy-App.';
      await fetch('/api/logout', { method: 'POST', headers: { Authorization: `Bearer ${res.token}` } });
      return;
    }
    token = res.token;
    storage('set', 'spur-token', token);
    me = res.user;
    startShell();
  } catch (err) {
    $('login-error').textContent = err.message;
  }
});

$('logout').addEventListener('click', async () => {
  try {
    await api('/logout', { method: 'POST' });
  } catch {
    /* schon abgemeldet */
  }
  signOutLocally();
});

function startShell() {
  $('login').classList.add('hidden');
  $('shell').classList.remove('hidden');
  $('me-name').textContent = me.name;
  if (!location.hash) location.hash = '#/mitarbeiter';
  route();
}

// --- Seiten ----------------------------------------------------------------
const pages = {}; // wird unten gefüllt, wenn alle Seiten definiert sind

function route() {
  const [page, ...args] = (location.hash.replace('#/', '') || 'mitarbeiter').split('/');
  const render = (m) => (pages[page] ?? mitarbeiter)(m, ...args);
  const menuPage = page === 'mitarbeiter' && args.length ? 'tag' : page === 'kunde' ? 'kunden' : page; // Mitarbeiter mit Tag = Tagesansicht
  document.querySelectorAll('.menu a').forEach((a) => a.classList.toggle('active', a.dataset.page === menuPage));
  const main = $('main');
  main.classList.remove('wide'); // nur die Wochenansicht füllt die ganze Breite
  main.replaceChildren(h('p', { class: 'sub' }, 'Lädt …'));
  render(main).catch((err) => main.replaceChildren(h('p', { class: 'error' }, err.message)));
}
window.addEventListener('hashchange', () => me && route());

function placeholder(title, text, step) {
  return (main) => {
    main.replaceChildren(
      h('h1', {}, title),
      h('div', { class: 'card placeholder' }, h('strong', {}, text), h('p', {}, `Kommt in ${step}.`)),
    );
    return Promise.resolve();
  };
}
// --- Berichte: Kundenbericht (Stundennachweis) als PDF ------------------------------
const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

// Aus der Auswahl (Woche, Monat oder Von–Bis) die beiden Tage machen.
function reportPeriod(type, v) {
  if (type === 'week') {
    if (!v.day) throw new Error('Bitte einen Tag der Woche wählen.');
    const [y, m, d] = v.day.split('-').map(Number);
    const monday = new Date(y, m - 1, d - ((new Date(y, m - 1, d).getDay() + 6) % 7));
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    return { from: ymd(monday), to: ymd(sunday) };
  }
  if (type === 'month') {
    if (!v.month) throw new Error('Bitte einen Monat wählen.');
    const [y, m] = v.month.split('-').map(Number);
    return { from: `${y}-${pad2(m)}-01`, to: ymd(new Date(y, m, 0)) };
  }
  if (!v.from || !v.to) throw new Error('Bitte „von“ und „bis“ eintragen.');
  if (v.to < v.from) throw new Error('„bis“ liegt vor „von“.');
  return { from: v.from, to: v.to };
}

async function berichte(main) {
  main.classList.add('wide');
  const customers = (await api('/customers')).filter((c) => !c.archived);
  const today = new Date();
  const COLS = [
    ['names', 'Namen'], ['times', 'Von und Bis'], ['pause', 'Pause'], ['brutto', 'Brutto'], ['netto', 'Netto'],
    ['rate', 'Satz (in der Tabelle)'], ['amount', 'Betrag'], ['note', 'Notiz'],
  ];
  const DEFAULTS = { cols: { names: true, times: true, pause: true, brutto: true, netto: true, rate: false, amount: true, note: true }, rate_head: true, totals: true, zero_days: false, weekend_color: true, travel: false, head_customer: true, head_site: true, round_minutes: 5 };

  // Der Kunde ist beim Öffnen leer: so fällt sofort auf, wenn noch keiner (oder der falsche) gewählt ist.
  const customerSel = h('select', { id: 'rb-kunde' }, h('option', { value: '' }, '– Bitte Kunde wählen –'), customers.map((c) => h('option', { value: c.id }, c.name)));
  const typeSel = h('select', { id: 'rb-typ' }, h('option', { value: 'open' }, 'Noch nicht abgerechnet'), h('option', { value: 'range' }, 'Von – Bis'), h('option', { value: 'week' }, 'Woche'), h('option', { value: 'month' }, 'Monat'));
  const fromIn = h('input', { id: 'rb-von', type: 'date', value: ymd(new Date(today.getFullYear(), today.getMonth(), 1)) });
  const toIn = h('input', { id: 'rb-bis', type: 'date', value: ymd(today) });
  const dayIn = h('input', { id: 'rb-tag', type: 'date', value: ymd(today) });
  const monthIn = h('input', { id: 'rb-monat', type: 'month', value: `${today.getFullYear()}-${pad2(today.getMonth() + 1)}` });
  const roundSel = h('select', { id: 'rb-runden' }, h('option', { value: 0 }, 'minutengenau'), ...[5, 10, 15].map((m) => h('option', { value: m }, `Von und Bis auf ${m} Minuten runden`)));
  const orientSel = h('select', { id: 'rb-format' }, ...[['auto', 'Automatisch'], ['portrait', 'Hochformat'], ['landscape', 'Querformat']].map(([v, l]) => h('option', { value: v }, l)));
  const checks = {};
  const checkBox = (key, label, on) => {
    const input = h('input', { type: 'checkbox', checked: on });
    checks[key] = input;
    return h('label', { class: 'check' }, input, label);
  };
  const colBoxes = COLS.map(([k, label]) => checkBox(`col-${k}`, label, DEFAULTS.cols[k]));
  const otherBoxes = [
    checkBox('head_site', 'Baustelle im Kopf (groß)', DEFAULTS.head_site),
    checkBox('head_customer', 'Kunde im Kopf (klein)', DEFAULTS.head_customer),
    checkBox('rate_head', 'Stundensatz einmal im Kopf', DEFAULTS.rate_head),
    checkBox('totals', 'Gesamtsumme', DEFAULTS.totals),
    checkBox('zero_days', 'Tage ohne Arbeit zeigen', DEFAULTS.zero_days),
    checkBox('weekend_color', 'Wochenende farbig', DEFAULTS.weekend_color),
    checkBox('travel', 'Anfahrten mitberechnen (Fahrzeit und Kilometer, hin und zurück)', DEFAULTS.travel),
  ];

  const periodBox = h('div', { class: 'row' });
  const showPeriod = () => {
    const t = typeSel.value;
    openHint.textContent = '';
    opening = t === 'open' ? loadOpen() : Promise.resolve();
    periodBox.replaceChildren(
      ...(t === 'range' || t === 'open'
        ? [h('div', {}, h('label', { for: 'rb-von' }, 'Von'), fromIn), h('div', {}, h('label', { for: 'rb-bis' }, 'Bis'), toIn)]
        : t === 'week'
          ? [h('div', {}, h('label', { for: 'rb-tag' }, 'Ein Tag aus der Woche'), dayIn)]
          : [h('div', {}, h('label', { for: 'rb-monat' }, 'Monat'), monthIn)]),
    );
  };
  // „Noch nicht abgerechnet“: Zeitraum = Tag nach der letzten Markierung bis zum letzten Arbeitstag (änderbar)
  const openHint = h('p', { class: 'hint', role: 'status' });
  let opening = Promise.resolve();
  let openSeq = 0;
  async function loadOpen() {
    const seq = ++openSeq;
    const id = customerSel.value;
    // Erst leeren: sonst bliebe der Zeitraum des vorigen Kunden stehen.
    fromIn.value = '';
    toIn.value = '';
    if (!id) return;
    openHint.textContent = 'Prüft, was offen ist …';
    try {
      const b = await api(`/customers/${id}/billing`);
      if (seq !== openSeq || typeSel.value !== 'open') return;
      if (!b.open_from) {
        openHint.textContent = b.last_upto ? `Nichts offen. Es ist schon bis ${dmyShort(b.last_upto)} abgerechnet.` : 'Bei diesem Kunden gibt es noch keine Arbeitstage.';
        return;
      }
      fromIn.value = b.open_from;
      toIn.value = b.open_to;
      const parts = [b.last_upto ? `Abgerechnet bis ${dmyShort(b.last_upto)}${b.last_invoice_no ? ` (${b.last_invoice_no})` : ''}.` : 'Noch nie abgerechnet.', `Offen: ${dmyShort(b.open_from)} bis ${dmyShort(b.open_to)}, ${b.open_days.length} ${b.open_days.length === 1 ? 'Arbeitstag' : 'Arbeitstage'}.`];
      if (b.unsubmitted.length) parts.push(`Achtung: ${b.unsubmitted.length} Tag(e) noch nicht vom Mitarbeiter abgegeben.`);
      if (b.changed_after_billing.length) parts.push(`Achtung: ${b.changed_after_billing.length} schon abgerechnete(r) Tag(e) wurde(n) danach geändert.`);
      openHint.textContent = parts.join(' ');
    } catch (err) {
      openHint.textContent = err.message;
    }
  }
  customerSel.addEventListener('change', () => { if (typeSel.value === 'open') showPeriod(); });
  typeSel.addEventListener('change', showPeriod);
  try {
    const pre = sessionStorage.getItem('spur-bericht-kunde');
    if (pre && [...customerSel.options].some((o) => o.value === pre)) customerSel.value = pre;
    sessionStorage.removeItem('spur-bericht-kunde');
  } catch { /* ohne Vorauswahl */ }
  showPeriod();

  const readOptions = () => ({
    cols: Object.fromEntries(COLS.map(([k]) => [k, checks[`col-${k}`].checked])),
    rate_head: checks.rate_head.checked,
    totals: checks.totals.checked,
    zero_days: checks.zero_days.checked,
    weekend_color: checks.weekend_color.checked,
    travel: checks.travel.checked,
    head_customer: checks.head_customer.checked,
    head_site: checks.head_site.checked,
    round_minutes: Number(roundSel.value),
    orientation: orientSel.value,
  });
  const applyOptions = (o) => {
    for (const [k] of COLS) checks[`col-${k}`].checked = !!o.cols?.[k];
    for (const k of ['rate_head', 'totals', 'zero_days', 'weekend_color', 'travel']) checks[k].checked = !!o[k];
    // Ältere gemerkte Einstellungen kennen die Kopf-Haken noch nicht: dann gilt „an“.
    for (const k of ['head_customer', 'head_site']) checks[k].checked = o[k] === undefined ? true : !!o[k];
    roundSel.value = String(o.round_minutes ?? DEFAULTS.round_minutes);
    orientSel.value = o.orientation ?? 'auto';
  };
  // Einstellungen pro Kunde als Vorlage (in diesem Browser gespeichert)
  const tplKey = () => `spur-bericht-${customerSel.value}`;
  const loadTemplate = () => {
    let o = DEFAULTS;
    try {
      // Erst die Vorlage dieses Kunden, sonst die zuletzt benutzten Haken, sonst Standard.
      const raw = storage('get', tplKey()) || storage('get', 'spur-bericht-zuletzt');
      if (raw) o = { ...DEFAULTS, ...JSON.parse(raw), cols: { ...DEFAULTS.cols, ...(JSON.parse(raw).cols ?? {}) } };
    } catch {
      /* Vorlage unlesbar: Standard nehmen */
    }
    applyOptions(o);
  };
  customerSel.addEventListener('change', loadTemplate);
  loadTemplate();
  // Jede Änderung an den Haken merken, damit sie beim Kundenwechsel und nächsten Besuch bleiben.
  const saveLast = () => { try { storage('set', 'spur-bericht-zuletzt', JSON.stringify(readOptions())); } catch { /* egal */ } };
  for (const el of [...Object.values(checks), roundSel, orientSel]) el.addEventListener('change', saveLast);

  // Fehlt beim gewählten Kunden der Stundensatz, kann er gleich hier eingetragen werden.
  const rateIn = h('input', { id: 'rb-satz', inputmode: 'decimal', placeholder: 'Betrag in € eintragen', class: 'is-missing', style: 'width:200px' });
  const rateMsg = h('p', { class: 'error', style: 'margin:4px 0 0' });
  const saveRate = async () => {
    rateMsg.textContent = '';
    const c = customers.find((x) => String(x.id) === customerSel.value);
    const r = num(rateIn.value);
    if (!c) return;
    if (r === null || Number.isNaN(r) || r <= 0) return (rateMsg.textContent = 'Bitte den Betrag als Zahl eintragen, zum Beispiel 55.');
    try {
      await api(`/customers/${c.id}`, { method: 'PATCH', body: { hourly_rate: r } });
      c.hourly_rate = r;
      showRate();
      status.className = 'hint ok';
      status.textContent = `Stundensatz ${showNum(r)} € bei ${c.name} gespeichert.`;
    } catch (ex) {
      rateMsg.textContent = ex.message;
    }
  };
  const rateBox = h('div', { class: 'missingbox', style: 'display:none' },
    h('label', { for: 'rb-satz', class: 'missing' }, '⚠ Stundensatz fehlt (€ pro Stunde)'),
    h('div', { class: 'actions', style: 'margin:0;align-items:center' }, rateIn, h('button', { type: 'button', onclick: saveRate }, 'Speichern')),
    rateMsg);
  const showRate = () => {
    const c = customers.find((x) => String(x.id) === customerSel.value);
    rateBox.style.display = c && c.hourly_rate == null ? '' : 'none';
  };
  rateIn.addEventListener('keydown', (e) => e.key === 'Enter' && saveRate());
  customerSel.addEventListener('change', () => {
    rateIn.value = '';
    rateMsg.textContent = '';
    status.textContent = '';
    showRate();
  });
  showRate();

  const status = h('p', { class: 'hint', role: 'status' });
  const frame = h('iframe', { title: 'Vorschau Kundenbericht', style: 'width:100%;height:78vh;border:1px solid var(--linie);border-radius:8px;background:#fff;display:none' });
  let blobUrl = null;

  // Anfahrt pro Tag und Person: ohne Haken zählt diese Person an dem Tag nicht (nur für diesen Bericht, wird nicht als Vorlage gemerkt).
  const travelSkip = new Set(); // „Datum|Name“
  const travelDaysBox = h('div', { class: 'travel-days', style: 'display:none;margin:-4px 0 12px 26px' });
  const loadTravelDays = async () => {
    const hide = () => { travelDaysBox.style.display = 'none'; travelDaysBox.replaceChildren(); };
    if (!checks.travel.checked || !customerSel.value) return hide();
    try {
      if (typeSel.value === 'open') { await opening; if (!fromIn.value || !toIn.value) return hide(); }
      const days = await api('/reports/days', { method: 'POST', body: reportBody() });
      if (!days.length) return hide();
      const set = (key, on) => { if (on) travelSkip.delete(key); else travelSkip.add(key); };
      const names = [...new Set(days.flatMap((d) => d.persons))];
      const all = (name, on) => {
        for (const d of days) if (d.persons.includes(name)) set(`${d.date}|${name}`, on);
        for (const box of travelDaysBox.querySelectorAll('input[data-name]')) if (box.dataset.name === name) box.checked = on;
        markStale();
      };
      travelDaysBox.replaceChildren(
        h('div', { class: 'hint', style: 'margin:0 0 4px' }, 'Anfahrt berechnen für (Haken weg = diese Person zählt an dem Tag nicht; ist niemand angehakt, steht der Tag mit 0 im Bericht):'),
        ...names.map((name) => h('div', { class: 'actions', style: 'margin:2px 0;align-items:center' },
          h('strong', {}, name),
          h('button', { class: 'small', type: 'button', onclick: () => all(name, false) }, 'überall weg'),
          h('button', { class: 'small', type: 'button', onclick: () => all(name, true) }, 'überall an'))),
        h('table', { class: 'travel-table' }, h('tbody', {}, ...days.map((d) => h('tr', {},
          h('td', {}, d.label),
          ...names.map((name) => h('td', {}, d.persons.includes(name) ? h('label', { class: 'check' },
            h('input', { type: 'checkbox', 'data-name': name, 'data-date': d.date, checked: !travelSkip.has(`${d.date}|${name}`), onchange: (e) => set(`${d.date}|${name}`, e.target.checked) }),
            name) : null)),
          h('td', { class: 'hint' }, `${String(d.hours).replace('.', ',')} h${d.max_hours < 4 ? ' (kurz)' : ''}`))))),
      );
      travelDaysBox.style.display = 'block';
    } catch { hide(); }
  };
  let travelDaysTimer = null;
  const scheduleTravelDays = (e) => {
    if (e?.target?.closest?.('.travel-days')) return;
    if (e?.target === customerSel) travelSkip.clear();
    clearTimeout(travelDaysTimer);
    travelDaysTimer = setTimeout(loadTravelDays, 300);
  };
  const reportBody = () => ({ customer_id: Number(customerSel.value), type: typeSel.value === 'open' ? 'range' : typeSel.value, ...reportPeriod(typeSel.value === 'open' ? 'range' : typeSel.value, { from: fromIn.value, to: toIn.value, day: dayIn.value, month: monthIn.value }), options: { ...readOptions(), travel_skip_persons: [...travelSkip] } });

  async function fetchReport(download) {
    if (!customerSel.value) throw new Error('Bitte zuerst einen Kunden wählen.');
    if (typeSel.value === 'open') {
      await opening;
      if (!fromIn.value || !toIn.value) throw new Error(openHint.textContent || 'Bei diesem Kunden ist nichts offen.');
    }
    const body = { ...reportBody(), download };
    const res = await fetch('/api/reports/customer', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    if (!res.ok) {
      if (res.status === 401) signOutLocally();
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Fehler ${res.status}`);
    }
    const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
    return { blob: await res.blob(), name: name ? decodeURIComponent(name) : 'Stundennachweis.pdf' };
  }

  // Bei offener Vorschau lädt nichts von selbst neu (die Ansicht spränge wieder nach oben). Stattdessen erscheint ein Knopf.
  const reloadBtn = h('button', { type: 'button', class: 'primary small', id: 'rb-neu-laden', style: 'display:none', onclick: () => run(false) }, '↻ Vorschau neu laden');
  const markStale = () => { if (previewBox.style.display !== 'none') reloadBtn.style.display = ''; };

  const run = async (download) => {
    if (!download) reloadBtn.style.display = 'none';
    status.className = 'hint';
    status.textContent = 'Erstellt den Bericht …';
    const forCustomer = customerSel.value;
    try {
      const { blob, name } = await fetchReport(download);
      if (customerSel.value !== forCustomer) return;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      blobUrl = URL.createObjectURL(blob);
      if (download) {
        const a = h('a', { href: blobUrl, download: name });
        document.body.append(a);
        a.click();
        a.remove();
        status.className = 'hint ok';
        status.textContent = `Gespeichert als „${name}“.`;
      } else {
        frame.src = blobUrl;
        frame.style.display = 'block';
        previewBox.style.display = 'block';
        status.textContent = '';
      }
    } catch (ex) {
      status.className = 'error';
      status.textContent = ex.message;
      if (!download) { previewBox.style.display = 'none'; frame.removeAttribute('src'); }
    }
  };

  // Vorschau mit Kreuz zum Schließen.
  const closePreview = () => {
    reloadBtn.style.display = 'none';
    previewBox.style.display = 'none';
    frame.removeAttribute('src');
    formCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const previewBox = h(
    'div',
    { class: 'card', style: 'display:none;padding-top:10px' },
    h('div', { class: 'actions', style: 'justify-content:space-between;align-items:center;margin-bottom:8px' },
      h('h2', { style: 'margin:0' }, 'Vorschau'),
      reloadBtn,
      h('button', { type: 'button', class: 'small', 'aria-label': 'Vorschau schließen', onclick: closePreview }, '✕ Vorschau schließen'),
    ),
    frame,
  );
  // Freigeben: Zettel fest speichern (Archiv). Danach gilt der Zeitraum als abgerechnet, und der Agent kann ihn abholen.
  const archiveBox = h('div', { class: 'card', style: 'margin-top:16px' });
  const archiveStatus = {
    freigegeben: 'freigegeben, wartet auf Rechnung',
    entwurf: 'Entwurf in LexOffice angelegt',
    abgerechnet: 'abgerechnet',
  };
  const loadArchive = async () => {
    try {
      const list = await api('/releases');
      const act = (label, fn, cls = 'small') => h('button', { class: cls, type: 'button', onclick: fn }, label);
      const reload = () => loadArchive();
      const fail = (ex) => alert(ex.message);
      archiveBox.replaceChildren(
        h('h2', {}, 'Archiv: freigegebene Zettel'),
        h('p', { class: 'hint' }, 'Jeder Zettel hat eine eigene Nummer (SN). Er ist fest abgelegt und ändert sich nicht mehr. Der Agent holt „freigegeben“ ab, legt in LexOffice einen Entwurf an und meldet das. Wenn du die Rechnung fertig hast, trägst du hier ihre Nummer ein.'),
        list.length === 0
          ? h('p', { class: 'hint' }, 'Noch kein Zettel freigegeben.')
          : h('table', {},
              h('thead', {}, h('tr', {}, ...['Nummer', 'Kunde', 'Zeitraum', 'Status', 'Rechnung', ''].map((t) => h('th', {}, t)))),
              h('tbody', {}, ...list.map((r) => h('tr', {},
                h('td', {}, r.sn),
                h('td', {}, r.customer_name),
                h('td', {}, `${dmyShort(r.from_date)} – ${dmyShort(r.to_date)}`),
                h('td', {}, archiveStatus[r.status] ?? r.status),
                h('td', {}, r.invoice_no ?? '', r.prev_invoice_nos ? h('div', { class: 'hint', style: 'margin:0' }, `vorher ${r.prev_invoice_nos}`) : null),
                h('td', {},
                  act('PDF', () => openPdf(`/releases/${r.id}/pdf`, `Stundennachweis ${r.sn}`).catch(fail)),
                  r.status === 'freigegeben' ? act('Entwurf ist angelegt', async () => {
                    if (!confirm('Hast du (oder der Agent) in LexOffice schon einen Entwurf angelegt? Dann holt der Agent diesen Zettel nicht noch einmal.')) return;
                    try { await api(`/releases/${r.id}`, { method: 'PATCH', body: { status: 'entwurf' } }); reload(); } catch (ex) { fail(ex); }
                  }) : null,
                  r.status !== 'abgerechnet' ? act('Rechnungsnummer eintragen', async () => {
                    const no = prompt(`Rechnungsnummer aus LexOffice für ${r.sn} (zum Beispiel RE0123):`);
                    if (!no || !no.trim()) return;
                    try { await api(`/releases/${r.id}`, { method: 'PATCH', body: { invoice_no: no.trim() } }); reload(); } catch (ex) { fail(ex); }
                  }) : null,
                  r.status === 'abgerechnet' ? act('Nummer ändern', async () => {
                    const no = prompt(`Neue Rechnungsnummer für ${r.sn} (jetzt ${r.invoice_no}). Nur die Nummer ändert sich, der Zettel bleibt gleich:`, r.invoice_no ?? '');
                    if (!no || !no.trim() || no.trim() === r.invoice_no) return;
                    try { await api(`/releases/${r.id}`, { method: 'PATCH', body: { invoice_no: no.trim() } }); reload(); } catch (ex) { fail(ex); }
                  }) : null,
                  r.status === 'freigegeben' ? act('Zurückziehen', async () => {
                    if (!confirm(`Zettel ${r.sn} zurückziehen? Der Zeitraum ist dann wieder „noch nicht abgerechnet“.`)) return;
                    try { await api(`/releases/${r.id}`, { method: 'DELETE' }); reload(); if (typeSel.value === 'open') showPeriod(); } catch (ex) { fail(ex); }
                  }) : null,
                ),
              ))),
            ),
      );
    } catch (ex) { archiveBox.replaceChildren(h('h2', {}, 'Archiv: freigegebene Zettel'), h('p', { class: 'error' }, ex.message)); }
  };
  const releaseReport = () => {
    if (!customerSel.value) { status.className = 'error'; status.textContent = 'Bitte zuerst einen Kunden wählen.'; return; }
    const cname = customerSel.selectedOptions[0]?.textContent ?? 'diesen Kunden';
    const d = openDialog(
      h('h2', {}, 'Zettel freigeben?'),
      h('p', {}, `Der Zettel für ${cname} wird fest abgelegt und bekommt eine Nummer. Der Zeitraum gilt danach als abgerechnet.`),
      h('p', { class: 'hint' }, 'Der Agent kann ihn dann abholen und einen Rechnungsentwurf machen. Solange noch kein Entwurf angelegt ist, kannst du ihn im Archiv zurückziehen.'),
      h('div', { class: 'actions', style: 'margin-top:14px' },
        h('button', { class: 'primary', onclick: async (e) => {
          e.target.disabled = true;
          try {
            if (typeSel.value === 'open') await opening;
            const r = await api('/reports/release', { method: 'POST', body: reportBody() });
            d.close();
            status.className = 'hint ok';
            status.textContent = `Freigegeben als ${r.sn}. Du findest ihn unten im Archiv.`;
            loadArchive();
            if (typeSel.value === 'open') showPeriod();
          } catch (ex) { e.target.disabled = false; d.close(); status.className = 'error'; status.textContent = ex.message; }
        } }, 'Ja, freigeben'),
        h('button', { onclick: () => d.close() }, 'Abbrechen')),
    );
  };
  loadArchive();
  let refreshTimer = null;
  const refreshIfOpen = (e) => {
    if (previewBox.style.display === 'none' || e.target.closest?.('.actions, .missingbox')) return;
    clearTimeout(refreshTimer);
    // Anderer Kunde: die alte Vorschau sofort schließen, damit sie nicht für den neuen gehalten wird.
    if (e.target === customerSel) {
      closePreview();
      if (!customerSel.value) return;
      previewBox.style.display = 'block';
      frame.style.display = 'none';
    }
    if (e.target === customerSel) refreshTimer = setTimeout(() => run(false), 400);
    else markStale();
  };
  let formCard;

  main.replaceChildren(
    h('h1', {}, 'Berichte'),
    h('p', { class: 'sub' }, 'Kundenbericht (Stundennachweis) als PDF. Alle Arbeitskräfte, die beim Kunden gearbeitet haben, kommen automatisch hinein.'),
    h('div', { class: 'rgrid' },
    h(
      'div',
      { class: 'card rform' },
      h('h2', {}, 'Kundenbericht'),
      h('label', { for: 'rb-kunde' }, 'Kunde'),
      customerSel,
      h('p', { class: 'hint', style: 'margin:4px 0 0' }, 'Kunde fehlt in der Liste? ', h('a', { href: '#/kunden' }, 'Unter „Kunden und Projekte“ anlegen oder aktivieren')),
      h('p', { style: 'margin:8px 0 0' }, h('button', { class: 'small', type: 'button', onclick: () => shareDialog(Number(customerSel.value) || null).catch((e) => alert(e.message)) }, '📷 Fotos für den Bauherrn (Link)'), ' ', h('button', { class: 'small', type: 'button', onclick: () => sitePageDialog(Number(customerSel.value) || null).catch((e) => alert(e.message)) }, '🔗 Baustellen-Seite')),
      rateBox,
      h('label', { for: 'rb-typ' }, 'Zeitraum'),
      typeSel,
      periodBox,
      openHint,
      h('h2', { style: 'margin-top:18px' }, 'Spalten'),
      h('div', { class: 'row' }, colBoxes.map((b) => h('div', {}, b))),
      otherBoxes,
      travelDaysBox,
      h('label', { for: 'rb-runden' }, 'Zeiten'),
      roundSel,
      h('label', { for: 'rb-format' }, 'Seite'),
      orientSel,
      h(
        'div',
        { class: 'actions', style: 'margin-top:16px' },
        h('button', { class: 'primary', type: 'button', onclick: () => run(false) }, 'Vorschau'),
        h('button', { type: 'button', onclick: () => run(true) }, 'PDF speichern'),
        h('button', { type: 'button', onclick: () => releaseReport() }, 'Freigeben …'),
        h('button', { type: 'button', class: 'small', onclick: () => { storage('set', tplKey(), JSON.stringify(readOptions())); status.className = 'hint ok'; status.textContent = 'Einstellungen für diesen Kunden gemerkt.'; } }, 'Einstellungen für diesen Kunden merken'),
      ),
      status,
    ),
    previewBox,
    ),
    archiveBox,
  );
  formCard = main.querySelector('.card');
  formCard.addEventListener('change', refreshIfOpen);
  formCard.addEventListener('change', scheduleTravelDays);
  scheduleTravelDays();
}
const statistik = placeholder('Statistik', 'Stunden und Umsatz pro Monat, Kunde und Projekt.', 'Schritt 7');

// Zuletzt angesehener Tag, damit man beim Wechsel Woche/Tag (auch über das Menü) dort bleibt. Gilt, bis das Fenster geschlossen wird.
function lastDay(set) {
  try {
    if (set) sessionStorage.setItem('spur-tag', set);
    return sessionStorage.getItem('spur-tag') || '';
  } catch { return ''; }
}

// --- Tagesansicht (Menüpunkt): zuletzt angesehener Mitarbeiter und Tag, sonst heute -----------
async function tag(main, userArg, dateStr) {
  const users = (await api('/users')).filter((u) => u.active);
  if (!users.length) throw new Error('Noch keine Mitarbeiter.');
  const last = Number(storage('get', 'spur-last-user'));
  const uid = Number(userArg) || (users.find((u) => u.id === last) ?? users.find((u) => u.role !== 'admin') ?? users[0]).id;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(dateStr ?? '') ? dateStr : lastDay() || toDateStr(new Date());
  location.replace(`#/mitarbeiter/${uid}/${day}`);
}

// --- Mitarbeiter -----------------------------------------------------------
async function mitarbeiter(main, userId, dateStr) {
  if (userId) storage('set', 'spur-last-user', String(Number(userId)));
  if (userId) return tagesansicht(main, Number(userId), dateStr);
  const users = await api('/users');

  const rows = users.map((u) =>
    h(
      'tr',
      { class: u.active ? '' : 'inaktiv' },
      h('td', {}, h('a', { href: `#/mitarbeiter/${u.id}` }, u.name), ' ', u.role === 'admin' ? h('span', { class: 'badge chef' }, 'Chef') : null,
        h('div', { class: 'hint', style: 'margin:2px 0 0' }, u.notice_at ? `Hinweis gelesen: ${new Date(u.notice_at).toLocaleDateString('de-DE')}` : 'Hinweis noch nicht bestätigt')),
      h(
        'td',
        {},
        h('input', {
          type: 'checkbox',
          'aria-label': `Auto-Knöpfe für ${u.name}`,
          checked: u.uses_private_car,
          onchange: async (e) => {
            try {
              await api(`/users/${u.id}`, { method: 'PATCH', body: { uses_private_car: e.target.checked } });
            } catch (err) {
              e.target.checked = !e.target.checked;
              alert(err.message);
            }
          },
        }),
      ),
      h(
        'td',
        {},
        h('input', {
          type: 'number',
          min: '0',
          max: '500',
          step: '0.1',
          style: 'width:90px',
          'aria-label': `Weg Zuhause–Firma für ${u.name}`,
          value: u.home_km ?? '',
          placeholder: 'km',
          onchange: async (e) => {
            try {
              await api(`/users/${u.id}`, { method: 'PATCH', body: { home_km: e.target.value === '' ? null : Number(e.target.value) } });
            } catch (err) {
              alert(err.message);
            }
          },
        }),
      ),
      h('td', {}, u.uses_private_car ? h('input', {
        type: 'text', style: 'width:230px', placeholder: 'Straße Nr, PLZ Ort', 'aria-label': `Startadresse für ${u.name}`, value: u.start_address ?? '',
        onchange: async (e) => { try { await api(`/users/${u.id}`, { method: 'PATCH', body: { start_address: e.target.value } }); } catch (err) { alert(err.message); } },
      }) : h('span', { class: 'hint' }, '–')),
      h(
        'td',
        {},
        u.role === 'admin'
          ? h('span', { class: 'hint' }, 'immer')
          : h('input', {
              type: 'checkbox',
              'aria-label': `Belege für ${u.name}`,
              checked: u.can_receipts,
              onchange: async (e) => {
                try {
                  await api(`/users/${u.id}`, { method: 'PATCH', body: { can_receipts: e.target.checked } });
                } catch (err) {
                  e.target.checked = !e.target.checked;
                  alert(err.message);
                }
              },
            }),
      ),
      h('td', {}, u.active ? 'aktiv' : 'deaktiviert'),
      h(
        'td',
        { class: 'actions' },
        h('button', { class: 'small', onclick: () => setOwnCode(u) }, 'Eigenen Code festlegen'),
        h('button', { class: 'small', onclick: () => newCode(u) }, 'Zufallscode'),
        u.id === me.id
          ? null
          : h(
              'button',
              {
                class: 'small',
                onclick: async () => {
                  await api(`/users/${u.id}`, { method: 'PATCH', body: { active: !u.active } });
                  route();
                },
              },
              u.active ? 'Deaktivieren' : 'Aktivieren',
            ),
      ),
    ),
  );

  const nameIn = h('input', { id: 'new-name', required: true, placeholder: 'Vorname' });
  const carIn = h('input', { type: 'checkbox', id: 'new-car' });
  const err = h('p', { class: 'error' });

  const form = h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        try {
          const res = await api('/users', {
            method: 'POST',
            body: { name: nameIn.value, uses_private_car: carIn.checked },
          });
          showCode(res.user.name, res.code, true);
        } catch (ex) {
          err.textContent = ex.message;
        }
      },
    },
    h('div', { class: 'row' }, h('div', {}, h('label', { for: 'new-name' }, 'Name'), nameIn)),
    h('div', { class: 'check' }, carIn, h('label', { for: 'new-car', style: 'margin:0;color:inherit' }, 'Nutzt ein Privatauto (Auto-Knöpfe erscheinen in der App)')),
    h('button', { class: 'primary', type: 'submit' }, 'Mitarbeiter anlegen'),
    err,
  );

  main.replaceChildren(
    h('h1', {}, 'Mitarbeiter'),
    h('p', { class: 'sub' }, 'Jeder Mitarbeiter bekommt einen Zugangscode für die Handy-App.'),
    h(
      'div',
      { class: 'card' },
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Privatauto'), h('th', {}, 'Weg Zuhause–Firma (km)'), h('th', {}, 'Startadresse (für Kilometerzettel)'), h('th', {}, 'Belege'), h('th', {}, 'Status'), h('th', {}, ''))),
        h('tbody', {}, rows),
      ),
      h('p', { class: 'hint' }, 'Privatauto: Nur dann erscheinen in der App die Knöpfe für Privatauto und Transporter. Serhii hat zum Beispiel kein Auto.'),
    ),
    h('div', { class: 'card' }, h('h2', {}, 'Neuer Mitarbeiter'), form),
  );
}

// Eigenen, langen Code festlegen (mindestens 12 Zeichen). Das Feld zeigt den Text offen, damit man Tippfehler sieht.
function setOwnCode(u) {
  const input = h('input', { id: 'own-code', autocomplete: 'off', spellcheck: 'false', placeholder: 'zum Beispiel drei Wörter und eine Zahl', style: 'max-width:none' });
  const err = h('p', { class: 'error' });
  const d = openDialog(
    h('h2', {}, `Eigener Code für ${u.name}`),
    h('p', {}, 'Mindestens 12 Buchstaben oder Zahlen. Leerzeichen und Striche zählen nicht mit, Groß- und Kleinschreibung ist egal. Je länger, desto sicherer. Drei bis vier Wörter sind gut.'),
    h('label', { for: 'own-code' }, 'Neuer Code'),
    input,
    err,
    h(
      'div',
      { class: 'actions', style: 'margin-top:14px' },
      h(
        'button',
        {
          class: 'primary',
          onclick: async () => {
            err.textContent = '';
            try {
              await api(`/users/${u.id}/code`, { method: 'PUT', body: { code: input.value } });
              d.close();
              const done = openDialog(
                h('h2', {}, 'Code gespeichert'),
                h('p', {}, `Schreib den Code jetzt auf, zum Beispiel auf Papier. Für ${u.name} gilt ab sofort dieser Code:`),
                h('div', { class: 'code-box', style: 'font-size:1.2rem;letter-spacing:0.02em;word-break:break-word' }, input.value),
                h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => done.close() }, 'Habe ich aufgeschrieben')),
              );
            } catch (ex) {
              err.textContent = ex.message;
            }
          },
        },
        'Speichern',
      ),
      h('button', { onclick: () => d.close() }, 'Abbrechen'),
    ),
  );
  input.focus();
}

async function newCode(u) {
  if (!confirm(`Zufälligen Zugangscode für ${u.name} erzeugen? Der alte Code und die angemeldeten Handys werden damit ungültig. Der neue Code erscheint nur einmal.`)) return;
  const res = await api(`/users/${u.id}/new-code`, { method: 'POST' });
  showCode(u.name, res.code, false);
}

function showCode(name, code, reload) {
  const d = openDialog(
    h('h2', {}, `Zugangscode für ${name}`),
    h('p', {}, 'Dieser Code wird nur jetzt angezeigt. Gib ihn dem Mitarbeiter, er tippt ihn beim ersten Start der App ein.'),
    h('div', { class: 'code-box' }, code),
    h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => d.close() }, 'Fertig')),
  );
  d.addEventListener('close', () => reload && route(), { once: true });
}



// --- Kunden und Baustellen -------------------------------------------------
const SITE_COLORS = [
  '#2E9E4F', '#7E57C2', '#1E88E5', '#FB8C00', '#00897B', '#D81B60', '#8D6E63', '#3949AB', '#7CB342', '#00ACC1',
  '#E53935', '#0D47A1', '#F48FB1', '#1B5E20', '#4FC3F7', '#8E0000', '#B39DDB', '#FF8A65', '#80CBC4', '#6A1B9A',
];

async function deleteWithConfirm(kind, item, path) {
  if (!confirm(`${kind} „${item.name}“ wirklich löschen? Das kann nicht rückgängig gemacht werden.`)) return;
  try {
    await api(path, { method: 'DELETE' });
    route();
  } catch (err) {
    alert(err.message);
  }
}

/** Liest die Tabelle aus daten/lexware-kunden.md: | Lexware-ID | Kd-Nr. | Name | Straße | PLZ | Ort | E-Mail | archiviert | */
function parseLexwareList(md) {
  const out = [];
  for (const line of md.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const c = t.replace(/^\||\|$/g, '').split('|').map((x) => x.trim().replace(/\\([_*|\\])/g, '$1'));
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(c[0] ?? '')) continue;
    if ((c[7] ?? '').toLowerCase() === 'ja') continue;
    out.push({ lexware_id: c[0], customer_no: c[1], name: c[2], street: c[3], zip: c[4], city: c[5], email: c[6] });
  }
  return out;
}

// Lexware-Export „Kontakte exportieren (CSV)“: Semikolon, Kopfzeile, Anführungszeichen möglich.
function parseCsvRows(text) {
  const rows = [];
  let row = [], cur = '', q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"' && t[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ';') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cur += ch;
  }
  row.push(cur);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}
function parseLexwareCsv(text) {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return [];
  const head = rows[0].map((x) => x.trim());
  const col = (name) => head.indexOf(name);
  if (col('Kundennummer') < 0) return [];
  return rows.slice(1).map((r) => {
    const g = (name) => (r[col(name)] ?? '').trim();
    return {
      customer_no: g('Kundennummer'), company: g('Firmenname'), salutation: g('Anrede'), first_name: g('Vorname'), last_name: g('Nachname'),
      contact_person: g('Kontakt') && (g('Vorname') || g('Nachname')) ? '' : g('Kontakt'),
      street: g('Straße (Rechnungsadresse 1)'), zip: g('PLZ (Rechnungsadresse 1)'), city: g('Ort (Rechnungsadresse 1)'), country: g('Land (Rechnungsadresse 1)'),
      phone: g('Rufnummer (Geschäftlich 1)') || g('Rufnummer (Mobil 1)'), email: g('E-Mail (Geschäftlich 1)'),
    };
  });
}
// vCard-Export: enthält die Lexware-ID (UID). Wird über Nachname und Vorname der CSV-Zeile zugeordnet.
function parseVcards(text) {
  const out = [];
  for (const block of text.split(/BEGIN:VCARD/i).slice(1)) {
    const line = (key) => new RegExp(`^${key}[^:\\r\\n]*:(.*)$`, 'im').exec(block)?.[1]?.trim() ?? '';
    const n = line('N').split(';');
    const uid = line('UID').replace(/^urn:uuid:/i, '');
    if (uid) out.push({ last_name: (n[0] ?? '').trim(), first_name: (n[1] ?? '').trim(), org: line('ORG').split(';')[0].trim(), lexware_id: uid });
  }
  return out;
}
const normKey = (s) => String(s ?? '').toLowerCase().replace(/[\s,.;]+/g, ' ').trim();
function contactsFromFiles(csvTexts, vcfTexts) {
  const contacts = csvTexts.flatMap(parseLexwareCsv);
  const cards = vcfTexts.flatMap(parseVcards);
  for (const c of contacts) {
    const key = normKey(c.company || `${c.first_name} ${c.last_name}`);
    const hit = cards.find((v) => normKey(v.org || `${v.first_name} ${v.last_name}`) === key);
    if (hit) c.lexware_id = hit.lexware_id;
  }
  return contacts;
}

// „Offene Tage prüfen“ in der Kundenliste: Wochenansicht beim ersten offenen Tag, nur dieser Kunde (Prüfmodus).
// Ist beim Kunden noch nichts als abgerechnet markiert, würde es auf den allerersten Tag springen: dann nach dem Anfangsdatum fragen.
async function checkOpenDays(c) {
  try {
    const b = await api(`/customers/${c.id}/billing`);
    let days = b.open_days ?? [];
    if (!days.length) return alert(`${c.name}: Nichts offen.`);
    if (!b.last_upto) {
      const first = days[0].date;
      const ans = prompt(`${c.name}: Es ist noch nichts als abgerechnet markiert. Ab welchem Datum soll geprüft werden? (TT.MM.JJJJ)\nLeer lassen = ab dem ersten Tag (${dmyShort(first)}).`, '');
      if (ans === null) return;
      const m = ans.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
      if (ans.trim() && !m) return alert('Bitte das Datum so schreiben: 01.11.2026');
      if (m) {
        const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
        days = days.filter((d) => d.date >= iso);
        if (!days.length) return alert('Ab diesem Datum ist nichts offen.');
      }
    }
    location.hash = `#/woche/${days[0].users[0].user_id}/${days[0].date}/${c.id}`;
  } catch (ex) {
    alert(ex.message);
  }
}

async function kunden(main) {
  const [sites, customers] = await Promise.all([api('/sites?all=1'), api('/customers')]);
  const showArchived = sessionStorageGet('show-archived') === '1';
  const visibleSites = sites.filter((s) => showArchived || !s.archived);
  // Kunden: oben nur aktive, die ruhenden (archivierten) stehen darunter und werden mit „Aktivieren“ wieder geweckt.
  const visibleCustomers = customers.filter((c) => !c.archived);
  const sleepingCustomers = customers.filter((c) => c.archived);

  const rowFor = (s, withCustomer) =>
    h(
      'tr',
      { class: s.archived ? 'inaktiv' : '' },
      h('td', {}, h('span', { class: 'dot', style: `background:${s.color}`, title: s.color })),
      h('td', {}, h('strong', {}, s.name), s.system ? h('span', { class: 'badge', style: 'margin-left:6px' }, 'fester Ort') : null),
      withCustomer ? h('td', {}, s.customer_name ?? '–') : null,
      h('td', {}, s.address ?? ''),
      h('td', {}, s.lat == null ? h('span', { class: 'warn' }, 'Koordinaten fehlen') : `${s.radius_m} m`),
      h(
        'td',
        {},
        h('input', {
          type: 'checkbox',
          'aria-label': `${s.name} aktiv`,
          checked: s.active && !s.archived,
          disabled: s.archived,
          onchange: async (e) => {
            try {
              await api(`/sites/${s.id}`, { method: 'PATCH', body: { active: e.target.checked } });
            } catch (err) {
              e.target.checked = !e.target.checked;
              alert(err.message);
            }
          },
        }),
      ),
      s.system ? h('td', { class: 'actions' }, h('a', { href: '#/einstellungen' }, 'Ort in den Einstellungen ändern')) : h(
        'td',
        { class: 'actions' },
        h('button', { class: 'small', onclick: () => siteDialog(s, customers) }, 'Bearbeiten'),
        h(
          'button',
          {
            class: 'small',
            onclick: async () => {
              await api(`/sites/${s.id}`, { method: 'PATCH', body: { archived: !s.archived } });
              route();
            },
          },
          s.archived ? 'Wiederherstellen' : 'Archivieren',
        ),
        s.kind === 'haendler' || s.system ? null : h('button', { class: 'small', type: 'button', onclick: () => sitePageDialog(null, s.id).catch((e) => alert(e.message)) }, '🔗 Baustellen-Seite'),
        h('button', { class: 'small danger', onclick: () => deleteWithConfirm(s.kind === 'haendler' ? 'Händler' : 'Baustelle', s, `/sites/${s.id}`) }, 'Löschen'),
      ),
    );
  const siteRows = visibleSites.filter((s) => s.kind !== 'haendler').map((s) => rowFor(s, true));
  const haendlerRows = visibleSites.filter((s) => s.kind === 'haendler').map((s) => rowFor(s, false));

  const customerSearch = h('input', { type: 'search', placeholder: 'Suchen: Name, Nummer, Ort, Telefon', 'aria-label': 'Kunden suchen', style: 'max-width:320px', oninput: () => filterCustomers() });
  const customerRowFor = (c) => {
    const row = h(
      'tr',
      { class: c.archived ? 'inaktiv' : '' },
      h('td', {}, c.customer_no ?? ''),
      h('td', {},
        h('a', { href: `#/kunde/${c.id}` }, h('strong', {}, c.name)),
        h('div', { class: 'hint', style: 'margin:0' }, [c.kind === 'privat' ? 'Privatperson' : 'Firma', c.lexware_id ? 'aus Lexware' : null, c.contact_person ? `Ansprechpartner: ${c.contact_person}` : null].filter(Boolean).join(' · ')),
      ),
      h('td', {}, c.street ?? (c.zip || c.city ? '' : c.address ?? ''), c.zip || c.city ? h('div', {}, [c.zip, c.city].filter(Boolean).join(' ')) : null),
      h('td', {},
        c.phone ? h('div', { style: 'white-space:nowrap' }, h('a', { href: `tel:${c.phone.replace(/[^0-9+]/g, '')}` }, c.phone)) : null,
        c.email ? h('div', { style: 'word-break:break-all' }, h('a', { href: `mailto:${c.email}` }, c.email)) : null),
      h('td', { style: 'white-space:nowrap' }, c.hourly_rate == null ? (c.archived ? '–' : h('span', { class: 'missing' }, '⚠ Satz fehlt')) : `${showNum(c.hourly_rate)} €/h`),
      h('td', {}, String(c.site_count ?? 0)),
      h(
        'td',
        { class: 'actions', style: 'min-width:200px' },
        c.archived ? null : h('button', { class: 'small primary', title: 'Springt in die Wochenansicht zum ersten offenen Tag dieses Kunden', onclick: () => checkOpenDays(c) }, 'Offene Tage prüfen'),
        h('button', { class: 'small', onclick: () => customerDialog(c) }, 'Bearbeiten'),
        c.archived ? null : h('button', { class: 'small', onclick: () => siteDialog(null, customers, 'baustelle', { customer_id: c.id, address: c.address ?? '' }) }, '+ Baustelle'),
        h(
          'button',
          {
            class: 'small',
            onclick: async () => {
              await api(`/customers/${c.id}`, { method: 'PATCH', body: { archived: !c.archived } });
              route();
            },
          },
          c.archived ? 'Aktivieren' : 'Archivieren',
        ),
        h('button', { class: 'small danger', onclick: () => deleteWithConfirm('Kunde', c, `/customers/${c.id}`) }, 'Löschen'),
      ),
    );
    row.dataset.search = [c.name, c.customer_no, c.city, c.zip, c.street, c.phone, c.email, c.contact_person].filter(Boolean).join(' ').toLowerCase();
    return row;
  };
  const customerRows = visibleCustomers.map(customerRowFor);
  const sleepingRows = sleepingCustomers.map(customerRowFor);
  const sleepingBox = h('details', { style: 'margin-top:18px;border-top:1px solid var(--linie);padding-top:12px' });
  const filterCustomers = () => {
    const q = customerSearch.value.trim().toLowerCase();
    for (const r of customerRows) r.style.display = !q || r.dataset.search.includes(q) ? '' : 'none';
    let hits = 0;
    for (const r of sleepingRows) {
      const show = !q || r.dataset.search.includes(q);
      r.style.display = show ? '' : 'none';
      if (show) hits++;
    }
    if (q && hits) sleepingBox.open = true;
  };
  // Kundenliste aus Lexware übernehmen: Datei daten/lexware-kunden.md wählen. Neue Kunden kommen als ruhend (archiviert) dazu.
  // Lexware-Export (CSV, optional vCard dazu) per Klick oder per Ablegen auf die Kunden-Maske übernehmen.
  async function importContacts(files) {
    const csvTexts = [], vcfTexts = [];
    for (const f of files) (/\.vcf$/i.test(f.name) ? vcfTexts : csvTexts).push(await f.text());
    const contacts = contactsFromFiles(csvTexts, vcfTexts);
    if (!contacts.length) throw new Error('In der Datei stehen keine Kontakte mit Kundennummer. Bitte in Lexware bei „Kontakte“ die Kunden auswählen und „Kontakte exportieren (CSV)“ nehmen. Die vCard dazu ist freiwillig.');
    const names = contacts.map((c) => [c.salutation, c.first_name, c.last_name].filter(Boolean).join(' ') || c.company).slice(0, 8);
    const activeBox = h('input', { type: 'checkbox', checked: true });
    await new Promise((resolve) => {
      const d = openDialog(
        h('h2', {}, `${contacts.length} Kontakt${contacts.length === 1 ? '' : 'e'} aus Lexware`),
        h('p', {}, names.join(', ') + (contacts.length > names.length ? ' …' : '')),
        h('p', { class: 'hint' }, 'Kunden, die es in Spur schon gibt, werden nur verknüpft und in leeren Feldern ergänzt. Nichts wird überschrieben. Kontakte ohne Kundennummer (Lieferanten) werden übersprungen.'),
        h('label', { class: 'check' }, activeBox, 'Neue Kunden gleich aktiv schalten (sonst kommen sie „ruhend“ dazu)'),
        h('div', { class: 'actions', style: 'margin-top:14px' },
          h('button', { class: 'primary', onclick: async (e) => {
            e.target.disabled = true;
            try {
              const r = await api('/customers/import-contacts', { method: 'POST', body: { contacts, activate: activeBox.checked } });
              d.close();
              const lines = [`Fertig.`, `Neu${activeBox.checked ? '' : ' (ruhend)'}: ${r.created.length}${r.created.length ? ` (${r.created.join(', ')})` : ''}`, `Mit Lexware verknüpft: ${r.linked.length}`, `Schon bekannt: ${r.known}`];
              if (r.skipped.length) lines.push(`Übersprungen: ${r.skipped.map((x) => `${x.name} (${x.reason})`).join('; ')}`);
              alert(lines.join('\n'));
              route();
            } catch (err) { d.close(); alert(err.message); }
            resolve();
          } }, 'Übernehmen'),
          h('button', { onclick: () => { d.close(); resolve(); } }, 'Abbrechen')),
      );
    });
  }
  const importInput = h('input', { type: 'file', multiple: true, accept: '.csv,.vcf,.md,.txt,text/csv,text/vcard,text/markdown,text/plain', style: 'display:none' });
  importInput.addEventListener('change', async () => {
    const files = [...importInput.files];
    importInput.value = '';
    if (!files.length) return;
    if (files.some((f) => /\.(csv|vcf)$/i.test(f.name))) { importContacts(files).catch((err) => alert(err.message)); return; }
    const file = files[0];
    try {
      const list = parseLexwareList(await file.text());
      if (!list.length) throw new Error('In der Datei steht keine Kundenliste von Lexware.');
      if (!confirm(`${list.length} Kunden aus Lexware gefunden.\n\nNeue Kunden kommen als „ruhend“ dazu. Kunden, die es in Spur schon gibt, werden nur verknüpft (Nummer, Lexware-ID) und in leeren Feldern ergänzt. Nichts wird überschrieben.\n\nJetzt übernehmen?`)) return;
      const r = await api('/customers/import-lexware', { method: 'POST', body: { customers: list } });
      alert(`Fertig.\nNeu (ruhend): ${r.created}\nMit Lexware verknüpft: ${r.linked}\nSchon verknüpft: ${r.known}\nÜbersprungen: ${r.skipped}`);
      route();
    } catch (err) {
      alert(err.message);
    }
  });

  function sleepingBoxFill() {
    if (!sleepingRows.length) return null;
    sleepingBox.replaceChildren(
      h('summary', { style: 'cursor:pointer;font-weight:600' }, `Ruhende Kunden (${sleepingRows.length}) – mit „Aktivieren“ wecken`),
      h('p', { class: 'hint' }, 'Ruhende Kunden und ihre Baustellen sehen die Mitarbeiter in der App nicht. Zum Wecken: suchen und auf „Aktivieren“ klicken.'),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Nr.'), h('th', {}, 'Kunde'), h('th', {}, 'Adresse'), h('th', {}, 'Kontakt'), h('th', {}, 'Satz'), h('th', {}, 'Baust.'), h('th', {}, ''))), h('tbody', {}, sleepingRows)),
    );
    return sleepingBox;
  }
  const jump = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  main.replaceChildren(
    h('h1', {}, 'Kunden und Projekte'),
    h('p', { class: 'sub' }, 'Kunden mit ihren Baustellen. Aktive Baustellen erscheinen in der Handy-App als Kacheln und werden dort automatisch erkannt.'),
    h('div', { class: 'jumpbar' },
      h('span', { class: 'hint', style: 'margin:0' }, 'Springen zu:'),
      h('button', { type: 'button', onclick: () => jump('sec-kunden') }, `Kunden (${visibleCustomers.length})`),
      h('button', { type: 'button', onclick: () => jump('sec-baustellen') }, `Baustellen (${siteRows.length})`),
      h('button', { type: 'button', onclick: () => jump('sec-haendler') }, `Händler (${haendlerRows.length})`)),
    h(
      'div',
      { class: 'card', id: 'sec-kunden',
        ondragover: (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); e.currentTarget.style.outline = '3px dashed var(--gelb, #F5C400)'; } },
        ondragleave: (e) => { e.currentTarget.style.outline = ''; },
        ondrop: (e) => { e.preventDefault(); e.currentTarget.style.outline = ''; const files = [...(e.dataTransfer?.files ?? [])]; if (files.length) importContacts(files).catch((err) => alert(err.message)); } },
      h('div', { class: 'actions', style: 'justify-content:space-between;align-items:center;margin-bottom:10px' }, h('h2', { style: 'margin:0' }, 'Kunden'), h('div', { class: 'actions' }, h('button', { title: 'Lexware-Datei (CSV) hier ablegen oder auswählen', onclick: () => importInput.click() }, 'Aus Lexware übernehmen'), importInput, h('button', { class: 'primary', onclick: () => customerDialog(null) }, 'Neuer Kunde'))),
      customerRows.length || sleepingRows.length ? customerSearch : null,
      customerRows.length
        ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Nr.'), h('th', {}, 'Kunde'), h('th', {}, 'Adresse'), h('th', {}, 'Kontakt'), h('th', {}, 'Satz'), h('th', {}, 'Baust.'), h('th', {}, ''))), h('tbody', {}, customerRows))
        : h('p', { class: 'hint' }, sleepingRows.length ? 'Kein aktiver Kunde. Unten bei den ruhenden Kunden mit „Aktivieren“ wecken.' : 'Noch kein Kunde angelegt. Mit „Neuer Kunde“ legst du Firmen oder Privatpersonen an, mit „+ Baustelle“ hängst du eine Baustelle an den Kunden.'),
      h('p', { class: 'hint' }, 'Löschen geht nur, wenn nichts mehr daran hängt: Ein Kunde ohne Baustellen, eine Baustelle ohne gebuchte Zeiten. Sonst archivieren.'),
      sleepingBoxFill(),
    ),
    h(
      'div',
      { class: 'card', id: 'sec-baustellen' },
      h('div', { class: 'actions', style: 'justify-content:space-between;align-items:center;margin-bottom:10px' }, h('h2', { style: 'margin:0' }, 'Baustellen'), h('button', { class: 'primary', onclick: () => siteDialog(null, customers) }, 'Neue Baustelle')),
      siteRows.length
        ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Baustelle'), h('th', {}, 'Kunde'), h('th', {}, 'Adresse'), h('th', {}, 'Erkennung'), h('th', {}, 'Aktiv'), h('th', {}, ''))), h('tbody', {}, siteRows))
        : h('p', { class: 'hint' }, 'Noch keine Baustelle angelegt.'),
    ),
    h(
      'div',
      { class: 'card', id: 'sec-haendler' },
      h('div', { class: 'actions', style: 'justify-content:space-between;align-items:center;margin-bottom:10px' }, h('h2', { style: 'margin:0' }, 'Händler (Baumarkt, Großhandel)'), h('button', { onclick: () => siteDialog(null, customers, 'haendler') }, 'Neuer Händler')),
      haendlerRows.length
        ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Händler'), h('th', {}, 'Adresse'), h('th', {}, 'Erkennung'), h('th', {}, 'Aktiv'), h('th', {}, ''))), h('tbody', {}, haendlerRows))
        : h('p', { class: 'hint' }, 'Noch kein Händler. Händler legst du am Handy an, wenn du dort bist („Ort hier speichern“), oder hier. Fahrten von einer Baustelle zum Händler und zurück gelten als Materialfahrt.'),
    ),
    h(
      'label',
      { class: 'check', style: 'margin-top:0' },
      h('input', {
        type: 'checkbox',
        checked: showArchived,
        onchange: (e) => {
          sessionStorageSet('show-archived', e.target.checked ? '1' : '0');
          route();
        },
      }),
      'Archivierte anzeigen',
    ),
  );
}

function sessionStorageGet(k) {
  try { return sessionStorage.getItem(k); } catch { return null; }
}
function sessionStorageSet(k, v) {
  try { sessionStorage.setItem(k, v); } catch { /* ohne Speicher geht es auch */ }
}

function siteDialog(site, customers, kindArg, draft) {
  const s = { ...(site ?? {}), ...(draft ?? {}) };
  const kind = kindArg ?? site?.kind ?? 'baustelle';
  const isHaendler = kind === 'haendler';
  const byId = new Map(customers.map((c) => [c.id, c]));
  const name = h('input', { id: 's-name', value: s.name ?? '', placeholder: isHaendler ? 'zum Beispiel Brillux Starnberg' : 'zum Beispiel Lilienstraße 77', style: 'max-width:none' });
  const cust = h(
    'select',
    { id: 's-cust', style: 'max-width:none', onchange: () => updateCustomerUi() },
    h('option', { value: '' }, '– kein Kunde –'),
    customers.filter((c) => !c.archived || c.id === s.customer_id).map((c) => h('option', { value: c.id, selected: c.id === s.customer_id }, c.name)),
  );
  const copyAddr = h('button', { type: 'button', class: 'small', style: 'margin-top:6px', onclick: () => { const c = byId.get(Number(cust.value)); if (c?.address) { addr.value = c.address; searchNow(true); } } }, 'Adresse vom Kunden übernehmen');
  const autoCust = h('input', { type: 'checkbox', id: 's-autocust' });
  const autoCustRow = h('label', { class: 'check' }, autoCust, 'Kunde mit gleichem Namen anlegen');
  const addr = h('input', { id: 's-addr', value: s.address ?? '', placeholder: 'Straße Nr, PLZ Ort', style: 'max-width:none', oninput: () => onAddressInput(), onblur: () => searchNow(false) });
  const lat = h('input', { id: 's-lat', value: showNum(s.lat), inputmode: 'decimal', placeholder: '48,12345', oninput: () => { manualCoords = true; } });
  const lng = h('input', { id: 's-lng', value: showNum(s.lng), inputmode: 'decimal', placeholder: '11,60123', oninput: () => { manualCoords = true; } });
  const say = (msg, kind) => {
    found.replaceChildren(h('p', { class: kind === 'error' ? 'warn' : kind === 'ok' ? 'hint ok' : 'hint' }, msg));
    if (kind === 'ok') manualCoords = true; // Die Position aus dem Link wird nicht von der Adresssuche überschrieben.
  };
  watchPair(lat, lng, say);
  const posBox = positionBox(lat, lng, say, () => { manualCoords = true; });
  const rad = h('input', { id: 's-rad', value: s.radius_custom ? showNum(s.radius_m) : '', inputmode: 'decimal', placeholder: 'Standard' });
  const found = h('div', { id: 's-found', style: 'margin-top:6px' });
  const err = h('p', { class: 'error' });
  let color = s.color ?? null;
  let manualCoords = false;
  let lastQuery = (s.address ?? '').trim();
  let timer = null;
  let seq = 0;

  function updateCustomerUi() {
    const c = byId.get(Number(cust.value));
    copyAddr.style.display = c?.address ? '' : 'none';
    autoCustRow.style.display = site || cust.value ? 'none' : '';
  }

  let lastAddr = addr.value;
  function onAddressInput() {
    const v = addr.value.trim();
    if (isLink(v)) {
      addr.value = lastAddr; // der Link selbst gehört nicht ins Adressfeld
      fillFromLink(v, lat, lng, say);
      return;
    }
    lastAddr = addr.value;
    scheduleSearch();
  }

  // Sucht die Koordinaten, sobald die Adresse eingegeben ist, und zeigt den Treffer zur Kontrolle.
  function scheduleSearch() {
    clearTimeout(timer);
    timer = setTimeout(() => searchNow(false), 1200);
  }
  async function searchNow(force) {
    clearTimeout(timer);
    const q = addr.value.trim();
    if (q.length < 6 || isLink(q) || (!force && q === lastQuery)) return;
    lastQuery = q;
    const mine = ++seq;
    found.replaceChildren(h('p', { class: 'hint' }, 'Sucht die Position …'));
    try {
      const hits = await api(`/geocode?q=${encodeURIComponent(q)}`);
      if (mine !== seq) return;
      if (!hits.length) {
        found.replaceChildren(h('p', { class: 'warn' }, 'Zu dieser Adresse wurde nichts gefunden. Trage die Koordinaten von Hand ein (in Google Maps mit der rechten Maustaste auf den Ort klicken).'));
        return;
      }
      const take = (f) => {
        lat.value = showNum(Number(f.lat.toFixed(6)));
        lng.value = showNum(Number(f.lng.toFixed(6)));
        manualCoords = false;
        found.replaceChildren(h('p', { class: 'hint ok' }, `Gefunden: ${f.label} ✓`), ...(hits.length > 1 ? [h('p', { class: 'hint' }, 'Falsch? Anderen Treffer wählen:'), ...hits.filter((x) => x !== f).map((x) => h('button', { type: 'button', class: 'small result', onclick: () => take(x) }, x.label))] : []));
      };
      if (manualCoords && lat.value.trim() !== '') {
        found.replaceChildren(h('p', { class: 'hint' }, 'Deine Koordinaten bleiben stehen. Treffer zur Auswahl:'), ...hits.map((x) => h('button', { type: 'button', class: 'small result', onclick: () => take(x) }, x.label)));
      } else {
        take(hits[0]);
      }
    } catch (ex) {
      if (mine !== seq) return;
      found.replaceChildren(h('p', { class: 'warn' }, ex.message));
    }
  }

  const swatchBox = h('div', { class: 'swatches' });
  const drawSwatches = () => {
    swatchBox.replaceChildren(
      ...(site ? [] : [h('button', { type: 'button', class: `swatch auto${color == null ? ' on' : ''}`, onclick: () => { color = null; drawSwatches(); } }, 'Automatisch')]),
      ...SITE_COLORS.map((c) =>
        h('button', { type: 'button', class: `swatch${color && color.toUpperCase() === c ? ' on' : ''}`, style: `background:${c}`, 'aria-label': `Farbe ${c}`, onclick: () => { color = c; drawSwatches(); } }),
      ),
    );
  };
  drawSwatches();

  const d = openDialog(
    h('h2', {}, isHaendler ? (site ? 'Händler bearbeiten' : 'Neuer Händler') : site ? 'Baustelle bearbeiten' : 'Neue Baustelle'),
    h('label', { for: 's-kind' }, 'Art'),
    h(
      'select',
      {
        id: 's-kind',
        style: 'max-width:none',
        onchange: (e) => {
          const draft = { name: name.value, address: addr.value, lat: num(lat.value), lng: num(lng.value) };
          const keep = site ? { customer_id: site.customer_id } : {};
          d.close();
          siteDialog(site, customers, e.target.value, { ...keep, ...draft });
        },
      },
      h('option', { value: 'baustelle', selected: !isHaendler }, 'Baustelle (mit Kunde, eigene Farbe)'),
      h('option', { value: 'haendler', selected: isHaendler }, 'Händler (Baumarkt, Großhandel)'),
    ),
    h('label', { for: 's-name' }, isHaendler ? 'Name des Händlers' : 'Name der Baustelle'),
    name,
    ...(isHaendler ? [] : [h('label', { for: 's-cust' }, 'Kunde (optional)'), cust, autoCustRow]),
    h('label', { for: 's-addr' }, isHaendler ? 'Adresse des Händlers' : 'Adresse der Baustelle'),
    addr,
    ...(isHaendler ? [] : [copyAddr]),
    found,
    posBox,
    h('div', { class: 'row' }, h('div', {}, h('label', { for: 's-lat' }, 'Breite'), lat), h('div', {}, h('label', { for: 's-lng' }, 'Länge'), lng), h('div', {}, h('label', { for: 's-rad' }, 'Radius (m)'), rad)),
    h('p', { class: 'hint' }, 'Die Position wird aus der Adresse automatisch gesucht. Du kannst auch einen Google-Maps-Link in das Feld Adresse oder Breite einfügen. Mit der Position erkennt die App die Ankunft. Ohne Radius gilt der Standard aus den Einstellungen.'),
    h('div', {}, h('button', { type: 'button', class: 'small', onclick: () => searchNow(true) }, 'Position erneut suchen')),
    ...(site?.extra_points?.length ? [extraPointsBox(site)] : []),
    h('label', {}, 'Farbe'),
    swatchBox,
    err,
    h(
      'div',
      { class: 'actions', style: 'margin-top:14px' },
      h(
        'button',
        {
          class: 'primary',
          onclick: async () => {
            err.textContent = '';
            const la = num(lat.value);
            const ln = num(lng.value);
            const r = num(rad.value);
            if (Number.isNaN(la) || Number.isNaN(ln) || Number.isNaN(r)) return (err.textContent = 'Koordinaten und Radius müssen Zahlen sein.');
            if ((la === null) !== (ln === null)) return (err.textContent = 'Breite und Länge nur zusammen eintragen.');
            const body = { name: name.value, customer_id: isHaendler || !cust.value ? null : Number(cust.value), address: addr.value, lat: la, lng: ln, radius_m: r, kind };
            if (color) body.color = color;
            if (!isHaendler && !site && !cust.value && autoCust.checked) body.create_customer = true;
            try {
              await api(site ? `/sites/${site.id}` : '/sites', { method: site ? 'PATCH' : 'POST', body });
              d.close();
              route();
            } catch (ex) {
              err.textContent = ex.message;
            }
          },
        },
        'Speichern',
      ),
      h('button', { onclick: () => d.close() }, 'Abbrechen'),
    ),
  );
  updateCustomerUi();
  name.focus();
}

// Weitere Punkte eines Ortes (Parkplatz, andere Seite), von der App gelernt. Der Chef kann sie löschen.
function extraPointsBox(site) {
  const box = h('div', { style: 'margin:10px 0' }, h('label', {}, 'Weitere Punkte (von der App gelernt)'));
  for (const p of site.extra_points) {
    const row = h(
      'div',
      { class: 'row', style: 'align-items:center;gap:8px;margin:4px 0' },
      h('a', { href: `https://www.google.com/maps?q=${p.lat},${p.lng}`, target: '_blank', rel: 'noopener' }, `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)} ↗`),
      h(
        'button',
        {
          type: 'button',
          class: 'small',
          onclick: async () => {
            try {
              await api(`/sites/${site.id}/points/${p.id}`, { method: 'DELETE' });
              row.remove();
            } catch (ex) {
              alert(ex.message);
            }
          },
        },
        'Löschen',
      ),
    );
    box.append(row);
  }
  return box;
}

function customerDialog(c) {
  // Ältere Kunden haben nur einen Namen: der gilt dann als Firmenname.
  const v = { ...(c ?? { kind: 'firma', country: 'Deutschland' }) };
  if (c && !v.company && !v.first_name && !v.last_name) v.company = c.name;
  const inp = (id, value, extra = {}) => h('input', { id, value: value ?? '', style: 'max-width:none', ...extra });
  const field = (label, el, grow = 1) => h('div', { style: `flex:${grow} 1 120px;min-width:0` }, h('label', { for: el.id }, label), el);
  const f = {
    company: inp('k-firma', v.company, { placeholder: 'zum Beispiel Hausverwaltung Berg GmbH' }),
    contact_person: inp('k-ansprech', v.contact_person),
    salutation: h('select', { id: 'k-anrede' }, ...['', 'Frau', 'Herr', 'Familie', 'Divers'].map((x) => h('option', { value: x, selected: (v.salutation ?? '') === x }, x || '–'))),
    first_name: inp('k-vorname', v.first_name),
    last_name: inp('k-nachname', v.last_name),
    street: inp('k-strasse', v.street, { placeholder: 'Straße und Hausnummer' }),
    zip: inp('k-plz', v.zip, { inputmode: 'numeric', maxlength: 10 }),
    city: inp('k-ort', v.city),
    country: inp('k-land', v.country ?? 'Deutschland'),
    phone: inp('k-tel', v.phone, { type: 'tel' }),
    email: inp('k-mail', v.email, { type: 'email' }),
    customer_no: inp('k-nr', v.customer_no, { placeholder: 'wie in LexOffice' }),
    hourly_rate: inp('k-satz', showNum(v.hourly_rate), { inputmode: 'decimal', placeholder: 'Betrag in € eintragen' }),
    note: h('textarea', { id: 'k-notiz', rows: 2, style: 'width:100%;max-width:none' }, v.note ?? ''),
  };
  let kind = v.kind === 'privat' ? 'privat' : 'firma';
  // Beim Wechsel zwischen Firma und Privatperson bleibt der Name erhalten: „Herr Stefan Schmortte“ wird Anrede, Vorname, Nachname (und zurück).
  const carryName = (k) => {
    if (k === 'privat' && !f.first_name.value.trim() && !f.last_name.value.trim() && f.company.value.trim()) {
      const words = f.company.value.trim().split(/\s+/);
      const sal = ['Frau', 'Herr', 'Familie', 'Divers'].find((x) => x.toLowerCase() === (words[0] ?? '').toLowerCase());
      if (sal) { f.salutation.value = sal; words.shift(); }
      if (words.length >= 2) { f.first_name.value = words.slice(0, -1).join(' '); f.last_name.value = words[words.length - 1]; }
      else f.last_name.value = words.join(' ');
    } else if (k === 'firma' && !f.company.value.trim()) {
      f.company.value = [f.salutation.value, f.first_name.value.trim(), f.last_name.value.trim()].filter(Boolean).join(' ');
    }
  };
  const kindBtn = (k, label) => h('button', { type: 'button', class: 'small', 'aria-pressed': String(kind === k), onclick: () => { kind = k; carryName(k); showKind(); } }, label);
  const kinds = [kindBtn('firma', 'Firma'), kindBtn('privat', 'Privatperson')];
  const firmaBox = h('div', {}, h('div', { class: 'row' }, field('Firmenname', f.company, 2), field('Ansprechpartner (optional)', f.contact_person, 2)));
  const personBox = h('div', {}, h('div', { class: 'row' }, field('Anrede', f.salutation, 1), field('Vorname', f.first_name, 2), field('Nachname', f.last_name, 2)));
  const showKind = () => {
    kinds[0].setAttribute('aria-pressed', String(kind === 'firma'));
    kinds[1].setAttribute('aria-pressed', String(kind === 'privat'));
    firmaBox.style.display = kind === 'firma' ? '' : 'none';
    personBox.style.display = kind === 'privat' ? '' : 'none';
  };
  const err = h('p', { class: 'error' });
  const rateWarn = h('p', { class: 'missing' }, '⚠ Stundensatz fehlt. Ohne ihn gibt es im Bericht keinen Betrag.');
  const showRateWarn = () => {
    const missing = f.hourly_rate.value.trim() === '';
    rateWarn.style.display = missing ? '' : 'none';
    f.hourly_rate.classList.toggle('is-missing', missing);
  };
  f.hourly_rate.addEventListener('input', showRateWarn);
  showRateWarn();
  const d = openDialog(
    h('h2', {}, c ? 'Kunde bearbeiten' : 'Neuer Kunde'),
    h('div', { class: 'actions', style: 'margin:0 0 6px' }, ...kinds),
    firmaBox,
    personBox,
    h('div', { class: 'row' }, field('Straße und Hausnummer', f.street, 3)),
    h('div', { class: 'row' }, field('PLZ', f.zip, 1), field('Ort', f.city, 2), field('Land', f.country, 1)),
    h('div', { class: 'row' }, field('Telefon', f.phone, 1), field('E-Mail (für Stundennachweise)', f.email, 2)),
    h('div', { class: 'row' }, field('Kundennummer', f.customer_no, 1), field('Stundensatz in € pro Stunde', f.hourly_rate, 1)),
    rateWarn,
    h('label', { for: 'k-notiz' }, 'Notiz (optional)'),
    f.note,
    err,
    h(
      'div',
      { class: 'actions', style: 'margin-top:14px' },
      h(
        'button',
        {
          class: 'primary',
          onclick: async () => {
            const r = num(f.hourly_rate.value);
            if (Number.isNaN(r)) return (err.textContent = 'Der Stundensatz muss eine Zahl sein.');
            const body = { kind, hourly_rate: r };
            for (const k of ['contact_person', 'company', 'salutation', 'first_name', 'last_name', 'street', 'zip', 'city', 'country', 'phone', 'email', 'customer_no', 'note']) body[k] = f[k].value.trim();
            if (kind === 'firma') Object.assign(body, { salutation: '', first_name: '', last_name: '' });
            else Object.assign(body, { company: '', contact_person: '' });
            try {
              await api(c ? `/customers/${c.id}` : '/customers', { method: c ? 'PATCH' : 'POST', body });
              d.close();
              route();
            } catch (ex) {
              err.textContent = ex.message;
            }
          },
        },
        'Speichern',
      ),
      h('button', { onclick: () => d.close() }, 'Abbrechen'),
    ),
  );
  showKind();
  // Neue Kunden bekommen die nächste freie Kundennummer als Vorschlag.
  if (!c) api('/customers/next-number').then((n) => { if (!f.customer_no.value) f.customer_no.value = n.customer_no; }).catch(() => {});
  (kind === 'firma' ? f.company : f.first_name).focus();
}

// --- Tagesansicht ----------------------------------------------------------
const SVG_NS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

const toDateStr = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fmtDateTime = (ms) => new Date(ms).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtTime = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
function fmtDuration(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  return `${Math.floor(min / 60)}:${pad2(min % 60)} h`;
}

// Zeichnet den Weg als einfache Linie (ohne Kartendienst), Nord ist oben.
function trackSvg(points, sites = []) {
  const W = 640;
  const H = 340;
  const P = 24;
  if (points.length === 0) return h('p', { class: 'hint' }, 'Keine GPS-Punkte für diesen Tag.');
  const mPerDeg = 111195;
  const near = sites.filter((s) => s.lat != null && s.lng != null && points.some((p) => Math.hypot((p.lat - s.lat) * mPerDeg, (p.lng - s.lng) * mPerDeg * Math.cos((s.lat * Math.PI) / 180)) < 1500));
  const lats = [...points.map((p) => p.lat), ...near.flatMap((s) => [s.lat - s.radius_m / mPerDeg, s.lat + s.radius_m / mPerDeg])];
  const lngs = [...points.map((p) => p.lng), ...near.flatMap((s) => [s.lng - s.radius_m / mPerDeg, s.lng + s.radius_m / mPerDeg])];
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const k = Math.cos(((minLat + maxLat) / 2) * (Math.PI / 180));
  const spanX = Math.max((maxLng - minLng) * k, 1e-5);
  const spanY = Math.max(maxLat - minLat, 1e-5);
  const scale = Math.min((W - 2 * P) / spanX, (H - 2 * P) / spanY);
  const x = (lng) => P + ((lng - minLng) * k - 0) * scale + ((W - 2 * P) - spanX * scale) / 2;
  const y = (lat) => P + (maxLat - lat) * scale + ((H - 2 * P) - spanY * scale) / 2;
  const line = points.map((p) => `${x(p.lng).toFixed(1)},${y(p.lat).toFixed(1)}`).join(' ');
  const circles = near.flatMap((s) => [
    svg('circle', { cx: x(s.lng), cy: y(s.lat), r: Math.max(4, (s.radius_m / mPerDeg) * scale), fill: s.color, 'fill-opacity': 0.18, stroke: s.color, 'stroke-width': 2 }),
    svg('text', { x: x(s.lng), y: y(s.lat) + 4, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#1b1c1e' }, s.name),
  ]);
  const first = points[0];
  const last = points[points.length - 1];
  return svg(
    'svg',
    { viewBox: `0 0 ${W} ${H}`, class: 'track', role: 'img', 'aria-label': 'Gefahrener Weg' },
    svg('rect', { width: W, height: H, rx: 10, fill: '#f2f3f4' }),
    ...circles,
    svg('polyline', { points: line, fill: 'none', stroke: '#2b2d31', 'stroke-width': 3, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
    svg('circle', { cx: x(first.lng), cy: y(first.lat), r: 7, fill: '#1f8a3b', stroke: '#fff', 'stroke-width': 2 }),
    svg('circle', { cx: x(last.lng), cy: y(last.lat), r: 7, fill: '#c62828', stroke: '#fff', 'stroke-width': 2 }),
  );
}



// --- Zeitbalken (senkrecht): Baustellen in ihrer Farbe, Fahrten gelb mit Transporter ------------
const PX_PER_MIN = 1.25;
const MIN_TRAVEL_MS = 2 * 60000;

function vanIcon(size = 26) {
  return svg(
    'svg',
    { viewBox: '0 0 34 20', width: size, height: size * (20 / 34), 'aria-hidden': 'true', style: 'flex:none' },
    svg('rect', { x: 1, y: 2, width: 19, height: 12, rx: 2, fill: '#4B5159' }),
    svg('path', { d: 'M20 5h6.2l5.3 4.2V14H20z', fill: '#4B5159' }),
    svg('path', { d: 'M22 6.8h3.6l3 2.4H22z', fill: '#F5C400' }),
    svg('circle', { cx: 8, cy: 15.5, r: 3, fill: '#4B5159', stroke: '#F5C400', 'stroke-width': 1.5 }),
    svg('circle', { cx: 26, cy: 15.5, r: 3, fill: '#4B5159', stroke: '#F5C400', 'stroke-width': 1.5 }),
  );
}

function isLight(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150;
}

// Macht aus den Abschnitten die Blöcke des Tages. Die Zeit dazwischen ist Fahrt.
function buildBlocks(day, siteById) {
  const end = day.ended_at ?? Date.now();
  const segs = [...(day.segments ?? [])]
    .filter((s) => s.kind !== 'travel') // „Weiter wie Fahrt“ am Handy: zählt einfach als Fahrt
    .sort((a, b) => a.started_at - b.started_at)
    .map((s) => ({ ...s, ended_at: s.ended_at ?? end }));
  const out = [];
  // Aus Clockodo übernommene Tage kennen keine Fahrten: Lücken heißen dort „nicht erfasst“.
  const imported = String(day.client_id ?? '').startsWith('clk-');
  let cursor = day.started_at;
  for (const s of segs) {
    if (s.started_at - cursor >= MIN_TRAVEL_MS) {
      out.push(imported ? { type: 'travel', gap: true, label: 'nicht erfasst', start: cursor, end: s.started_at } : { type: 'travel', label: out.length === 0 ? 'Anfahrt' : 'Fahrt', start: cursor, end: s.started_at });
    }
    const start = Math.max(s.started_at, cursor);
    out.push({ type: 'site', seg: s, site: s.site_id != null ? siteById.get(s.site_id) : null, start, end: Math.max(start, s.ended_at) });
    cursor = Math.max(cursor, s.ended_at);
  }
  if (end - cursor >= MIN_TRAVEL_MS) {
    out.push(imported ? { type: 'travel', gap: true, label: 'nicht erfasst', start: cursor, end } : { type: 'travel', label: !segs.length ? 'Unterwegs' : day.ended_at ? 'Heimfahrt' : 'Unterwegs', start: cursor, end });
  }
  assignTrips(out, day.trip_marks ?? [], siteById);
  return out;
}

// Eine Fahrt-Gruppe ist alles zwischen zwei Baustellen-Blöcken, was nicht Baustelle ist: Fahrten und Händler.
// Fährt man von Baustelle X weg und kommt zu X zurück, ist das automatisch eine Materialfahrt für X (Streifen in der Farbe von X).
// Der Chef kann pro Gruppe ändern: normale Fahrt, oder Materialfahrt für eine andere Baustelle.
const isHaendlerBlock = (b) => b.type === 'site' && b.site?.kind === 'haendler';
const isRunBlock = (b) => (b.type === 'travel' && !b.gap) || isHaendlerBlock(b);
function assignTrips(blocks, marks, siteById) {
  let i = 0;
  while (i < blocks.length) {
    if (!isRunBlock(blocks[i])) { i += 1; continue; }
    let j = i;
    while (j < blocks.length && isRunBlock(blocks[j])) j += 1;
    const prev = blocks[i - 1];
    const next = blocks[j];
    const real = (b) => b && b.type === 'site' && b.site && !b.site.system && b.site.kind !== 'haendler';
    const auto = real(prev) && real(next) && prev.site.id === next.site.id ? prev.site : null;
    const key = blocks[i].start;
    const mark = marks.find((m) => m.started_at === key) ?? null;
    const isPrivate = mark?.mode === 'private';
    const material = mark ? (mark.mode === 'material' ? siteById.get(mark.site_id) ?? null : null) : auto;
    // Anfahrt: Fahrt, die bei einer Baustelle endet. Heimfahrt: Fahrt, die bei einer Baustelle beginnt und nicht an einer anderen endet.
    const anfahrtSite = !material && !mark && real(next) ? next.site : null;
    const heimSite = !material && !mark && !anfahrtSite && real(prev) ? prev.site : null;
    for (let k = i; k < j; k += 1) {
      const b = blocks[k];
      let target = null;
      let note = '';
      if (material) { target = material; note = `Material für ${material.name}`; }
      else if (b.type === 'travel' && anfahrtSite) { target = anfahrtSite; note = `Anfahrt zu ${anfahrtSite.name}`; }
      else if (b.type === 'travel' && heimSite) { target = heimSite; note = `Heimfahrt von ${heimSite.name}`; }
      b.trip = { key, target: material, auto, mark };
      b.isPrivate = isPrivate;
      b.stripeTarget = target;
      b.stripeNote = note;
    }
    i = j;
  }
}

// --- Kein Dienst: ein Wort am Tag ------------------------------------------------
const MARK_NAME = { frei: 'Frei', urlaub: 'Urlaub', krank: 'Krank' };

// --- Baustelle suchen: Eingabefeld über der Auswahl. Zuletzt benutzte stehen oben. ---------
const RECENT_KEY = 'spur-baustellen-zuletzt';
const recentSites = () => { try { return JSON.parse(storage('get', RECENT_KEY) || '[]'); } catch { return []; } };
function rememberSite(id) {
  if (id) storage('set', RECENT_KEY, JSON.stringify([Number(id), ...recentSites().filter((x) => x !== Number(id))].slice(0, 5)));
}
function searchSelect(sel, sites) {
  const info = new Map(sites.map((x) => [String(x.id), x]));
  const norm = (t) => String(t ?? '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[̀-ͯ]/g, '');
  let all = [];
  const input = h('input', { type: 'search', class: 'site-search', placeholder: '🔍 Suchen: Name, Kunde, Adresse', 'aria-label': 'Baustelle suchen', autocomplete: 'off' });
  const changed = () => { sel.dispatchEvent(new Event('input')); };
  const draw = (keep) => {
    const words = norm(input.value).split(/\s+/).filter(Boolean);
    const empty = all.filter((o) => o.value === '');
    const rest = all.filter((o) => o.value !== '');
    const hits = rest.filter((o) => words.every((w) => norm(`${o.textContent} ${info.get(o.value)?.address ?? ''} ${info.get(o.value)?.customer_name ?? ''}`).includes(w)));
    if (words.length) {
      if (hits.length) sel.replaceChildren(...hits);
      else sel.replaceChildren(h('option', { value: '' }, 'Nichts gefunden'));
      sel.value = hits.some((o) => o.value === keep) ? keep : (hits[0]?.value ?? '');
      sel.size = Math.max(2, Math.min(6, hits.length));
    } else {
      const top = recentSites().map((id) => rest.find((o) => o.value === String(id))).filter(Boolean);
      const others = rest.filter((o) => !top.includes(o));
      sel.replaceChildren(...empty, ...(top.length ? [h('optgroup', { label: 'Zuletzt benutzt' }, ...top), h('optgroup', { label: 'Alle' }, ...others)] : others));
      sel.size = 1;
      if (keep != null && all.some((o) => o.value === keep)) sel.value = keep;
    }
  };
  const refresh = () => {
    all = [...sel.querySelectorAll('option')];
    input.value = '';
    const chosen = all.find((o) => o.defaultSelected)?.value;
    const first = recentSites().map(String).find((id) => all.some((o) => o.value === id));
    draw(chosen ?? (all.some((o) => o.value === '') ? '' : first ?? all[0]?.value));
  };
  input.addEventListener('input', () => { draw(sel.value); changed(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); sel.size = 1; sel.focus(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); sel.focus(); }
  });
  sel.addEventListener('click', () => { if (sel.size > 1) sel.size = 1; });
  refresh();
  return { input, refresh };
}

// --- Gewählten Balken zeigen: alle anderen im Nebel, das Fenster steht daneben --------------
function markBlock(d, node) {
  const others = [...document.querySelectorAll('main .wblock, main .timeline .block')].filter((x) => x !== node);
  for (const x of others) x.classList.add('nebel');
  node.classList.add('gewaehlt');
  let done = false;
  const reset = () => {
    if (done) return;
    done = true;
    for (const x of others) x.classList.remove('nebel');
    node.classList.remove('gewaehlt');
    d.classList.remove('beside');
    d.removeAttribute('style');
    d._reset = null;
  };
  d._reset = reset;
  d.addEventListener('close', () => reset(), { once: true });
  if (window.innerWidth < 800) return;
  const r = node.getBoundingClientRect();
  const w = 400;
  const left = r.right + 14 + w <= window.innerWidth - 8 ? r.right + 14 : r.left - 14 - w;
  if (left < 8) return;
  d.classList.add('beside');
  Object.assign(d.style, { width: `${w}px`, margin: '0', right: 'auto', bottom: 'auto', left: `${left}px`, top: '12px' });
  const top = Math.max(12, Math.min(r.top, window.innerHeight - d.offsetHeight - 12));
  d.style.top = `${top}px`;
  d.style.maxHeight = `${window.innerHeight - top - 12}px`;
}

// --- Fahrt am Rand des Tages löschen --------------------------------------------------------
function travelEdge(day, b) {
  if (!day || day.ended_at == null) return null;
  const segs = (day.segments ?? []).filter((s) => s.kind !== 'travel');
  if (!segs.length) return null;
  if (b.start === day.started_at && b.end <= Math.min(...segs.map((s) => s.started_at))) return 'start';
  if (b.end === day.ended_at && b.start >= Math.max(...segs.map((s) => s.ended_at ?? day.ended_at))) return 'end';
  return null;
}
async function cutTravel(day, b, edge, dlg) {
  const text = edge === 'end' ? `Der Tag endet dann um ${fmtTime(b.start)} Uhr.` : `Der Tag beginnt dann um ${fmtTime(b.end)} Uhr.`;
  if (!confirm(`Fahrt von ${fmtTime(b.start)} bis ${fmtTime(b.end)} Uhr löschen?\n\n${text}\nZurückholen: in der Tagesansicht „Original wiederherstellen“.`)) return;
  try {
    await api(`/days/${day.id}/cut`, { method: 'POST', body: { edge } });
    dlg.close();
    route();
  } catch (ex) { alert(ex.message); }
}

// --- Heimfahrt direkt von der Baustelle: Vorschlag unter dem Tag ----------------------------
async function homewayHint(user, pd, frame, foot) {
  const last = [...pd.blocks].reverse().find((b) => b.type === 'site' && b.seg.kind === 'work');
  if (!last?.site || last.site.system || last.site.kind === 'haendler') return;
  if (!pd.blocks.some((b) => b.type === 'travel' && !b.gap && b.start >= last.end)) return;
  const r = await api(`/homeway?user_id=${user.id}&date=${pd.key}`).catch(() => null);
  if (!r?.applies) return;
  const key = `spur-heim-${user.id}-${pd.key}`;
  const stamp = `${frame.fe}:${r.end ?? ''}`;
  const differs = (ms) => ms != null && Math.abs(ms - frame.fe) >= 5 * 60000;
  const others = r.others.filter((o) => differs(o.end));
  if (storage('get', key) === stamp || (!differs(r.end) && !others.length && !r.reason)) return;
  const chip = h('button', { class: 'small heim', onclick: () => {
    const err = h('p', { class: 'error' });
    const take = async (end) => {
      try {
        if (end <= frame.fs) throw new Error('Das Ende läge vor dem Beginn.');
        await frame.save(frame.fs, end);
        storage('set', key, `${end}:${r.end ?? ''}`);
        d.close();
        route();
      } catch (ex) { err.textContent = ex.message; }
    };
    const d = openDialog(
      h('h2', {}, `Heimfahrt · ${user.name} · ${pd.key.split('-').reverse().join('.')}`),
      h('p', {}, `Letzte Baustelle: ${r.site}. Abfahrt ${fmtTime(r.depart)} Uhr. Der Rahmen endet jetzt um ${fmtTime(frame.fe)} Uhr.`),
      r.reason ? h('p', { class: 'missing' }, r.reason) : h('p', {}, `Nach Hause: ${showNum(r.home_km)} km, ${r.home_min} Min. Zur Firma: ${showNum(r.firma_km)} km, ${r.firma_min} Min. ${r.to_home ? 'Nach Hause ist nicht weiter: es zählt bis zu Hause.' : 'Nach Hause ist weiter: es zählt so lange wie der Weg zur Firma.'}`),
      r.others.length ? h('p', { class: 'hint' }, 'Ist er mitgefahren, gilt das Ende vom Fahrer.') : null,
      err,
      h('div', { class: 'actions', style: 'flex-wrap:wrap' },
        r.end != null ? h('button', { class: 'primary', onclick: () => take(r.end) }, `Ende ${fmtTime(r.end)} übernehmen`) : null,
        ...r.others.map((o) => h('button', { onclick: () => take(o.end) }, `Wie ${o.name}: ${fmtTime(o.end)}`)),
        h('button', { onclick: () => { storage('set', key, stamp); chip.remove(); d.close(); } }, 'So lassen'),
        h('button', { onclick: () => d.close() }, 'Abbrechen')),
    );
  } }, differs(r.end) ? `🏠 Heimfahrt: Ende ${fmtTime(r.end)}?` : '🏠 Heimfahrt prüfen');
  foot.append(chip);
}

// --- Foto-Link für den Bauherrn: Fotos aussuchen, Link erzeugen, selbst verschicken ---------
async function shareDialog(customerId) {
  const [sites, shares] = await Promise.all([api('/sites?all=1'), api('/shares')]);
  const mine = sites.filter((s) => !s.system && s.kind !== 'haendler' && (!customerId || s.customer_id === customerId));
  if (!mine.length) { openDialog(h('h2', {}, 'Fotos für den Bauherrn'), h('p', {}, 'Bei diesem Kunden gibt es keine Baustelle.'), h('div', { class: 'actions' }, h('button', { onclick: () => $('dialog').close() }, 'Schließen'))); return; }
  const siteSel = h('select', { id: 'sh-site', style: 'max-width:none' }, ...mine.map((s) => h('option', { value: s.id }, `${s.name}${s.customer_name ? ' · ' + s.customer_name : ''}`)));
  const fromIn = h('input', { type: 'date', id: 'sh-von', value: ymd(new Date(Date.now() - 13 * 86400000)), style: 'width:auto' });
  const toIn = h('input', { type: 'date', id: 'sh-bis', value: ymd(new Date()), style: 'width:auto' });
  const grid = h('div', { class: 'share-grid' });
  const out = h('div', {});
  const err = h('p', { class: 'error' });
  const make = h('button', { class: 'primary', disabled: true }, 'Link erstellen');
  const chosen = () => [...grid.querySelectorAll('input:checked')].map((x) => Number(x.value));
  const count = () => { const n = chosen().length; make.disabled = !n; make.textContent = n ? `Link erstellen (${n} ${n === 1 ? 'Foto' : 'Fotos'})` : 'Link erstellen'; };
  let seq = 0;
  const load = async () => {
    const my = ++seq;
    err.textContent = ''; out.replaceChildren();
    try {
      const list = await api(`/shares/photos?site_id=${siteSel.value}&from=${fromIn.value}&to=${toIn.value}`);
      if (my !== seq) return;
      grid.replaceChildren(...(list.length ? list.map((p) => {
        const img = h('img', { alt: 'Foto' });
        photoUrl(p.id).then((u) => { img.src = u; }).catch(() => {});
        return h('label', {}, h('input', { type: 'checkbox', value: p.id, checked: true, onchange: count }), img, h('span', {}, `${dmyShort(ymd(new Date(p.taken_at))).slice(0, 6)} ${fmtTime(p.taken_at)}`));
      }) : [h('p', { class: 'hint' }, 'In diesem Zeitraum gibt es keine Fotos zu dieser Baustelle.')]));
      count();
    } catch (ex) { err.textContent = ex.message; }
  };
  make.onclick = async () => {
    try {
      const r = await api('/shares', { method: 'POST', body: { site_id: Number(siteSel.value), photo_ids: chosen() } });
      const url = `${location.origin}/f/${r.token}`;
      const text = `Guten Tag, hier sind die Fotos von den Arbeiten: ${url}\nDer Link gilt bis ${dmyShort(ymd(new Date(r.expires_at)))}. Viele Grüße`;
      const link = h('input', { type: 'text', readonly: true, value: url, style: 'width:100%;max-width:none', onfocus: (e) => e.target.select() });
      out.replaceChildren(
        h('p', {}, h('strong', {}, 'Link ist fertig. Gültig 14 Tage. Spur schickt nichts selbst.')),
        link,
        h('div', { class: 'actions', style: 'flex-wrap:wrap' },
          h('button', { class: 'primary', onclick: async (e) => { try { await navigator.clipboard.writeText(text); e.target.textContent = 'Kopiert'; } catch { link.select(); e.target.textContent = 'Bitte von Hand kopieren'; } } }, 'Nachricht kopieren'),
          h('a', { href: `https://wa.me/?text=${encodeURIComponent(text)}`, target: '_blank', rel: 'noopener noreferrer' }, 'Mit WhatsApp schicken'),
          h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Ansehen, was der Bauherr sieht')));
      link.scrollIntoView({ block: 'nearest' });
    } catch (ex) { err.textContent = ex.message; }
  };
  for (const el of [siteSel, fromIn, toIn]) el.addEventListener('change', load);
  const ids = new Set(mine.map((s) => s.id));
  const old = shares.filter((x) => ids.has(x.site_id));
  const d = openDialog(
    h('div', { class: 'actions', style: 'justify-content:space-between;align-items:center;margin:0' }, h('h2', { style: 'margin:0' }, 'Fotos für den Bauherrn'), h('button', { class: 'small', 'aria-label': 'Schließen', onclick: () => d.close() }, '✕')),
    h('label', { for: 'sh-site', style: 'margin-top:12px' }, 'Baustelle'), siteSel,
    h('p', {}, 'Von ', fromIn, ' bis ', toIn),
    h('p', { class: 'hint' }, 'Haken weg = dieses Foto sieht der Bauherr nicht.'),
    grid, err,
    h('div', { class: 'actions' }, make),
    out,
    old.length ? h('div', {}, h('h2', { style: 'margin-top:18px' }, 'Gültige Links'), ...old.map((x) => h('p', { style: 'margin:4px 0' },
      h('a', { href: `/f/${x.token}`, target: '_blank', rel: 'noopener noreferrer' }, `${x.site}: ${x.count} Fotos`), ` bis ${dmyShort(ymd(new Date(x.expires_at)))} `,
      h('button', { class: 'small danger', onclick: async (e) => { if (!confirm('Link sperren? Der Bauherr kann die Fotos dann nicht mehr öffnen.')) return; await api(`/shares/${x.id}`, { method: 'DELETE' }); e.target.closest('p').remove(); } }, 'Sperren')))) : null,
  );
  load();
}

// --- Baustellen-Seite: ein fester Link pro Baustelle. Der Kunde sieht nur Fotos, die hier auf die Seite gestellt wurden ---------
async function sitePageDialog(customerId, siteId) {
  const sites = await api('/sites?all=1');
  const mine = sites.filter((s) => !s.system && s.kind !== 'haendler' && (!customerId || s.customer_id === customerId));
  if (!mine.length) { openDialog(h('h2', {}, 'Baustellen-Seite'), h('p', {}, 'Bei diesem Kunden gibt es keine Baustelle.'), h('div', { class: 'actions' }, h('button', { onclick: () => $('dialog').close() }, 'Schließen'))); return; }
  const siteSel = h('select', { id: 'bs-site', style: 'max-width:none' }, ...mine.map((s) => h('option', { value: s.id, selected: s.id === siteId }, `${s.name}${s.customer_name ? ' · ' + s.customer_name : ''}`)));
  const body = h('div', {});
  const err = h('p', { class: 'error' });
  const photoDate = (p) => dmyShort(ymd(new Date(p.taken_at)));
  // Erst laden, wenn das Foto ins Bild kommt: hier stehen alle Fotos der Baustelle.
  const seen = new IntersectionObserver((list) => {
    for (const e of list) {
      if (!e.isIntersecting) continue;
      seen.unobserve(e.target);
      photoUrl(Number(e.target.dataset.id)).then((u) => { e.target.src = u; }).catch(() => {});
    }
  });
  let seq = 0;
  const run = async (fn) => { err.textContent = ''; try { await fn(); await load(); } catch (ex) { err.textContent = ex.message; } };

  // Eine Gruppe Fotos mit Haken. actions: [Beschriftung, neuer Zustand, Hauptknopf?]
  const group = (id, title, hint, photos, actions) => {
    const items = photos.map((p) => ({ id: p.id, caption: `${photoDate(p)}, ${fmtTime(p.taken_at)} Uhr` }));
    const tiles = photos.map((p, i) => h('div', { class: 'bs-foto' },
      h('label', {}, h('input', { type: 'checkbox', value: p.id, onchange: () => count() }), h('img', { alt: 'Foto', 'data-id': p.id }), h('span', {}, photoDate(p))),
      h('button', { class: 'small', type: 'button', onclick: () => photoViewer(items, i) }, 'Groß ansehen')));
    const boxes = tiles.map((t) => t.querySelector('input'));
    const all = h('button', { class: 'small', type: 'button', onclick: () => { const on = boxes.some((b) => !b.checked); for (const b of boxes) b.checked = on; count(); } });
    const buttons = actions.map(([label, state, main]) => [label, h('button', { type: 'button', class: main ? 'primary' : '', onclick: () => run(() => api(`/site-pages/${siteSel.value}/photos`, { method: 'PUT', body: { photo_ids: boxes.filter((b) => b.checked).map((b) => Number(b.value)), state } })) })]);
    const count = () => {
      const n = boxes.filter((b) => b.checked).length;
      all.textContent = n === boxes.length ? 'Alle Haken weg' : 'Alle anhaken';
      for (const [label, b] of buttons) { b.disabled = !n; b.textContent = n ? `${label} (${n})` : label; }
    };
    count();
    for (const t of tiles) seen.observe(t.querySelector('img'));
    return h('section', { id }, h('h2', { style: 'margin:18px 0 4px' }, `${title} (${photos.length})`), h('p', { class: 'hint', style: 'margin:0' }, hint),
      photos.length ? h('div', { class: 'bs-grid' }, ...tiles) : null,
      photos.length ? h('div', { class: 'actions', style: 'flex-wrap:wrap' }, all, ...buttons.map(([, b]) => b)) : null);
  };

  const linkBox = (r) => {
    const site = r.site.id;
    if (!r.link) return h('div', {}, h('p', {}, 'Für diese Baustelle gibt es noch keinen gültigen Link.'), h('button', { class: 'primary', id: 'bs-link', onclick: () => run(() => api(`/site-pages/${site}/link`, { method: 'POST' })) }, 'Festen Link erstellen'));
    const url = `${location.origin}/b/${r.link.token}`;
    const text = `Guten Tag, hier finden Sie die Fotos von der Baustelle: ${url}\nDer Link bleibt gleich, neue Fotos kommen dort dazu. Viele Grüße`;
    const link = h('input', { type: 'text', id: 'bs-url', readonly: true, value: url, 'aria-label': 'Fester Link', style: 'width:100%;max-width:none', onfocus: (e) => e.target.select() });
    return h('div', {}, h('p', { style: 'margin-bottom:4px' }, h('strong', {}, 'Fester Link, ohne Ablauf. Spur schickt nichts selbst.')), link,
      h('div', { class: 'actions', style: 'flex-wrap:wrap;align-items:center' },
        h('button', { onclick: async (e) => { try { await navigator.clipboard.writeText(text); e.target.textContent = 'Kopiert'; } catch { link.select(); e.target.textContent = 'Bitte von Hand kopieren'; } } }, 'Nachricht kopieren'),
        h('a', { href: `https://wa.me/?text=${encodeURIComponent(text)}`, target: '_blank', rel: 'noopener noreferrer' }, 'Mit WhatsApp schicken'),
        h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Ansehen, was der Kunde sieht'),
        h('button', { class: 'danger', id: 'bs-sperren', onclick: () => { if (confirm('Link sperren? Der Kunde kann die Seite dann sofort nicht mehr öffnen. Ein neuer Link hat eine andere Adresse.')) run(() => api(`/site-pages/${site}/link`, { method: 'DELETE' })); } }, 'Sperren')));
  };

  const load = async () => {
    const my = ++seq;
    const r = await api(`/site-pages/${siteSel.value}`);
    if (my !== seq) return;
    const of = (state) => r.photos.filter((p) => p.state === state);
    const top = $('dialog').scrollTop;
    seen.disconnect();
    body.replaceChildren(linkBox(r),
      group('bs-neu', 'Neu', of('neu').length ? 'Der Kunde sieht diese Fotos noch nicht. Anhaken und auf die Seite stellen.' : 'Keine neuen Fotos.', of('neu'), [['Auf die Seite stellen', 'an', true], ['Nicht zeigen', 'aus']]),
      group('bs-an', 'Auf der Seite', of('an').length ? 'Diese Fotos sieht der Kunde.' : 'Der Kunde sieht noch keine Fotos.', of('an'), [['Von der Seite nehmen', 'aus']]),
      of('aus').length ? group('bs-aus', 'Nicht auf der Seite', 'Ausgeblendet. Der Kunde sieht sie nicht.', of('aus'), [['Auf die Seite stellen', 'an']]) : '');
    $('dialog').scrollTop = top;
  };
  siteSel.addEventListener('change', () => { body.replaceChildren(); run(async () => {}); });
  const d = openDialog(
    h('div', { class: 'actions bs-breit', style: 'justify-content:space-between;align-items:center;margin:0' }, h('h2', { style: 'margin:0' }, 'Baustellen-Seite für den Kunden'), h('button', { class: 'small', 'aria-label': 'Schließen', onclick: () => d.close() }, '✕')),
    h('label', { for: 'bs-site', style: 'margin-top:12px' }, 'Baustelle'), siteSel, err, body,
  );
  run(async () => {});
}

// Welche Notiz gehört zu welchem Balken? Ohne Zeit („at“) zum ersten Balken der Baustelle am Tag,
// sonst zum Balken, in dem die Zeit liegt (oder zum nächstgelegenen).
function makeNoteFor(notes, days) {
  const bars = (key, siteId) => days.flatMap((d) => d.segments ?? [])
    .filter((x) => x.kind === 'work' && x.site_id === siteId && !x.deleted_at && toDateStr(new Date(x.started_at)) === key)
    .sort((a, b) => a.started_at - b.started_at);
  const noteFor = (key, siteId, startedAt) => {
    const list = notes.filter((n) => n.date === key && (n.site_id ?? null) === (siteId ?? null) && n.kind !== 'material');
    if (startedAt == null) return list[0] && { ...list[0], ids: [list[0].id] };
    const all = bars(key, siteId);
    const distance = (x, t) => (t < x.started_at ? x.started_at - t : t >= (x.ended_at ?? Infinity) ? t - x.ended_at + 1 : 0);
    const barOf = (n) => (n.at == null ? all[0] : all.reduce((best, x) => (distance(x, n.at) < distance(best, n.at) ? x : best), all[0]));
    const mine = list.filter((n) => barOf(n)?.started_at === startedAt);
    return mine.length ? { ...mine[0], text: mine.map((n) => n.text).join('\n'), ids: mine.map((n) => n.id) } : undefined;
  };
  noteFor.bars = bars;
  return noteFor;
}

// Gemeinsame Fenster für Wochen- und Tagesansicht: Block anklicken, bearbeiten, teilen, löschen.
function makeBlockTools({ user, sites, siteById, rateOf, noteFor, photosFor, inDay = false }) {
  const blockName = (b) => (b.type === 'travel' ? (b.gap ? 'nicht erfasst' : b.isPrivate ? 'Privatfahrt' : b.label) : b.seg.kind === 'break' ? 'Pause' : b.seg.kind === 'private' ? 'Privat' : b.site?.name ?? 'Ohne Baustelle');
  const hm = (ms) => { const x = new Date(ms); return `${pad2(x.getHours())}:${pad2(x.getMinutes())}`; };
  const atTime = (d, v) => { const [H, M] = v.split(':').map(Number); return new Date(d.getFullYear(), d.getMonth(), d.getDate(), H, M).getTime(); };

  // Kleines Fenster beim Klick auf einen Block: Zeit, Betrag, Notiz, Fotos und die Knöpfe Bearbeiten, Teilen, Löschen.
  function blockDialog(b, pd, note, nPhotos, blockNode) {
    const rate = billableBlock(b) ? rateOf(b.site) : null;
    const hours = (b.end - b.start) / 3600000;
    const isSeg = b.type === 'site' && b.seg?.id != null;
    // Kostenlos: Arbeit bei einem Kunden bleibt im Bericht sichtbar, kostet aber 0 €. Termine (Besichtigung ...) haben ihren eigenen Dialog.
    const canFree = isSeg && b.seg.kind === 'work' && !b.seg.activity && b.site && !b.site.system && b.site.kind !== 'haendler';
    const isFree = canFree && b.seg.billing === 'free';
    const toggleFree = async () => {
      try {
        await api(`/segments/${b.seg.id}`, { method: 'PATCH', body: { billing: isFree ? null : 'free' } });
        d.close();
        route();
      } catch (ex) {
        alert(ex.message);
      }
    };
    const pics = h('div', { class: 'row', style: 'gap:8px;margin-top:8px;min-height:82px' });
    const edge = b.type === 'travel' && !b.gap ? travelEdge(b.day, b) : null;
    const iconBtn = (label, onclick, extra = {}) => h('button', { class: 'small', onclick, ...extra }, label);
    const d = openDialog(
      h('div', { class: 'actions', style: 'justify-content:space-between;align-items:center;margin:0' }, h('h2', { style: 'margin:0' }, blockName(b)), h('button', { class: 'small', 'aria-label': 'Schließen', onclick: () => d.close() }, '✕')),
      h('p', { class: 'bdate' }, pd.d.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit' })),
      b.site?.customer_name ? h('p', { class: 'hint', style: 'margin:2px 0 0' }, b.site.customer_name) : null,
      note ? h('p', { class: 'wnote-pop' }, note.text) : null,
      h('p', { style: 'margin:12px 0 4px' }, `${fmtTime(b.start)} – ${fmtTime(b.end)} Uhr · ${fmtH(b.end - b.start)}`),
      canFree && isFree ? h('p', { style: 'margin:0' }, 'Kostenlos: im Bericht mit 0 €. Der Lohn ändert sich nicht.') : null,
      rate != null ? h('p', { style: 'margin:0' }, `${fmtEuro(hours * rate)} · ${showNum(rate)} €/h`) : billableBlock(b) ? h('p', { class: 'hint', style: 'margin:0' }, 'Kein Stundensatz beim Kunden eingetragen.') : null,
      nPhotos ? pics : null,
      h('div', { class: 'actions', style: 'margin-top:14px;flex-wrap:wrap' },
        isSeg ? iconBtn('✎ Bearbeiten', () => { d.close(); editSegmentDialog(b, pd, note); }, { class: 'primary' }) : null,
        canFree ? iconBtn(isFree ? 'Wieder berechnen' : 'Kostenlos (0 €)', toggleFree) : null,
        isSeg ? iconBtn('Teilen', () => { d.close(); splitDialog(b); }) : null,
        isSeg && ['work', 'break', 'private'].includes(b.seg.kind) ? iconBtn('Kopieren', () => {
          const st = b.site;
          const cat = b.seg.kind !== 'work' ? b.seg.kind : st?.system ? 'ort' : st?.kind === 'haendler' ? 'haendler' : 'baustelle';
          BALKEN_CLIP = { user_id: user.id, from_name: user.name, cat, site_id: b.seg.kind === 'work' ? b.seg.site_id ?? null : null, start: b.start, end: b.end, date: pd.key, label: blockName(b) };
          d.close(); route();
        }) : null,
        isSeg ? iconBtn('Löschen', () => deleteSegment(b, d), { class: 'small danger' }) : null,
        b.type === 'travel' && b.trip ? iconBtn('Fahrt ändern', () => { d.close(); tripDialog(b.day, b.trip, sites, b); }, { class: 'primary' }) : null,
        edge ? iconBtn('Löschen', () => cutTravel(b.day, b, edge, d), { class: 'small danger' }) : null,
        inDay ? null : h('a', { href: `#/mitarbeiter/${user.id}/${pd.key}`, onclick: () => d.close() }, 'Tagesansicht öffnen'),
      ),
      b.gap ? h('p', { class: 'hint', style: 'margin-top:10px' }, 'Dieser Tag ist aus Clockodo übernommen. Clockodo kennt keine Fahrten, deshalb ist die Zeit dazwischen nicht erfasst und zählt nicht.') : null,
      b.type === 'travel' && !b.gap ? h('p', { class: 'hint', style: 'margin-top:10px' }, 'Eine Fahrt ist die Zeit zwischen zwei Orten. Sie wird kürzer oder länger, wenn du die Abschnitte davor oder danach änderst.') : null,
    );
    if (blockNode) markBlock(d, blockNode);
    if (nPhotos) {
      const blockPhotos = photosFor(b);
      const blockItems = blockPhotos.map((q) => ({ id: q.id, caption: `${fmtTime(q.taken_at)} Uhr` }));
      for (const p of blockPhotos) {
        const img = h('img', { alt: 'Foto', style: 'width:110px;height:82px;object-fit:cover;border-radius:6px;cursor:pointer;background:#eee' });
        photoUrl(p.id).then((url) => { img.src = url; img.onclick = () => photoViewer(blockItems, blockPhotos.indexOf(p)); }).catch(() => {});
        pics.append(img);
      }
    }
  }

  // „Zeiteintrag bearbeiten“: Start, Ende, Art, Baustelle, Beschreibung. Der alte Stand wird still gemerkt.
  function editSegmentDialog(b, pd, note) {
    const seg = b.seg;
    const startIn = h('input', { type: 'time', id: 'e-start', value: hm(seg.started_at), style: 'width:auto' });
    const endIn = h('input', { type: 'time', id: 'e-end', value: hm(seg.ended_at ?? b.end), style: 'width:auto' });
    const durOut = h('strong', { id: 'e-dur' });
    const kindSel = h('select', { id: 'e-kind', style: 'max-width:none' },
      ...[['work', 'Arbeit'], ['break', 'Pause'], ['private', 'Privat (nicht bezahlt)']].map(([v, l]) => h('option', { value: v, selected: seg.kind === v }, l)));
    const choices = sites.filter((x) => !x.archived || x.id === seg.site_id).sort((x, y) => (x.system ? 1 : 0) - (y.system ? 1 : 0) || x.name.localeCompare(y.name, 'de'));
    const siteSel = h('select', { id: 'e-site', style: 'max-width:none' },
      h('option', { value: '' }, '– Baustelle wählen –'),
      ...choices.map((x) => h('option', { value: x.id, selected: x.id === seg.site_id }, `${x.name}${x.kind === 'haendler' ? ' (Händler)' : x.customer_name ? ' · ' + x.customer_name : ''}`)));
    const siteSearch = searchSelect(siteSel, sites);
    const rateOut = h('span', {});
    const desc = h('textarea', { id: 'e-desc', rows: 5, maxlength: 1000, style: 'width:100%;max-width:none;font:inherit;line-height:1.4;padding:8px;box-sizing:border-box' }, note?.text ?? '');
    const count = h('div', { class: 'hint', style: 'text-align:right;margin:2px 0 0' });
    const err = h('p', { class: 'error' });
    const update = () => {
      const st = atTime(pd.d, startIn.value || '00:00'), en = atTime(pd.d, endIn.value || '00:00');
      durOut.textContent = en > st ? fmtH(en - st) : '–';
      const work = kindSel.value === 'work';
      siteSel.disabled = !work;
      siteSearch.input.disabled = !work;
      const site = siteById.get(Number(siteSel.value));
      const r = work ? rateOf(site) : null;
      rateOut.textContent = r != null ? `${showNum(r)} €/h (vom Kunden ${site?.customer_name ?? ''})` : work ? 'kein Stundensatz beim Kunden' : '–';
      count.textContent = `${desc.value.length}/1000`;
    };
    for (const el of [startIn, endIn, kindSel, siteSel, desc]) el.addEventListener('input', update);
    const created = seg.created_at ? fmtDateTime(seg.created_at) : 'unbekannt';
    const changed = seg.updated_at ? fmtDateTime(seg.updated_at) : '–';
    const field = (label, el) => h('div', { style: 'flex:1 1 140px' }, h('label', { for: el.id }, label), el);
    const d = openDialog(
      h('div', { class: 'actions', style: 'justify-content:space-between;align-items:center;margin:0' }, h('h2', { style: 'margin:0' }, 'Zeiteintrag bearbeiten'), h('button', { class: 'small', 'aria-label': 'Schließen', onclick: () => d.close() }, '✕')),
      h('p', { class: 'hint', style: 'margin:4px 0 0' }, `${user.name} · ${pd.d.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}`),
      h('div', { class: 'row', style: 'align-items:flex-end' }, field('Start', startIn), field('Ende', endIn), h('div', { style: 'flex:1 1 100px' }, h('label', {}, 'Dauer'), h('div', { style: 'padding:9px 0' }, durOut))),
      field('Art', kindSel),
      h('div', {}, h('label', { for: 'e-site' }, 'Baustelle'), siteSearch.input, siteSel),
      h('label', {}, 'Stundensatz'), h('div', { style: 'margin:4px 0 8px' }, rateOut),
      h('label', { for: 'e-desc' }, 'Beschreibung (Text zu diesem Balken)'), desc, count,
      h('p', { class: 'hint', style: 'font-size:0.8rem' }, `Erstellt: ${created} – Letzte Änderung: ${changed}`),
      err,
      h('div', { class: 'actions', style: 'margin-top:10px' },
        h('button', { class: 'primary', onclick: async () => {
          err.textContent = '';
          if (!startIn.value || !endIn.value) return (err.textContent = 'Bitte Start und Ende eintragen.');
          const st = atTime(pd.d, startIn.value), en = atTime(pd.d, endIn.value);
          if (en <= st) return (err.textContent = 'Das Ende muss nach dem Start liegen.');
          const kind = kindSel.value;
          const siteId = kind === 'work' ? Number(siteSel.value) || null : null;
          if (kind === 'work' && !siteId) return (err.textContent = 'Bitte eine Baustelle wählen.');
          const body = {};
          if (st !== seg.started_at) body.started_at = st;
          if (en !== (seg.ended_at ?? b.end)) body.ended_at = en;
          if (kind !== seg.kind) body.kind = kind;
          if (siteId !== (seg.site_id ?? null)) body.site_id = siteId;
          try {
            if (Object.keys(body).length) {
              const payload = { started_at: st, ended_at: en, ...body };
              try {
                await api(`/segments/${seg.id}`, { method: 'PATCH', body: payload });
              } catch (ex) {
                if (!ex.data?.neighbors) throw ex;
                const nm = (n) => (n.kind === 'break' ? 'Pause' : n.kind === 'private' ? 'Privat' : siteById.get(n.site_id)?.name ?? 'Abschnitt');
                const lines = ex.data.neighbors.map((n) => n.action === 'remove'
                  ? `• ${nm(n)} (${fmtTime(n.started_at)}–${fmtTime(n.ended_at)}) fällt weg`
                  : `• ${nm(n)} wird ${fmtTime(n.new_started_at)}–${fmtTime(n.new_ended_at)}`);
                if (!confirm(`Das überschneidet sich mit:\n\n${lines.join('\n')}\n\nDie Nachbarn anpassen?`)) return;
                await api(`/segments/${seg.id}`, { method: 'PATCH', body: { ...payload, adjust_neighbors: true } });
              }
            }
            const text = desc.value.trim();
            if (text !== (note?.text ?? '').trim()) {
              const target = siteId ?? seg.site_id;
              const existing = noteFor(pd.key, target, seg.started_at);
              // Eine leere Beschreibung löscht keine Notiz (nichts wird gelöscht).
              if (existing && text) {
                await api(`/notes/${existing.id}`, { method: 'PATCH', body: { text, at: st } });
                // Mehrere Notizen an diesem Balken stehen jetzt zusammen in der ersten.
                for (const id of existing.ids.slice(1)) await api(`/notes/${id}`, { method: 'DELETE' });
              } else if (!existing && text) {
                // Ein späterer Balken bekommt seinen eigenen Text, der erste gilt wie bisher für den Tag.
                const later = noteFor.bars(pd.key, target).some((x) => x.id !== seg.id && x.started_at < st);
                await api('/notes', { method: 'POST', body: { user_id: user.id, client_id: `chef-${user.id}-${pd.key}-${target}-${Date.now()}`, date: pd.key, site_id: target, text, at: later ? st : null } });
              }
            }
            rememberSite(siteId);
            d.close();
            route();
          } catch (ex) {
            err.textContent = ex.message;
          }
        } }, 'Speichern'),
        h('button', { onclick: () => d.close() }, 'Abbrechen'),
      ),
    );
    update();
  }

  // „Teilen“: ein Abschnitt wird zu zwei, zum Beispiel vormittags Baustelle A und nachmittags Baustelle B.
  function splitDialog(b) {
    const seg = b.seg;
    const mid = Math.round((b.start + b.end) / 2 / 300000) * 300000;
    const atIn = h('input', { type: 'time', id: 's-at', value: hm(mid), style: 'width:auto' });
    const err = h('p', { class: 'error' });
    const d = openDialog(
      h('h2', {}, 'Abschnitt teilen'),
      h('p', {}, `${blockName(b)}, ${fmtTime(b.start)} – ${fmtTime(b.end)} Uhr`),
      h('label', { for: 's-at' }, 'Teilen um'), atIn,
      h('p', { class: 'hint' }, 'Danach gibt es zwei Abschnitte mit derselben Baustelle. Den zweiten kannst du dann bearbeiten und einer anderen Baustelle geben.'),
      err,
      h('div', { class: 'actions', style: 'margin-top:10px' },
        h('button', { class: 'primary', onclick: async () => {
          const day = new Date(b.start);
          try {
            await api(`/segments/${seg.id}/split`, { method: 'POST', body: { at: atTime(day, atIn.value) } });
            d.close();
            route();
          } catch (ex) { err.textContent = ex.message; }
        } }, 'Teilen'),
        h('button', { onclick: () => d.close() }, 'Abbrechen'),
      ),
    );
  }

  async function deleteSegment(b, dlg) {
    if (!confirm(`„${blockName(b)}“ von ${fmtTime(b.start)} bis ${fmtTime(b.end)} Uhr löschen?\n\nDer Abschnitt verschwindet aus Wochenansicht und Bericht.\n\nAm Anfang oder Ende des Tages wird der Tag kürzer. Liegt der Abschnitt in der Mitte, zählt die Lücke danach als Fahrt – wenn sie gar nicht zählen soll, stattdessen „Bearbeiten“ und Art „Privat“ wählen.`)) return;
    try {
      await api(`/segments/${b.seg.id}`, { method: 'DELETE' });
      dlg.close();
      route();
    } catch (ex) { alert(ex.message); }
  }
  return { blockName, hm, atTime, blockDialog, editSegmentDialog, splitDialog, deleteSegment };
}

function timelineView(day, siteById, onTrip, onVisit, onBlock) {
  const blocks = buildBlocks(day, siteById);
  if (!blocks.length) return h('p', { class: 'hint' }, 'Noch keine Zeit gebucht.');
  const t0 = Math.floor(day.started_at / 3600000) * 3600000;
  const tEnd = Math.max(...blocks.map((b) => b.end), day.started_at + 3600000);
  const totalMin = (Math.ceil(tEnd / 3600000) * 3600000 - t0) / 60000;
  const box = h('div', { class: 'timeline' });
  for (let m = 0; m <= totalMin; m += 60) {
    box.append(h('div', { class: 'hour', style: `top:${Math.round(m * PX_PER_MIN)}px` }, h('span', {}, fmtTime(t0 + m * 60000))));
  }
  // Kurze Blöcke werden mindestens so hoch gezeichnet, dass man sie lesen kann, und schieben die nächsten ein Stück nach unten.
  let prevBottom = -Infinity;
  for (const b of blocks) {
    const top = Math.max(Math.round(((b.start - t0) / 60000) * PX_PER_MIN), prevBottom + 2);
    const height = Math.max(20, Math.round(((b.end - b.start) / 60000) * PX_PER_MIN) - 2);
    prevBottom = top + height;
    const dur = fmtDuration(b.end - b.start);
    const times = `${fmtTime(b.start)} bis ${fmtTime(b.end)}`;
    const stripe = b.stripeTarget ?? null;
    const priv = b.isPrivate ? 'background:#B8BCC2;color:#1B1C1E;' : '';
    const stripeStyle = stripe ? `background:repeating-linear-gradient(135deg,#F5C400 0 12px,${stripe.color} 12px 24px);color:#1B1C1E;` : '';
    const tripNote = b.isPrivate ? ' · Privatfahrt' : stripe ? ` · ${b.stripeNote}` : '';
    const clickable = onTrip && b.trip ? { class: 'clickable', title: 'Klicken: Fahrt ändern', onclick: () => onTrip(b.trip, b) } : {};
    if (b.gap) {
      box.append(h('div', { class: 'block travel', title: 'Aus Clockodo übernommen: hier ist nichts erfasst', style: `top:${top}px;height:${height}px;background:repeating-linear-gradient(135deg,#E4E6E9 0 8px,#F2F3F4 8px 16px);color:#5A5F66` }, h('div', {}, h('strong', {}, `nicht erfasst · ${dur}`))));
    } else if (b.type === 'travel') {
      box.append(
        h('div', { ...clickable, class: `block travel${stripe ? ' striped' : ''}${clickable.class ? ' clickable' : ''}`, style: `top:${top}px;height:${height}px;${priv || stripeStyle}` }, vanIcon(), h('div', {}, h('strong', { class: stripe ? 'on-stripe' : '' }, `${b.label} · ${dur}${tripNote}`), height >= 44 ? h('div', { class: `small${stripe ? ' on-stripe' : ''}` }, times) : null)),
      );
    } else if (isHaendlerBlock(b)) {
      box.append(
        h('div', { ...clickable, class: `block site${stripe ? ' striped' : ''}${clickable.class ? ' clickable' : ''}`, style: `top:${top}px;height:${height}px;${priv || (stripe ? stripeStyle : `background:${b.site.color};color:#FFFFFF;`)}` }, h('div', {}, h('strong', { class: stripe ? 'on-stripe' : '' }, `${b.site.name} · ${dur}${tripNote}`), height >= 44 ? h('div', { class: `small${stripe ? ' on-stripe' : ''}` }, `${times} · Händler`) : null)),
      );
    } else {
      const color = b.site?.color ?? '#B8BCC2';
      const fg = isLight(color) ? '#1B1C1E' : '#FFFFFF';
      const name = b.seg.kind === 'break' ? 'Pause' : b.seg.kind === 'private' ? 'Privat' : b.site?.name ?? 'Ohne Baustelle';
      const act = b.seg.activity ? ACTIVITY_NAME[b.seg.activity] : null;
      const billNote = act ? ` · ${BILLING_NAME[b.seg.billing ?? 'free']}` : b.seg.kind === 'work' && b.seg.billing === 'free' ? ' · kostenlos' : '';
      const actStyle = act ? `background:repeating-linear-gradient(135deg,#6A4C93 0 12px,${color} 12px 24px);color:#1B1C1E;cursor:pointer;` : `background:${color};color:${fg};`;
      box.append(
        h(
          'div',
          { class: `block site${act ? ' striped clickable' : onBlock && b.seg?.id != null ? ' clickable' : ''}`, title: act ? 'Klicken: Abrechnung ändern' : onBlock ? 'Klicken: bearbeiten' : '', onclick: act && onVisit ? () => onVisit(b.seg) : onBlock && b.seg?.id != null ? (e) => onBlock(b, e.currentTarget) : null, style: `top:${top}px;height:${height}px;${actStyle}` },
          h('div', {}, h('strong', { class: act ? 'on-stripe' : '' }, `${act ? act + ' · ' : ''}${name} · ${dur}${billNote}`), height >= 44 ? h('div', { class: 'small' }, `${times}${b.site?.customer_name ? ` · ${b.site.customer_name}` : ''}${b.seg.source === 'auto' ? ' · automatisch' : ''}`) : null),
        ),
      );
    }
  }
  box.style.height = `${Math.max(Math.round(totalMin * PX_PER_MIN), prevBottom + 4)}px`;
  return box;
}

const ACTIVITY_NAME = { besichtigung: 'Besichtigung', aufmass: 'Aufmaß', besprechung: 'Besprechung', sonstiges: 'Termin' };
const BILLING_NAME = { bill: 'wird berechnet', free: 'nicht berechnet, 0 € im Bericht', hide: 'nicht im Bericht' };

// Termin (Besichtigung, Aufmaß ...): nur der Chef entscheidet, ob er berechnet wird.
function visitDialog(seg) {
  const cur = seg.billing ?? 'free';
  const err = h('p', { class: 'error' });
  const save = async (billing) => {
    try {
      await api(`/segments/${seg.id}`, { method: 'PATCH', body: { billing } });
      d.close();
      route();
    } catch (ex) {
      err.textContent = ex.message;
    }
  };
  const btn = (key, text) => h('button', { class: cur === key ? 'primary' : '', onclick: () => save(key) }, text);
  const d = openDialog(
    h('h2', {}, `${ACTIVITY_NAME[seg.activity] ?? 'Termin'} · ${fmtTime(seg.started_at)} bis ${seg.ended_at ? fmtTime(seg.ended_at) : 'läuft'}`),
    h('p', { class: 'hint' }, `Jetzt: ${BILLING_NAME[cur]}. Der Lohn ändert sich dadurch nicht.`),
    h('div', { class: 'actions', style: 'margin-top:14px;flex-wrap:wrap' },
      btn('free', 'Nicht berechnet, aber zeigen (0 €)'),
      btn('bill', 'Berechnen'),
      btn('hide', 'Nicht im Kundenbericht zeigen'),
      h('button', { onclick: () => d.close() }, 'Abbrechen')),
    err,
  );
}

const KIND_LABEL = { work: 'Arbeit', travel: 'Anfahrt', private: 'Privat', break: 'Pause' };
const KIND_COLOR = { travel: '#F5C400', private: '#B8BCC2', break: '#B8BCC2' };

// Zeitabschnitte eines Tages: wo von wann bis wann gearbeitet wurde.
function segmentList(day, siteById) {
  if (!day.segments?.length) return h('p', { class: 'hint' }, 'Noch keine Baustelle gewählt.');
  const rows = day.segments.map((s) => {
    const site = s.site_id != null ? siteById.get(s.site_id) : null;
    const end = s.ended_at ?? Date.now();
    const color = site?.color ?? KIND_COLOR[s.kind] ?? '#B8BCC2';
    return h(
      'tr',
      {},
      h('td', {}, h('span', { class: 'dot', style: `background:${color}` })),
      h('td', {}, h('strong', {}, site?.name ?? KIND_LABEL[s.kind] ?? s.kind), site?.customer_name ? h('span', { class: 'hint' }, ` · ${site.customer_name}`) : null),
      h('td', {}, `${fmtTime(s.started_at)} bis ${s.ended_at ? fmtTime(s.ended_at) : 'läuft noch'}`),
      h('td', {}, fmtDuration(end - s.started_at)),
      h('td', {}, s.source === 'auto' ? 'automatisch' : 'von Hand'),
    );
  });
  return h('table', { style: 'margin:6px 0 10px' }, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Baustelle'), h('th', {}, 'Zeit'), h('th', {}, 'Dauer'), h('th', {}, 'Wie'))), h('tbody', {}, rows));
}

// Fahrt ändern: Streifen wegnehmen, als Materialfahrt einer Baustelle zuordnen (dem Bauherrn berechnen) oder als Privatfahrt markieren.
function tripDialog(day, trip, sites, block) {
  const targets = sites.filter((s) => s.kind !== 'haendler' && !s.system && !s.archived);
  const sel = h(
    'select',
    { id: 'trip-site', style: 'max-width:none' },
    ...targets.map((s) => h('option', { value: s.id, selected: s.id === (trip.target?.id ?? trip.auto?.id) }, s.name)),
  );
  const search = searchSelect(sel, sites);
  const edge = block ? travelEdge(day, block) : null;
  const err = h('p', { class: 'error' });
  const save = async (body) => {
    try {
      if (body.site_id) rememberSite(body.site_id);
      await api(`/days/${day.id}/trip-mark`, { method: 'PUT', body: { started_at: trip.key, ...body } });
      d.close();
      route();
    } catch (ex) {
      err.textContent = ex.message;
    }
  };
  const state = trip.mark
    ? trip.mark.mode === 'private'
      ? 'Von dir als Privatfahrt eingestellt (nicht für den Kunden).'
      : trip.mark.mode === 'normal'
      ? 'Von dir als normale Fahrt eingestellt.'
      : `Von dir als Materialfahrt für ${trip.target?.name ?? '?'} eingestellt.`
    : trip.auto
      ? `Automatisch erkannt: Materialfahrt für ${trip.auto.name} (Start und Ziel waren dieselbe Baustelle).`
      : 'Normale Fahrt.';
  const d = openDialog(
    h('h2', {}, 'Fahrt ändern'),
    h('p', { class: 'hint' }, state),
    h('label', { for: 'trip-site' }, 'Materialfahrt für Baustelle'),
    search.input,
    sel,
    block && !edge ? h('p', { class: 'hint' }, 'Mitten am Tag kann man eine Fahrt nicht löschen. Nicht für den Kunden: „Privatfahrt“.') : null,
    err,
    h(
      'div',
      { class: 'actions', style: 'margin-top:14px;flex-wrap:wrap' },
      h('button', { class: 'primary', disabled: !targets.length, onclick: () => save({ mode: 'material', site_id: Number(sel.value) }) }, 'Als Materialfahrt speichern'),
      h('button', { onclick: () => save({ mode: 'private' }) }, 'Privatfahrt (grau, nicht für den Kunden)'),
      h('button', { onclick: () => save({ mode: 'normal' }) }, 'Normale Fahrt (ohne Streifen)'),
      trip.mark ? h('button', { onclick: () => save({ mode: 'auto' }) }, 'Zurück auf automatisch') : null,
      edge ? h('button', { class: 'danger', onclick: () => cutTravel(day, block, edge, d) }, 'Fahrt löschen') : null,
      h('button', { onclick: () => d.close() }, 'Abbrechen'),
    ),
  );
}

// Zettel vom Mitarbeiter korrigieren (Chef). Gespeichert wird nur der neue Stand, kein Änderungsverlauf.
// Mitarbeiter hat einen Tag später abgegeben, den der Chef schon gemacht hat: beide Fassungen zeigen, Chef wählt.
function pendingBox(sh, siteById, done) {
  const ev = sh.employee_version;
  if (!ev) return null;
  const label = (l) => (l.kind === 'work' ? siteById.get(l.site_id)?.name ?? 'Baustelle' : { travel: 'Fahrt', break: 'Pause', private: 'Privat' }[l.kind]);
  const paid = (x) => Math.max(0, x.end - x.start - x.pause_min * 60000);
  const pick = async (take) => {
    try { await api(`/sheets/${sh.id}/resolve`, { method: 'POST', body: { take } }); done(); } catch (ex) { alert(ex.message); }
  };
  return h('div', { style: 'background:#eee;color:#555;border-radius:8px;padding:10px 12px;margin:10px 0' },
    h('strong', {}, `Der Mitarbeiter hat diesen Tag später abgegeben (${new Date(ev.submitted_at).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })} Uhr)`),
    h('p', { style: 'margin:6px 0' }, `Seine Fassung: ${fmtTime(ev.start)} bis ${fmtTime(ev.end)}, Pause ${ev.pause_min} Min, bezahlt ${fmtDuration(paid(ev))}. Deine Fassung: ${fmtTime(sh.start)} bis ${fmtTime(sh.end)}, Pause ${sh.pause_min} Min, bezahlt ${fmtDuration(paid(sh))}.`),
    h('table', {}, h('tbody', {}, ...ev.lines.map((l) => h('tr', {},
      h('td', {}, `${fmtTime(l.from)} bis ${fmtTime(l.to)}`), h('td', {}, label(l)),
      h('td', {}, l.kind === 'travel' ? (l.vehicle === 'firma' ? 'Firmenauto' : 'Privatauto') : ''),
      h('td', {}, l.kind === 'travel' && l.km != null ? `${String(l.km).replace('.', ',')} km` : ''))))),
    h('div', { class: 'actions' },
      h('button', { class: 'primary', onclick: () => pick('employee') }, 'Seine Fassung übernehmen'),
      h('button', { onclick: () => pick('boss') }, 'Bei meiner bleiben')));
}

function sheetEditDialog(sh, siteById, done) {
  const hm = (ms) => { const x = new Date(ms); return `${pad2(x.getHours())}:${pad2(x.getMinutes())}`; };
  const toMs = (v, fallback) => (/^\d{2}:\d{2}$/.test(v) ? new Date(`${sh.date}T${v}`).getTime() : fallback);
  const err = h('p', { class: 'error' });
  const timeIn = (ms) => h('input', { type: 'time', step: 300, value: hm(ms), style: 'width:auto' });
  const start = timeIn(sh.start);
  const end = timeIn(sh.end);
  const pause = h('input', { type: 'number', min: 0, max: 600, step: 5, value: sh.pause_min, style: 'width:80px' });
  const label = (l) => (l.kind === 'work' ? siteById.get(l.site_id)?.name ?? 'Baustelle' : { travel: 'Fahrt', break: 'Pause', private: 'Privat' }[l.kind]);
  const rows = sh.lines.map((l) => ({
    l,
    from: timeIn(l.from),
    to: timeIn(l.to),
    km: l.kind === 'travel' ? h('input', { type: 'number', min: 0, step: 0.1, value: l.km ?? '', style: 'width:80px' }) : null,
    vehicle: l.kind === 'travel' ? h('select', {}, h('option', { value: 'privat', selected: l.vehicle !== 'firma' }, 'Privatauto'), h('option', { value: 'firma', selected: l.vehicle === 'firma' }, 'Firmenauto')) : null,
  }));
  const dlg = openDialog(
    h('h2', {}, `Zettel vom ${sh.date.split('-').reverse().join('.')} bearbeiten`),
    h('p', { class: 'hint' }, 'Der Mitarbeiter bestätigt am Ende der Woche den Stand, den du schickst.'),
    h('p', {}, 'Beginn ', start, ' Ende ', end, ' Pause (Min) ', pause),
    h('table', {}, h('tbody', {}, ...rows.map((r) => h('tr', {},
      h('td', {}, r.from, ' bis ', r.to), h('td', {}, label(r.l)), h('td', {}, r.vehicle ?? ''), h('td', {}, r.km ? [r.km, ' km'] : ''))))),
    err,
    h('div', { class: 'actions' },
      h('button', { class: 'primary', onclick: async () => {
        try {
          const lines = rows.map((r) => ({
            kind: r.l.kind, site_id: r.l.site_id ?? null, from: toMs(r.from.value, r.l.from), to: toMs(r.to.value, r.l.to),
            km: r.km && r.km.value !== '' ? Number(r.km.value) : r.l.km ?? null, vehicle: r.vehicle ? r.vehicle.value : r.l.vehicle ?? null,
          }));
          await api(`/sheets/${sh.id}`, { method: 'PUT', body: { start: toMs(start.value, sh.start), end: toMs(end.value, sh.end), pause_min: Number(pause.value) || 0, lines } });
          dlg.close();
          done();
        } catch (ex) { err.textContent = ex.message; }
      } }, 'Speichern'),
      h('button', { onclick: () => dlg.close() }, 'Abbrechen')),
  );
}

// Chef legt einen Balken an (Klick auf eine leere Stelle im Wochenbild). Gehört zur Kundenabrechnung, ändert keinen Zettel.
let BALKEN_CLIP = null; // kopierter Balken (zum Einfügen bei einem anderen Mitarbeiter)
function newBlockDialog(user, day, startMin, sites, done, pre) {
  const date = toDateStr(day);
  const err = h('p', { class: 'error' });
  const hhmm = (m) => `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
  const start = h('input', { type: 'time', step: 300, value: hhmm(startMin), style: 'width:auto' });
  const end = h('input', { type: 'time', step: 300, value: hhmm(Math.min(24 * 60 - 5, startMin + 120)), style: 'width:auto' });
  // Art zuerst: Baustelle (die wichtigste), Händler, Lager/Firma, Pause, Privat. Die Liste darunter zeigt nur, was zur Art passt.
  const live = sites.filter((x) => !x.archived && x.active !== false);
  const lists = {
    baustelle: live.filter((x) => !x.system && x.kind !== 'haendler'),
    haendler: live.filter((x) => !x.system && x.kind === 'haendler'),
    ort: live.filter((x) => x.system),
  };
  const kind = h('select', {}, h('option', { value: 'baustelle' }, 'Baustelle'), h('option', { value: 'haendler' }, 'Händler (Baumarkt, Großhandel)'), h('option', { value: 'ort' }, 'Lager / Firma'), h('option', { value: 'break' }, 'Pause'), h('option', { value: 'private' }, 'Privat'));
  const site = h('select', {});
  const search = searchSelect(site, sites);
  const siteLabel = h('span', {}, 'Baustelle ');
  const siteRow = h('div', { style: 'margin:12px 0' }, siteLabel, search.input, site);
  const refill = () => {
    const k = kind.value;
    const list = lists[k] ?? [];
    site.replaceChildren(...list.map((x) => h('option', { value: x.id }, x.name)));
    siteLabel.textContent = k === 'haendler' ? 'Händler ' : k === 'ort' ? 'Ort ' : 'Baustelle ';
    siteRow.style.display = lists[k] ? '' : 'none';
    search.refresh();
  };
  kind.onchange = refill;
  refill();
  if (pre) {
    kind.value = pre.cat;
    refill();
    if (pre.site_id != null) site.value = String(pre.site_id);
    start.value = hhmm(pre.startMin);
    end.value = hhmm(pre.endMin);
  }
  const toMs = (v) => new Date(`${date}T${v}`).getTime();
  // Kein Dienst: nur ein Wort am Tag, ohne Baustelle und ohne Stunden.
  const markDay = async (k) => {
    try {
      await api('/day-marks', { method: 'PUT', body: { user_id: user.id, date, kind: k } });
      dlg.close();
      done();
    } catch (ex) { err.textContent = ex.message; }
  };
  const marks = h('div', { class: 'actions', style: 'margin:0 0 10px;align-items:center' },
    h('span', { class: 'hint' }, 'Kein Dienst:'),
    ...Object.entries(MARK_NAME).map(([k, l]) => h('button', { class: 'small', type: 'button', onclick: () => markDay(k) }, l)),
    h('button', { class: 'small', type: 'button', onclick: () => markDay(null), title: 'Das Wort an diesem Tag wieder wegnehmen' }, 'Entfernen'));
  const dlg = openDialog(
    h('h2', {}, `Balken anlegen · ${user.name} · ${date.split('-').reverse().join('.')}`),
    pre ? null : marks,
    h('p', { class: 'hint' }, pre ? `Kopiert von ${pre.from_name}. Zeit und Baustelle kannst du noch ändern.` : 'Der Balken gehört zur Abrechnung mit dem Kunden. Den Zettel des Mitarbeiters ändert er nicht.'),
    h('p', {}, 'Von ', start, ' bis ', end),
    h('p', {}, 'Art ', kind), siteRow,
    err,
    h('div', { class: 'actions' },
      h('button', { class: 'primary', onclick: async () => {
        try {
          if (!start.value || !end.value) throw new Error('Bitte Von und Bis eintragen');
          if (lists[kind.value] && !site.value) throw new Error('Bitte auswählen, wo der Balken hingehört');
          await api('/segments', { method: 'POST', body: { user_id: user.id, kind: lists[kind.value] ? 'work' : kind.value, site_id: lists[kind.value] ? Number(site.value) : null, started_at: toMs(start.value), ended_at: toMs(end.value) } });
          if (lists[kind.value]) rememberSite(Number(site.value));
          dlg.close();
          done();
        } catch (ex) { err.textContent = ex.message; }
      } }, 'Anlegen'),
      h('button', { onclick: () => dlg.close() }, 'Abbrechen')),
  );
}

// Wenn bei einem Mitarbeiter das Handy ausfiel: die Balken eines Kollegen vom selben Tag übernehmen. Der Mitarbeiter bestätigt später die Woche.
// Es wird nur hinzugefügt, nie gelöscht. Überlappende Balken werden nicht angelegt.
function takeDayDialog(user, users, dates, sites, done) {
  const siteById = new Map(sites.map((x) => [x.id, x]));
  const order = [...users].sort((a, b) => (a.role === 'admin') - (b.role === 'admin') || a.name.localeCompare(b.name));
  if (order.length < 2) { openDialog(h('h2', {}, 'Tag übernehmen'), h('p', {}, 'Es gibt keinen anderen Mitarbeiter.'), h('div', { class: 'actions' }, h('button', { onclick: () => $('dialog').close() }, 'Schließen'))); return; }
  const err = h('p', { class: 'error' });
  const opts = (sel) => order.map((u) => h('option', { value: u.id, selected: u.id === sel }, u.name));
  const first = order.find((u) => u.id !== user.id);
  const from = h('select', {}, opts(first.id));
  const to = h('select', {}, opts(user.id));
  const dayS = h('select', {}, dates.map((d) => h('option', { value: toDateStr(d) }, `${WEEKDAYS[(d.getDay() + 6) % 7]} ${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.`)));
  const swap = h('button', { type: 'button', title: 'Von und Nach tauschen', onclick: () => { const t = from.value; from.value = to.value; to.value = t; load(); } }, '⇄');
  const list = h('div', {});
  const sum = h('p', { style: 'font-weight:600' });
  const okBtn = h('button', { class: 'primary' }, 'Übernehmen');
  let items = [];
  let targetN = 0;
  const nameOf = (id) => order.find((u) => u.id === Number(id))?.name ?? '';
  const getSegs = async (uid) => {
    const [y, m, dd] = dayS.value.split('-').map(Number);
    const f = new Date(y, m - 1, dd).getTime();
    const days = await api(`/days?user_id=${uid}&from=${f}&to=${f + 86400000}`);
    return days.flatMap((d) => (d.segments ?? []).filter((x) => !x.deleted_at && x.ended_at && ['work', 'break', 'private'].includes(x.kind)));
  };
  const refresh = () => {
    const pick = items.filter((i) => i.cb.checked).length;
    okBtn.disabled = !pick || from.value === to.value;
    const dayTxt = dayS.selectedOptions[0].textContent;
    sum.textContent = from.value === to.value ? 'Von und Nach sind gleich. Bitte zwei verschiedene Personen wählen.'
      : !items.length ? `${nameOf(from.value)} hat am ${dayTxt} nichts aufgezeichnet.`
      : `${pick} Balken von ${nameOf(from.value)} werden zu ${nameOf(to.value)} am ${dayTxt} kopiert. ${targetN ? `Bei ${nameOf(to.value)} sind an diesem Tag schon ${targetN} Balken. Die neuen kommen dazu, nichts wird gelöscht.` : `Bei ${nameOf(to.value)} ist der Tag leer.`}`;
  };
  const load = async () => {
    err.textContent = '';
    try {
      const [src, tgt] = await Promise.all([getSegs(from.value), getSegs(to.value)]);
      targetN = tgt.length;
      items = src.map((x) => ({ x, cb: h('input', { type: 'checkbox', checked: true, onchange: refresh }) }));
      list.replaceChildren(items.length
        ? h('table', {}, h('tbody', {}, ...items.map(({ x, cb }) => h('tr', {}, h('td', {}, cb), h('td', {}, `${fmtTime(x.started_at)} bis ${fmtTime(x.ended_at)}`), h('td', {}, x.kind === 'break' ? 'Pause' : x.kind === 'private' ? 'Privat' : siteById.get(x.site_id)?.name ?? 'Baustelle')))))
        : null);
      refresh();
    } catch (ex) { err.textContent = ex.message; }
  };
  from.onchange = load; to.onchange = load; dayS.onchange = load;
  const dlg = openDialog(
    h('h2', {}, 'Tag übernehmen'),
    h('p', { class: 'hint' }, 'Die Balken werden mit denselben Zeiten angelegt. Prüfe danach, ob es wirklich so war. Der Mitarbeiter bestätigt die Woche.'),
    h('p', {}, 'Von ', from, ' ', swap, ' nach ', to, ' am Tag ', dayS), list, sum, err,
    h('div', { class: 'actions' },
      Object.assign(okBtn, { onclick: async () => {
        const pick = items.filter((i) => i.cb.checked).map((i) => i.x);
        if (!confirm(`${pick.length} Balken von ${nameOf(from.value)} zu ${nameOf(to.value)} kopieren?`)) return;
        let made = 0; const failed = [];
        for (const x of pick) {
          try { await api('/segments', { method: 'POST', body: { user_id: Number(to.value), kind: x.kind, site_id: x.kind === 'work' ? x.site_id : null, started_at: x.started_at, ended_at: x.ended_at } }); made++; }
          catch (ex) { failed.push(`${fmtTime(x.started_at)}: ${ex.message}`); }
        }
        if (failed.length) { err.textContent = `${made} angelegt. Nicht möglich: ${failed.join('; ')}`; if (made) done(); return; }
        dlg.close(); done();
      } }),
      h('button', { onclick: () => dlg.close() }, 'Abbrechen')));
  load();
}

// Chef trägt einen Tag nach, den der Mitarbeiter nicht aufgeschrieben hat. Danach kann er den Zettel wie jeden anderen bearbeiten.
function addDayDialog(user, date, sites, done) {
  const err = h('p', { class: 'error' });
  const timeIn = (v) => h('input', { type: 'time', step: 300, value: v, style: 'width:auto' });
  const start = timeIn('07:00');
  const end = timeIn('16:00');
  const pause = h('input', { type: 'number', min: 0, max: 600, step: 5, value: 45, style: 'width:80px' });
  const site = h('select', {}, ...sites.filter((x) => !x.archived).map((x) => h('option', { value: x.id }, x.name)));
  const search = searchSelect(site, sites);
  const toMs = (v) => new Date(`${date}T${v}`).getTime();
  const dlg = openDialog(
    h('h2', {}, `Tag nachtragen · ${user.name} · ${date.split('-').reverse().join('.')}`),
    h('p', { class: 'hint' }, 'Beginn, Ende, Pause und Baustelle. Fahrten und weitere Baustellen ergänzt du danach unter „Zettel bearbeiten“.'),
    h('p', {}, 'Beginn ', start, ' Ende ', end, ' Pause (Min) ', pause),
    h('div', { style: 'margin:12px 0' }, 'Baustelle ', search.input, site),
    err,
    h('div', { class: 'actions' },
      h('button', { class: 'primary', onclick: async () => {
        try {
          if (!site.value) throw new Error('Bitte eine Baustelle wählen');
          if (!start.value || !end.value) throw new Error('Bitte Beginn und Ende eintragen');
          if ((Date.now() - new Date(`${date}T12:00`).getTime()) / 86400000 > 7 && !confirm('Dieser Tag liegt mehr als 7 Tage zurück. Am Bau soll die Arbeitszeit spätestens nach 7 Tagen aufgeschrieben sein. Trotzdem nachtragen?')) return;
          const s0 = toMs(start.value);
          const e0 = toMs(end.value);
          await api('/sheets/add-day', { method: 'POST', body: { user_id: user.id, date, start: s0, end: e0, pause_min: Number(pause.value) || 0, lines: [{ kind: 'work', site_id: Number(site.value), from: s0, to: e0 }] } });
          rememberSite(Number(site.value));
          dlg.close();
          done();
        } catch (ex) { err.textContent = ex.message; }
      } }, 'Nachtragen'),
      h('button', { onclick: () => dlg.close() }, 'Abbrechen')),
  );
}

// --- Foto-Ansicht: großes Bild im Programm, mit Pfeilen links und rechts und Schließen-Knopf -----
// Wichtig: Es öffnet sich KEIN neues Fenster. Das Kreuz schließt nur die Ansicht, nicht das ganze Programm.
const photoUrls = new Map();
async function photoUrl(id) {
  if (photoUrls.has(id)) return photoUrls.get(id);
  const res = await fetch(`/api/photos/${id}/file`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error('Foto nicht ladbar');
  const u = URL.createObjectURL(await res.blob());
  photoUrls.set(id, u);
  return u;
}

// --- Fotos exportieren: Fotos eines Tages (und einer Baustelle) in einen Ordner am PC oder als ZIP -----
// photos: [{ id, taken_at, user_name, site }], date: 'JJJJ-MM-TT'. Nichts wird gelöscht, überschrieben oder verkleinert.
async function fotoExportDialog(photos, date) {
  const siteNames = [...new Set(photos.map((p) => p.site || 'Ohne Baustelle'))];
  const countOf = (name) => photos.filter((p) => (p.site || 'Ohne Baustelle') === name).length;
  const siteSel = h('select', { id: 'fx-site', style: 'max-width:none' },
    ...(siteNames.length > 1 ? [h('option', { value: '' }, `Alle Baustellen (${photos.length} Fotos)`)] : []),
    ...siteNames.map((n) => h('option', { value: n }, `${n} (${countOf(n)} Fotos)`)));
  const folderOut = h('strong', {});
  const status = h('p', { class: 'hint', style: 'min-height:1.4em' });
  const err = h('p', { class: 'error' });
  let folder = canPickFolder() ? await rememberedFolder() : null;
  const showFolder = () => { folderOut.textContent = folder ? folder.name : 'noch keiner gewählt'; };
  showFolder();
  const chosen = () => photos.filter((p) => !siteSel.value || (p.site || 'Ohne Baustelle') === siteSel.value);
  const fetchBytes = async (p) => {
    const res = await fetch(`/api/photos/${p.id}/file`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Foto von ${fmtTime(p.taken_at)} Uhr nicht ladbar`);
    return res.arrayBuffer();
  };
  const busy = (on) => { for (const b of d.querySelectorAll('button')) b.disabled = on; };
  const progress = (done, total) => { status.textContent = `${done} von ${total} Fotos …`; };
  const pick = async () => {
    err.textContent = '';
    try { folder = await pickFolder(); showFolder(); } catch (e) { if (e.name !== 'AbortError') err.textContent = e.message; }
  };
  const doFolder = async () => {
    err.textContent = ''; status.textContent = '';
    try {
      if (!folder) { folder = await pickFolder(); showFolder(); }
      if (!(await ensureWrite(folder))) { err.textContent = 'Ohne Schreibrecht kann ich nichts speichern. Bitte den Ordner neu wählen.'; return; }
      busy(true);
      const r = await writePlan(folder, planExport(chosen()), date, fetchBytes, progress);
      status.textContent = `Fertig: ${r.written} Foto(s) gespeichert${r.skipped ? `, ${r.skipped} lagen schon da` : ''}. Ordner: ${folder.name}\\${r.folders.join(` und ${folder.name}\\`)}`;
    } catch (e) {
      if (e.name !== 'AbortError') err.textContent = `Das hat nicht geklappt: ${e.message}`;
    } finally { busy(false); }
  };
  const doZip = async () => {
    err.textContent = ''; status.textContent = '';
    try {
      busy(true);
      const zip = await buildZip(planExport(chosen()), date, fetchBytes, progress);
      const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
      const a = h('a', { href: url, download: `Spur-Fotos-${date}.zip` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      status.textContent = `Fertig: ZIP-Datei mit ${chosen().length} Foto(s) geladen. Entpacken in den Baustellen-Ordner.`;
    } catch (e) {
      err.textContent = `Das hat nicht geklappt: ${e.message}`;
    } finally { busy(false); }
  };
  const d = openDialog(
    h('div', { class: 'actions', style: 'justify-content:space-between;align-items:center;margin:0' },
      h('h2', { style: 'margin:0' }, `Fotos exportieren · ${date.split('-').reverse().join('.')}`),
      h('button', { class: 'small', 'aria-label': 'Schließen', onclick: () => d.close() }, '✕')),
    h('label', { for: 'fx-site', style: 'margin-top:12px' }, 'Baustelle'), siteSel,
    canPickFolder()
      ? h('div', {},
          h('p', { style: 'margin:12px 0 4px' }, 'Ziel-Ordner: ', folderOut, ' ', h('button', { class: 'small', onclick: pick }, 'Ordner wählen …')),
          h('p', { class: 'hint', style: 'margin:0' }, 'Wähle einmal den Ordner „Laufende Baustellen“ (Google Drive). Darin entsteht je Baustelle: Fotos\\Spur <Datum>. Gibt es den Baustellen-Ordner schon, wird er benutzt.'))
      : h('p', { class: 'hint', style: 'margin-top:12px' }, 'Dieser Browser kann keinen Ordner direkt beschreiben. Nimm Chrome oder Edge, oder lade die ZIP-Datei.'),
    h('p', { class: 'hint' }, 'Die Fotos behalten ihre Größe aus der App. Dazu kommt eine Liste fotos.csv. Es wird nichts gelöscht und nichts überschrieben.'),
    status, err,
    h('div', { class: 'actions', style: 'margin-top:10px;flex-wrap:wrap' },
      canPickFolder() ? h('button', { class: 'primary', onclick: doFolder }, 'In den Ordner speichern') : null,
      h('button', { class: canPickFolder() ? '' : 'primary', onclick: doZip }, 'Als ZIP laden'),
      h('button', { onclick: () => d.close() }, 'Schließen')),
  );
}

// items: [{ id, caption }], start: Nummer des Bildes, das zuerst erscheint
function photoViewer(items, start = 0) {
  let i = Math.min(Math.max(start, 0), items.length - 1);
  const img = h('img', { alt: 'Foto', class: 'viewer-img' });
  const cap = h('div', { class: 'viewer-cap' });
  const msg = h('div', { class: 'viewer-msg' });
  const prev = h('button', { class: 'viewer-nav viewer-prev', type: 'button', 'aria-label': 'Voriges Foto' }, '‹');
  const next = h('button', { class: 'viewer-nav viewer-next', type: 'button', 'aria-label': 'Nächstes Foto' }, '›');
  const close = h('button', { class: 'viewer-close', type: 'button', 'aria-label': 'Schließen' }, '✕');
  const dlg = h('dialog', { class: 'viewer' }, close, prev, next, h('div', { class: 'viewer-stage' }, img, msg), cap);
  const show = async () => {
    const my = i;
    const it = items[i];
    cap.textContent = `${i + 1} von ${items.length}${it.caption ? ' · ' + it.caption : ''}`;
    prev.disabled = i === 0;
    next.disabled = i === items.length - 1;
    prev.style.visibility = next.style.visibility = items.length > 1 ? 'visible' : 'hidden';
    msg.textContent = 'Lädt …';
    img.removeAttribute('src');
    try {
      const u = await photoUrl(it.id);
      if (my !== i) return;
      img.src = u;
      msg.textContent = '';
    } catch (ex) {
      if (my === i) msg.textContent = ex.message;
    }
    // das nächste Bild schon im Hintergrund laden
    if (items[my + 1]) photoUrl(items[my + 1].id).catch(() => {});
  };
  const go = (d) => { const n = i + d; if (n >= 0 && n < items.length) { i = n; show(); } };
  prev.onclick = () => go(-1);
  next.onclick = () => go(1);
  close.onclick = () => dlg.close();
  // Pfeiltasten am ganzen Fenster (nicht nur am Dialog), sonst gehen sie verloren, wenn ein Knopf gesperrt ist
  const onKey = (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
  };
  document.addEventListener('keydown', onKey);
  // Klick auf den dunklen Rand schließt die Ansicht
  dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.classList.contains('viewer-stage')) dlg.close(); });
  // Wischen mit dem Finger (Touch)
  let x0 = null;
  dlg.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  dlg.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    x0 = null;
    if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
  });
  dlg.addEventListener('close', () => { document.removeEventListener('keydown', onKey); dlg.remove(); });
  document.body.append(dlg);
  dlg.showModal();
  show();
}

// PDF und Belege: ebenfalls in einem Fenster im Programm statt in einem neuen Fenster.
function fileViewer(blob, title) {
  const url = URL.createObjectURL(blob);
  const isImg = (blob.type || '').startsWith('image/');
  const close = h('button', { class: 'viewer-close', type: 'button', 'aria-label': 'Schließen' }, '✕');
  const body = isImg
    ? h('div', { class: 'viewer-stage' }, h('img', { alt: title, class: 'viewer-img', src: url }))
    : h('div', { class: 'viewer-stage viewer-pdf' }, h('iframe', { src: url, title, class: 'viewer-frame' }));
  const dlg = h('dialog', { class: 'viewer' }, close, body,
    h('div', { class: 'viewer-cap' }, title, ' · ', h('a', { href: url, target: '_blank', rel: 'noopener', style: 'color:#f5c400' }, 'In neuem Fenster öffnen')));
  close.onclick = () => dlg.close();
  dlg.addEventListener('close', () => { dlg.remove(); URL.revokeObjectURL(url); });
  document.body.append(dlg);
  dlg.showModal();
}

async function openPdf(path, title = 'Wochenzettel') {
  const res = await fetch(`/api${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'PDF nicht ladbar');
  fileViewer(await res.blob(), title);
}

// Große Pfeile links und rechts am Rand (bleiben beim Scrollen stehen): schneller zur vorigen oder nächsten Woche/Tag.
function sideNav(labelPrev, labelNext, onPrev, onNext) {
  return [
    h('button', { class: 'side-nav side-prev', type: 'button', 'aria-label': labelPrev, title: labelPrev, onclick: onPrev }, '‹'),
    h('button', { class: 'side-nav side-next', type: 'button', 'aria-label': labelNext, title: labelNext, onclick: onNext }, '›'),
  ];
}

async function tagesansicht(main, userId, dateStr) {
  const users = await api('/users');
  const customers = (await api('/customers')).filter((c) => !c.archived);
  const user = users.find((u) => u.id === userId);
  if (!user) throw new Error('Mitarbeiter nicht gefunden');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateStr ?? '') ? dateStr : toDateStr(new Date());
  lastDay(date);
  const [yy, mm, dd] = date.split('-').map(Number);
  let weekCust = ''; // Prüfmodus: Kunde merken, damit man in dieselbe Woche zurückkommt
  try { weekCust = sessionStorage.getItem('spur-woche-kunde') || ''; } catch { /* egal */ }
  const from = new Date(yy, mm - 1, dd).getTime();
  const to = new Date(yy, mm - 1, dd + 1).getTime();
  const [days, sites, notes, photos, sheets] = await Promise.all([
    api(`/days?user_id=${userId}&from=${from}&to=${to}`),
    api('/sites?all=1'),
    api(`/notes?from=${date}&to=${date}&user_id=${userId}`).catch(() => []),
    api(`/photos?from=${from}&to=${to}&user_id=${userId}`).catch(() => []),
    api(`/sheets?from=${date}&to=${date}&user_id=${userId}`).catch(() => []),
  ]);
  const siteById = new Map(sites.map((x) => [x.id, x]));
  // Ort eines Fotos: der gespeicherte, sonst der Abschnitt, in dem es aufgenommen wurde.
  const photoSite = (p) => {
    if (p.site_id) return siteById.get(p.site_id)?.name;
    for (const d of days) for (const sg of d.segments ?? []) {
      if (sg.site_id && sg.started_at <= p.taken_at && p.taken_at <= (sg.ended_at ?? Date.now())) return siteById.get(sg.site_id)?.name;
    }
    return null;
  };
  const rateOf = (site) => customers.find((c) => c.id === site?.customer_id)?.hourly_rate ?? null;
  const noteFor = makeNoteFor(notes, days);
  const photosFor = (b) => photos.filter((p) => p.taken_at >= b.start && p.taken_at < b.end);
  const dayTools = makeBlockTools({ user, sites, siteById, rateOf, noteFor, photosFor, inDay: true });
  const pdDay = { d: new Date(yy, mm - 1, dd), key: date };
  const dayBlockDialog = (b, node) => {
    const note = b.site && !b.site.system ? noteFor(date, b.site.id, b.seg?.started_at) ?? null : null;
    dayTools.blockDialog(b, pdDay, note, b.site && !b.site.system ? photosFor(b).length : 0, node);
  };
  const photoCaption = (p) => `${fmtTime(p.taken_at)}${photoSite(p) ? ' · ' + photoSite(p) : ''}`;
  const photoItems = photos.map((q) => ({ id: q.id, caption: photoCaption(q) }));
  const photoView = (p) => {
    const img = h('img', { alt: 'Foto', style: 'width:160px;height:120px;object-fit:cover;border-radius:8px;cursor:pointer;background:#eee' });
    photoUrl(p.id).then((u) => { img.src = u; img.onclick = () => photoViewer(photoItems, photos.indexOf(p)); }).catch(() => {});
    return h('div', { style: 'display:inline-block;margin:0 10px 10px 0;vertical-align:top' }, img,
      h('div', { class: 'hint' }, `${fmtTime(p.taken_at)}${photoSite(p) ? ' · ' + photoSite(p) : ''}`));
  };
  const sheetCard = sheets.length
    ? (() => {
        const sh = sheets[0];
        const paid = Math.max(0, sh.end - sh.start - sh.pause_min * 60000);
        const kmPriv = sh.lines.filter((l) => l.kind === 'travel' && l.vehicle === 'privat').reduce((a, l) => a + (l.km ?? 0), 0);
        const label = (l) => (l.kind === 'work' ? siteById.get(l.site_id)?.name ?? 'Baustelle' : { travel: 'Fahrt', break: 'Pause', private: 'Privat' }[l.kind]);
        return h('div', { class: 'card' },
          h('h2', {}, `Zettel vom Mitarbeiter · ${fmtTime(sh.start)} bis ${fmtTime(sh.end)}`),
          h('p', { class: 'hint' }, toDateStr(new Date(sh.submitted_at)) === sh.date ? `Abgegeben ${fmtTime(sh.submitted_at)} Uhr ` : `Nachgetragen am ${dmyShort(toDateStr(new Date(sh.submitted_at))).slice(0, 6)} um ${fmtTime(sh.submitted_at)} Uhr `, h('button', { onclick: () => sheetEditDialog(sh, siteById, () => route()) }, 'Zettel bearbeiten'), ' ', h('button', { onclick: async () => {
            if (!confirm(`Den Zettel vom ${date.split('-').reverse().join('.')} von ${user.name} löschen?\n\nDie aufgezeichneten Zeiten bleiben. Nur der Zettel wird entfernt.`)) return;
            try { await api(`/sheets/${sh.id}`, { method: 'DELETE' }); route(); } catch (ex) { alert(ex.message); }
          } }, 'Tag löschen'), sh.by_boss ? h('strong', {}, ' · vom Chef nachgetragen') : null),
          pendingBox(sh, siteById, () => route()),
          h('table', {}, h('tbody', {}, ...sh.lines.map((l) => h('tr', {},
            h('td', {}, `${fmtTime(l.from)} bis ${fmtTime(l.to)}`),
            h('td', {}, label(l)),
            h('td', {}, l.kind === 'travel' ? (l.vehicle === 'firma' ? 'Firmenauto' : 'Privatauto') : ''),
            h('td', {}, l.kind === 'travel' && l.km != null ? `${String(l.km).replace('.', ',')} km` : ''))))),
          h('p', {}, h('strong', {}, `Pause ${sh.pause_min} Min · bezahlt ${fmtDuration(paid)} · Privatauto ${kmPriv.toFixed(1).replace('.', ',')} km`)));
      })()
    : null;
  const notesCard = notes.length || photos.length
    ? h('div', { class: 'card' },
        h('h2', {}, 'Notizen und Fotos'),
        ...notes.map((n) => h('div', { style: 'margin:0 0 10px' },
          h('strong', {}, (n.kind === 'material' ? '📦 Material · ' : '') + (n.site_id ? siteById.get(n.site_id)?.name ?? 'Baustelle' : 'Ohne Baustelle')),
          h('div', { style: 'white-space:pre-wrap' }, n.text))),
        photos.length
          ? h('p', { style: 'margin:0 0 10px' }, h('button', { id: 'foto-export', class: 'primary', onclick: () => fotoExportDialog(photos.map((p) => ({ id: p.id, taken_at: p.taken_at, user_name: p.user_name, site: photoSite(p) })), date) }, `📁 Fotos exportieren (${photos.length})`))
          : '',
        photos.length ? h('div', {}, ...photos.map(photoView)) : '')
    : null;

  const go = (offset) => {
    location.hash = `#/mitarbeiter/${userId}/${toDateStr(new Date(yy, mm - 1, dd + offset))}`;
  };
  const picker = h('input', {
    type: 'date',
    value: date,
    'aria-label': 'Datum',
    style: 'width:auto',
    onchange: (e) => e.target.value && (location.hash = `#/mitarbeiter/${userId}/${e.target.value}`),
  });

  const cards = days.length
    ? days.map((d) => {
        const end = d.ended_at ?? Date.now();
        return h(
          'div',
          { class: 'card' },
          h('h2', {}, `${fmtTime(d.started_at)} bis ${d.ended_at ? fmtTime(d.ended_at) : 'läuft noch'} · ${fmtDuration(end - d.started_at)}`),
          d.has_original
            ? h('button', { class: 'linklike', style: 'margin:-6px 0 10px', onclick: async () => {
                if (!confirm('Diesen Tag zurücksetzen auf das Original (Abschnitte und Zettel, wie vor deiner ersten Änderung)?')) return;
                try { await api(`/days/${d.id}/restore-original`, { method: 'POST' }); route(); } catch (err) { alert(err.message); }
              } }, '↩ Original wiederherstellen')
            : null,
          timelineView(d, siteById, (trip, b) => tripDialog(d, trip, sites, b), (seg) => visitDialog(seg), (b, node) => dayBlockDialog(b, node)),
          h('details', { style: 'margin:10px 0' }, h('summary', {}, 'Abschnitte als Liste'), segmentList(d, siteById)),
          // Variante C: Der Weg liegt nur im Testmodus (oder bei alten Tagen) auf dem Server.
          d.points.length
            ? h('details', {}, h('summary', {}, `Gefahrener Weg (Testmodus, ${d.points.length} GPS-Punkte) mit Baustellen, Lager und Firma`), trackSvg(d.points, sites))
            : null,
        );
      })
    : [h('div', { class: 'card placeholder' }, sheets.length
        ? 'An diesem Tag wurde nichts aufgezeichnet. Der Zettel ist trotzdem abgegeben (rechts).'
        : 'Nichts aufgezeichnet und kein Zettel abgegeben. Das kann ein freier Tag, Urlaub, krank oder ein vergessener Tag sein.')];
  // Rechte Spalte: Zettel, Hinweise, Notizen und Fotos. Links bleiben die Balken.
  const right = [];
  if (sheetCard) right.push(sheetCard);
  // Tag aus Clockodo übernommen: hat nie einen Zettel, also keine Warnung „Zettel fehlt“.
  else if (days.length && days.every((d) => String(d.client_id ?? '').startsWith('clk-'))) {
    right.push(h('div', { class: 'card' }, h('p', { class: 'hint ok', style: 'margin:0' }, 'Aus Clockodo übernommen. Für diesen Tag gibt es keinen Zettel.')));
  }
  // Eigener Tag ohne Zettel (die Handy-App sperrt Tage nach 7 Tagen): Zettel aus den aufgezeichneten Zeiten anlegen.
  // Bei Mitarbeitern gibt es das bewusst nicht: ihre Zeiten sind erst sichtbar, wenn sie den Tag selbst abgeben.
  else if (userId === me.id && days.length && days.every((d) => d.ended_at != null)) {
    right.push(h('div', { class: 'card' },
      h('h2', {}, 'Für diesen Tag ist noch kein Zettel abgegeben'),
      h('p', { class: 'hint' }, 'Der Zettel wird aus deinen aufgezeichneten Zeiten angelegt: Lücken zwischen Baustellen sind Fahrten, Zeiten auf 5 Minuten, Pause nach der Firmenregel. Kilometer und Fahrzeug trägst du danach unter „Zettel bearbeiten“ ein.'),
      h('button', {
        class: 'primary',
        onclick: async () => {
          try {
            await api('/sheets/from-day', { method: 'POST', body: { user_id: userId, date } });
            route();
          } catch (e) {
            alert(e.message);
          }
        },
      }, 'Zettel für diesen Tag abgeben')));
  } else if (userId !== me.id) {
    right.push(h('div', { class: 'card' },
      h('h2', {}, days.length ? 'Zettel noch nicht abgegeben' : 'Kein Zettel für diesen Tag'),
      days.length ? h('p', { class: 'hint' }, `${user.name} hat diesen Tag noch nicht abgegeben.`) : null,
      h('p', { class: 'hint' }, 'Hat er den Tag nicht aufgeschrieben, kannst du ihn nachtragen. Er geht mit dem Wochenzettel zur Bestätigung an ihn und ist als „vom Chef nachgetragen“ markiert.'),
      h('button', { class: 'primary', onclick: () => addDayDialog(user, date, sites, () => route()) }, 'Tag nachtragen')));
  } else if (days.length) {
    right.push(h('div', { class: 'card' },
      h('h2', {}, 'Zettel noch nicht abgegeben'),
      h('p', { class: 'hint' }, `${user.name} hat diesen Tag noch nicht abgegeben. Der Zettel (mit Kilometern und Pause) fehlt also noch, bis dahin ist der Tag für Berichte und den Agenten nicht vollständig.`)));
  }
  if (notesCard) right.push(notesCard);

  main.replaceChildren(
    h('p', { class: 'hint' },
      h('a', { href: `#/woche/${userId}/${date}${weekCust ? `/${weekCust}` : ''}`, style: 'font-weight:600;margin-right:16px' }, `← Zurück zur Woche (KW ${isoWeek(new Date(yy, mm - 1, dd))})`),
      h('a', { href: '#/mitarbeiter' }, '← Alle Mitarbeiter')),
    // Feste Leiste: Name und Tageswahl bleiben beim Scrollen oben stehen.
    h('div', { class: 'stickbar' },
      h('div', { class: 'whead', style: 'margin:0 0 10px' }, h('select', { class: 'wuser', 'aria-label': 'Mitarbeiter wechseln', onchange: (e) => (location.hash = `#/mitarbeiter/${e.target.value}/${date}`) },
        ...users.map((u) => h('option', { value: u.id, selected: u.id === user.id }, u.name))),
        h('h1', { class: 'dayname' }, new Date(yy, mm - 1, dd).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))),
      h(
        'div',
        { class: 'actions', style: 'margin:0;align-items:center' },
        h('button', { onclick: () => go(-1) }, '← Vortag'),
        picker,
        h('button', { onclick: () => go(1) }, 'Nächster Tag →'),
        h('button', { onclick: () => (location.hash = `#/mitarbeiter/${userId}/${toDateStr(new Date())}`) }, 'Heute'),
        h('button', { onclick: () => (location.hash = `#/woche/${userId}/${date}${weekCust ? `/${weekCust}` : ''}`) }, '▦ Woche'),
      ),
    ),
    ...sideNav('Vortag', 'Nächster Tag', () => go(-1), () => go(1)),
    h('div', { class: 'daygrid' },
      h('div', { class: 'dayleft' }, ...cards),
      right.length ? h('div', { class: 'dayright' }, ...right) : null),
  );
  main.classList.add('wide');
  const bar = main.querySelector('.stickbar');
  if (bar) main.style.setProperty('--stickh', `${bar.offsetHeight}px`);
}

// --- Wochenansicht pro Mitarbeiter (Vorbild Clockodo) ---------------------------------
let WEEK_PX_PER_MIN = 1.4; // wird je nach Bildschirmhöhe gesetzt (mindestens 1,3, höchstens 1,8 Pixel pro Minute)
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
function mondayOf(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
}
const fmtEuro = (v) => v.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const fmtH = (ms) => { const m = Math.round(ms / 60000); return `${Math.floor(m / 60)}:${pad2(m % 60)} h`; };

// Ein Block zählt als Arbeit beim Kunden (für den Betrag), wenn er auf einer echten Baustelle liegt und nicht Pause/Privat ist.
const billableBlock = (b) => b.type === 'site' && b.site && !b.site.system && b.site.kind !== 'haendler' && b.seg.kind === 'work' && !(b.seg.activity ? (b.seg.billing ?? 'free') !== 'bill' : b.seg.billing === 'free');

// --- Kundenansicht mit Abrechnung -------------------------------------------
const dmyShort = (k) => (k ? k.split('-').reverse().join('.') : '');
const wdOf = (k) => WEEKDAYS[(new Date(`${k}T12:00:00`).getDay() + 6) % 7];

function billingMarkDialog(c, b) {
  const id = c.id;
  const last = b.open_to ?? ymd(new Date());
  const dateIn = h('input', { type: 'date', value: last, min: b.last_upto ? ymd(new Date(new Date(`${b.last_upto}T12:00:00`).getTime() + 86400000)) : undefined });
  const noIn = h('input', { type: 'text', maxlength: 40, placeholder: 'z. B. RE 26.055 (kann leer bleiben)' });
  const err = h('p', { class: 'error' });
  openDialog(
    h('h2', {}, 'Bis hier abgerechnet'),
    h('p', {}, `Alle Arbeitstage bis einschließlich diesem Datum gelten bei ${c.name} als abgerechnet.`),
    h('label', {}, 'Bis einschließlich'), dateIn,
    h('label', {}, 'Rechnungsnummer (freiwillig)'), noIn,
    err,
    h('div', { class: 'actions' },
      h('button', { class: 'small', onclick: () => $('dialog').close() }, 'Abbrechen'),
      h('button', {
        class: 'primary',
        onclick: async () => {
          try {
            await api(`/customers/${id}/billing-marks`, { method: 'POST', body: { upto: dateIn.value, invoice_no: noIn.value } });
            $('dialog').close();
            route();
          } catch (e) {
            err.textContent = e.message;
          }
        },
      }, 'Markieren'),
    ),
  );
}

async function kunde(main, idArg) {
  const id = Number(idArg);
  const [customers, sites, b] = await Promise.all([api('/customers'), api('/sites'), api(`/customers/${id}/billing`)]);
  const c = customers.find((x) => x.id === id);
  if (!c) throw new Error('Kunde nicht gefunden.');
  const mine = sites.filter((s) => s.customer_id === id);
  const addr = [c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || c.address || '';

  const data = h('div', { class: 'card' },
    h('h2', {}, 'Daten'),
    h('p', {}, [c.customer_no ? `Kundennr. ${c.customer_no}` : null, c.kind === 'privat' ? 'Privatperson' : 'Firma', c.hourly_rate == null ? null : `${showNum(c.hourly_rate)} €/h`].filter(Boolean).join(' · ')),
    c.hourly_rate == null ? h('p', { class: 'missing' }, '⚠ Stundensatz fehlt. Bitte unter „Bearbeiten“ eintragen.') : null,
    addr ? h('p', {}, addr) : null,
    c.phone ? h('p', {}, h('a', { href: `tel:${c.phone.replace(/[^0-9+]/g, '')}` }, c.phone)) : null,
    c.email ? h('p', {}, h('a', { href: `mailto:${c.email}` }, c.email)) : null,
    mine.length ? h('p', { class: 'hint' }, `Baustellen: ${mine.map((s) => s.name).join(', ')}`) : null,
    h('button', { class: 'small', onclick: () => customerDialog(c) }, 'Bearbeiten'),
  );

  // Offene Tage, nach Kalenderwoche gruppiert
  const weeks = new Map();
  for (const d of b.open_days) {
    if (!weeks.has(d.week_start)) weeks.set(d.week_start, []);
    weeks.get(d.week_start).push(d);
  }
  const warn = [];
  if (b.unsubmitted.length) warn.push(h('p', { class: 'error' }, `Noch nicht abgegeben (Zettel fehlt): ${b.unsubmitted.map((u) => `${u.name} ${dmyShort(u.date).slice(0, 6)}`).join(', ')}`));
  if (b.changed_after_billing.length) warn.push(h('p', { class: 'error' }, `Nach dem Abrechnen geändert (Rechnung prüfen): ${b.changed_after_billing.map((u) => `${u.name} ${dmyShort(u.date).slice(0, 6)}${u.invoice_no ? ` (${u.invoice_no})` : ''}`).join(', ')}`));

  const weekBlocks = [...weeks.entries()].map(([ws, days]) => {
    const [y, m, d] = ws.split('-').map(Number);
    return h('div', { style: 'margin:10px 0' },
      h('strong', {}, `KW ${isoWeek(new Date(y, m - 1, d))}`),
      h('span', { class: 'hint', style: 'margin-left:8px' }, `ab ${dmyShort(ws)}`),
      ...days.map((day) => h('div', { style: 'margin:2px 0 2px 12px' },
        `${wdOf(day.date)} ${dmyShort(day.date).slice(0, 6)} `,
        ...day.users.flatMap((u) => [h('a', { href: `#/woche/${u.user_id}/${day.date}/${id}` }, `${u.name} ${showNum(u.hours)} h`), u.submitted ? (u.from_clockodo ? h('span', { class: 'hint', title: 'Aus Clockodo übernommen, hat keinen Zettel' }, ' (Clockodo) ') : ' ') : h('span', { class: 'error', title: 'Noch nicht abgegeben' }, ' ⚠ '), ' · ']).slice(0, -1),
      )),
    );
  });

  const markDialog = () => billingMarkDialog(c, b);

  const openReport = () => {
    try { sessionStorage.setItem('spur-bericht-kunde', String(id)); } catch { /* egal */ }
    location.hash = '#/berichte';
  };

  const history = b.marks.map((m, i) => h('div', { style: 'margin:3px 0' },
    `bis ${dmyShort(m.upto)}${m.invoice_no ? ` · ${m.invoice_no}` : ''} `,
    h('span', { class: 'hint' }, `(markiert am ${fmtDateTime(m.created_at)})`),
    i === 0 ? h('button', {
      class: 'small',
      style: 'margin-left:8px',
      onclick: async () => {
        if (!confirm('Die neueste Markierung zurücknehmen?')) return;
        await api(`/customers/${id}/billing-marks/${m.id}`, { method: 'DELETE' });
        route();
      },
    }, 'Rückgängig') : null,
  ));

  const bill = h('div', { class: 'card' },
    h('h2', {}, 'Abrechnung'),
    h('p', {}, b.last_upto ? `Abgerechnet bis ${dmyShort(b.last_upto)}${b.last_invoice_no ? ` (${b.last_invoice_no})` : ''}.` : 'Noch nichts als abgerechnet markiert.'),
    ...warn,
    b.open_days.length
      ? h('p', {}, h('strong', {}, `Offen: ${b.open_days.length} ${b.open_days.length === 1 ? 'Arbeitstag' : 'Arbeitstage'}`), ` (${dmyShort(b.open_from)} bis ${dmyShort(b.open_to)})`)
      : h('p', { class: 'hint' }, 'Nichts offen.'),
    ...weekBlocks,
    h('div', { class: 'actions', style: 'margin-top:12px' },
      b.open_days.length ? h('button', { class: 'primary', onclick: () => (location.hash = `#/woche/${b.open_days[0].users[0].user_id}/${b.open_days[0].date}/${id}`) }, 'Prüfen (Wochenansicht)') : null,
      h('button', { class: 'small', onclick: openReport }, 'Bericht „Noch nicht abgerechnet“'),
      h('button', { class: 'small', onclick: () => shareDialog(id).catch((e) => alert(e.message)) }, '📷 Fotos für den Bauherrn'),
      h('button', { class: 'small', type: 'button', onclick: () => sitePageDialog(id).catch((e) => alert(e.message)) }, '🔗 Baustellen-Seite'),
      h('button', { class: b.open_days.length ? 'small' : 'primary', onclick: markDialog }, 'Bis hier abgerechnet …'),
    ),
    history.length ? h('h2', { style: 'margin-top:18px' }, 'Bisher markiert') : null,
    ...history,
    h('p', { class: 'hint' }, 'Der Bericht markiert nichts. Nur „Bis hier abgerechnet“ zählt.'),
  );

  main.replaceChildren(
    h('p', { class: 'sub' }, h('a', { href: '#/kunden' }, '← Alle Kunden')),
    h('h1', {}, c.name),
    data,
    bill,
  );
}

async function woche(main, userArg, dateStr, custArg) {
  const users = (await api('/users')).filter((u) => u.active);
  if (!users.length) throw new Error('Noch keine Mitarbeiter.');
  const last = Number(storage('get', 'spur-last-user'));
  const userId = Number(userArg) || (users.find((u) => u.id === last) ?? users.find((u) => u.role !== 'admin') ?? users[0]).id;
  const user = users.find((u) => u.id === userId) ?? users[0];
  storage('set', 'spur-last-user', String(user.id));
  const asDate = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s ?? '') ? new Date(...s.split('-').map((n, i) => (i === 1 ? Number(n) - 1 : Number(n)))) : null);
  const seen = asDate(lastDay());
  const base = asDate(dateStr) ?? seen ?? new Date();
  const mon = mondayOf(base);
  // Gleiche Woche: den zuletzt angesehenen Tag behalten, sonst gilt der Tag aus der neuen Woche.
  if (!seen || toDateStr(mondayOf(seen)) !== toDateStr(mon)) lastDay(toDateStr(base));
  const dates = [...Array(7)].map((_, i) => new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i));
  const from = dates[0].getTime();
  const to = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 7).getTime();
  const [days, sites, customers, notes, photos, sheets] = await Promise.all([
    api(`/days?user_id=${user.id}&from=${from}&to=${to}`),
    api('/sites?all=1'),
    api('/customers').catch(() => []),
    api(`/notes?from=${toDateStr(dates[0])}&to=${toDateStr(dates[6])}&user_id=${user.id}`).catch(() => []),
    api(`/photos?from=${from}&to=${to}&user_id=${user.id}`).catch(() => []),
    api(`/sheets?from=${toDateStr(dates[0])}&to=${toDateStr(dates[6])}&user_id=${user.id}`).catch(() => []),
  ]);
  const dayMarks = new Map((await api(`/day-marks?user_id=${user.id}&from=${toDateStr(dates[0])}&to=${toDateStr(dates[6])}`).catch(() => [])).map((m) => [m.date, m.kind]));
  const frames = new Map(); // Tag -> { fs, fe, save } für den Heimfahrt-Vorschlag
  const weekSheet = (await api(`/week-sheets?from=${toDateStr(dates[0])}&to=${toDateStr(dates[0])}&user_id=${user.id}`).catch(() => []))[0] ?? null;
  const siteById = new Map(sites.map((x) => [x.id, x]));
  const rateOf = (site) => customers.find((c) => c.id === site?.customer_id)?.hourly_rate ?? null;
  const cid = Number(custArg) || null; // Prüfmodus: Woche für diesen Kunden durchgehen
  const go = (d, uid = user.id) => (location.hash = `#/woche/${uid}/${toDateStr(d)}${cid ? `/${cid}` : ''}`);
  const billing = cid ? await api(`/customers/${cid}/billing`).catch(() => null) : null;
  const pcust = billing ? customers.find((c) => c.id === cid) : null;

  // Blöcke pro Tag
  const perDay = dates.map((d) => {
    const key = toDateStr(d);
    const list = days.filter((x) => toDateStr(new Date(x.started_at)) === key);
    const blocks = list.flatMap((x) => buildBlocks(x, siteById).map((b) => ({ ...b, day: x })));
    const work = list.reduce((a, x) => a + ((x.ended_at ?? Date.now()) - x.started_at), 0)
      - blocks.filter((b) => b.type === 'site' && (b.seg.kind === 'break' || b.seg.kind === 'private')).reduce((a, b) => a + (b.end - b.start), 0)
      - blocks.filter((b) => b.isPrivate || b.gap).reduce((a, b) => a + (b.end - b.start), 0); // „nicht erfasst“ zählt nicht
    const money = blocks.filter(billableBlock).reduce((a, b) => a + ((b.end - b.start) / 3600000) * (rateOf(b.site) ?? 0), 0);
    const submitted = sheets.some((sh) => sh.date === key);
    const fromClockodo = !submitted && list.length > 0 && list.every((x) => String(x.client_id ?? '').startsWith('clk-')); // aus Clockodo: hat nie einen Zettel
    return { d, key, list, blocks, work: Math.max(0, work), money, submitted, fromClockodo,
      start: list.length ? Math.min(...list.map((x) => x.started_at)) : null,
      end: list.length ? Math.max(...list.map((x) => x.ended_at ?? Date.now())) : null };
  });

  // Sichtbarer Zeitbereich: mindestens 7 bis 17 Uhr, sonst so weit wie gearbeitet wurde.
  const hourOf = (ms) => { const x = new Date(ms); return x.getHours() + x.getMinutes() / 60; };
  let h0 = 7, h1 = 17;
  for (const pd of perDay) for (const b of pd.blocks) { h0 = Math.min(h0, Math.floor(hourOf(b.start))); h1 = Math.max(h1, Math.ceil(hourOf(b.end))); }
  // Die Ansicht füllt den ganzen Bildschirm: Breite über CSS, Höhe über die Pixel pro Minute.
  main.classList.add('wide');
  WEEK_PX_PER_MIN = Math.min(1.8, Math.max(1.3, (window.innerHeight - 230) / ((h1 - h0) * 60)));
  const colH = (h1 - h0) * 60 * WEEK_PX_PER_MIN;
  const yOf = (ms, d) => ((ms - new Date(d.getFullYear(), d.getMonth(), d.getDate(), h0).getTime()) / 60000) * WEEK_PX_PER_MIN;

  const noteFor = makeNoteFor(notes, days);
  // Jedes Foto gehört zu genau einem Block: zu dem, in dessen Zeit es aufgenommen wurde,
  // sonst zum ersten Block seiner Baustelle an diesem Tag.
  const photoHome = new Map();
  for (const p of photos) {
    const pd = perDay.find((x) => x.key === toDateStr(new Date(p.taken_at)));
    if (!pd) continue;
    const real = pd.blocks.filter((b) => b.type === 'site' && b.site && !b.site.system);
    const home = real.find((b) => p.taken_at >= b.start && p.taken_at <= b.end && (!p.site_id || p.site_id === b.site.id))
      ?? real.find((b) => p.site_id && b.site.id === p.site_id)
      ?? real.find((b) => p.taken_at >= b.start && p.taken_at <= b.end);
    if (home) photoHome.set(p.id, home);
  }
  const photosFor = (b) => photos.filter((p) => photoHome.get(p.id) === b);

  const blockEl = (b, pd) => {
    const top = Math.max(0, Math.round(yOf(b.start, pd.d)));
    const height = Math.max(18, Math.round(((b.end - b.start) / 60000) * WEEK_PX_PER_MIN) - 2);
    const dur = fmtH(b.end - b.start);
    let bg, fg = '#1B1C1E', title, sub = '';
    if (b.gap) {
      title = 'nicht erfasst';
      bg = 'repeating-linear-gradient(135deg,#E4E6E9 0 8px,#F2F3F4 8px 16px)';
      fg = '#5A5F66';
    } else if (b.type === 'travel') {
      title = b.isPrivate ? 'Privatfahrt' : b.label;
      sub = b.stripeNote ?? '';
      bg = b.isPrivate ? '#B8BCC2' : b.stripeTarget ? `repeating-linear-gradient(135deg,#F5C400 0 10px,${b.stripeTarget.color} 10px 20px)` : '#F5C400';
    } else if (b.seg.kind === 'break') { title = 'Pause'; bg = '#D5D8DC'; }
    else if (b.seg.kind === 'private' || b.isPrivate) { title = 'Privat'; bg = '#B8BCC2'; }
    else {
      const color = b.site?.color ?? '#B8BCC2';
      bg = color; fg = isLight(color) ? '#1B1C1E' : '#FFFFFF';
      title = b.site?.name ?? 'Ohne Baustelle';
      sub = b.site?.kind === 'haendler' ? 'Händler' : b.site?.customer_name ?? '';
      if (b.seg.activity) sub = `${ACTIVITY_NAME[b.seg.activity]}${sub ? ' · ' + sub : ''}`;
    }
    // Jeder Balken zeigt seinen eigenen Text
    const note = b.type === 'site' && b.site && !b.site.system ? noteFor(pd.key, b.site.id, b.seg?.started_at) ?? null : null;
    const nPhotos = b.type === 'site' && b.site && !b.site.system ? photosFor(b).length : 0;
    const el = h('div', { class: `wblock${height < 56 ? ' wshort' : ''}`, tabindex: 0, role: 'button', style: `top:${top}px;height:${height}px;background:${bg};color:${fg}` },
      h('strong', {}, title),
      sub ? h('div', { class: 'wsub' }, sub) : null,
      note ? h('div', { class: 'wnote' }, note.text) : null,
      h('div', { class: 'wfoot' }, h('span', {}, nPhotos ? `📷 ${nPhotos}` : ''), h('span', {}, dur)),
    );
    if (pcust && !(b.type === 'site' && b.site?.customer_id === cid)) el.style.opacity = '0.3';
    el.onclick = () => blockDialog(b, pd, note, nPhotos, el);
    el.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); blockDialog(b, pd, note, nPhotos, el); } };
    return el;
  };

  const { blockName, hm, atTime, blockDialog } = makeBlockTools({ user, sites, siteById, rateOf, noteFor, photosFor });

  // Kopf: Mitarbeiter wechseln, Heute, Datum, Pfeile, Monat und KW
  const userSel = h('select', { class: 'wuser', 'aria-label': 'Mitarbeiter wechseln', onchange: (e) => go(mon, Number(e.target.value)) },
    ...users.map((u) => h('option', { value: u.id, selected: u.id === user.id }, u.name)));
  const dateIn = h('input', { type: 'date', value: toDateStr(base), 'aria-label': 'Tag wählen', style: 'width:auto', onchange: (e) => e.target.value && go(new Date(e.target.value + 'T12:00')) });
  const monthName = dates[3].toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
  const totalWork = perDay.reduce((a, p) => a + p.work, 0);
  const totalMoney = perDay.reduce((a, p) => a + p.money, 0);
  const today = toDateStr(new Date());

  const hoursCol = h('div', { class: 'whours', style: `height:${colH}px` }, ...[...Array(h1 - h0 + 1)].map((_, i) => h('span', { style: `top:${i * 60 * WEEK_PX_PER_MIN}px` }, `${pad2(h0 + i)}:00`)));
  const cols = perDay.map((pd, i) => {
    const col = h('div', { class: 'wcol', style: `height:${colH}px` }, ...[...Array(h1 - h0)].map((_, k) => h('div', { class: 'wline', style: `top:${(k + 1) * 60 * WEEK_PX_PER_MIN}px` })));
    for (const b of pd.blocks) col.append(blockEl(b, pd));
    // Schwarzer Rahmen = bezahlte Zeit dieses Tages (Zettel). Ohne Zettel: gestrichelte Vorschau nach den Regeln. Oben und unten ziehbar (5 Minuten), solange die Woche nicht bestätigt ist.
    {
      const sh = sheets.find((x) => x.date === pd.key);
      const real = pd.blocks.filter((b) => b.type === 'site' && (b.seg.kind === 'work' || b.seg.kind === 'break') && !b.isPrivate);
      let fs = null, fe = null;
      if (sh) { fs = sh.start; fe = sh.end; }
      else if (real.length) {
        const first = Math.min(...real.map((b) => b.start));
        const seven = new Date(pd.d.getFullYear(), pd.d.getMonth(), pd.d.getDate(), 7).getTime();
        const r5 = (ms) => Math.floor((ms + 150000) / 300000) * 300000;
        fs = first <= seven + 30 * 60000 ? seven : r5(first);
        fe = Math.max(fs, r5(Math.max(...real.map((b) => b.end))));
      }
      if (fs != null) {
        const locked = weekSheet?.status === 'confirmed' && user.role !== 'admin';
        const top = Math.max(0, yOf(fs, pd.d));
        const bottom = Math.min(colH, yOf(fe, pd.d));
        const frame = h('div', { class: `wframe${sh ? '' : ' prev'}`, style: `top:${top}px;height:${Math.max(4, bottom - top)}px`, title: sh ? 'Bezahlte Zeit laut Zettel. Oben oder unten ziehen zum Ändern.' : 'Vorschau: so würde der Zettel. „Wochenzettel erstellen“ macht ihn.' },
          h('span', { class: 'wframe-t' }, `${fmtTime(fs)}`), h('span', { class: 'wframe-b' }, `${fmtTime(fe)}`));
        if (!locked) {
          // Haltepunkte ("Magnet"): Grenzen der Balken dieses Tages. Wer nah daran loslässt, landet genau dort.
          const snapPts = [...new Set(pd.blocks.flatMap((x) => [x.start, x.end]).map((ms) => Math.round(ms / 300000) * 300000))];
          snapPts.push(new Date(pd.d.getFullYear(), pd.d.getMonth(), pd.d.getDate(), 7).getTime()); // 7 Uhr rastet immer ein
          const SNAP_PX = 4; // klein, damit jeder 5-Minuten-Schritt erreichbar bleibt (auch 15:00 neben einem Balken bis 14:55)
          const createDay = async (start, end) => {
            await api('/sheets/from-bars', { method: 'POST', body: { user_id: user.id, week_start: toDateStr(dates[0]), date: pd.key, start, end } });
          };
          // Fenster zum Eintippen: Klick auf den Rahmenrand, die Uhrzeit oder den Griff. Enter speichert.
          const saveFrame = async (start, end) => {
            if (sh) await api(`/sheets/${sh.id}`, { method: 'PUT', body: { start, end, pause_min: sh.pause_min, lines: sh.lines } });
            else await createDay(start, end);
          };
          frames.set(pd.key, { fs, fe, save: saveFrame });
          const timeDialog = (focus) => {
            const startIn = h('input', { type: 'time', step: 300, value: fmtTime(fs), style: 'width:auto' });
            const endIn = h('input', { type: 'time', step: 300, value: fmtTime(fe), style: 'width:auto' });
            const err = h('p', { class: 'error' });
            const toMs = (v) => new Date(`${pd.key}T${v}`).getTime();
            const dlg = openDialog(
              h('h2', {}, `Bezahlte Zeit · ${user.name} · ${pd.key.split('-').reverse().join('.')}`),
              h('form', { novalidate: true, onsubmit: async (e) => {
                e.preventDefault();
                try {
                  if (!startIn.value || !endIn.value) throw new Error('Bitte Beginn und Ende eintragen');
                  const s = toMs(startIn.value), en = toMs(endIn.value);
                  if (en <= s) throw new Error('Das Ende muss nach dem Beginn liegen');
                  await saveFrame(s, en);
                  dlg.close();
                  route();
                } catch (ex) { err.textContent = ex.message; }
              } },
              h('p', {}, 'Beginn ', startIn, ' Ende ', endIn),
              h('p', { class: 'hint' }, 'Enter = speichern, Esc = abbrechen'),
              err,
              h('div', { class: 'actions' },
                h('button', { class: 'primary', type: 'submit' }, 'Speichern'),
                h('button', { type: 'button', onclick: () => dlg.close() }, 'Abbrechen'))),
            );
            (focus === 'top' ? startIn : endIn).focus();
          };
          const clickOpens = (el, edge) => el.addEventListener('click', (e) => { e.stopPropagation(); timeDialog(edge); });
          clickOpens(frame.querySelector('.wframe-t'), 'top');
          clickOpens(frame.querySelector('.wframe-b'), 'bottom');
          for (const side of ['left', 'right']) {
            const strip = h('div', { class: `wframe-side ${side}`, title: 'Klicken: Zeit eintippen' });
            clickOpens(strip, 'bottom');
            frame.append(strip);
          }
          for (const edge of ['top', 'bottom']) {
            const hd = h('div', { class: `wframe-h ${edge}`, title: edge === 'top' ? 'Beginn: ziehen oder anklicken' : 'Ende: ziehen oder anklicken' }, h('span', { class: 'wframe-grip' }, '≡'));
            hd.addEventListener('click', (e) => e.stopPropagation());
            hd.addEventListener('mousedown', (e) => {
              e.preventDefault(); e.stopPropagation();
              const base = new Date(pd.d.getFullYear(), pd.d.getMonth(), pd.d.getDate(), h0).getTime();
              const colTop = col.getBoundingClientRect().top;
              let curS = fs, curE = fe;
              const downY = e.clientY;
              const grab = downY - colTop - yOf(edge === 'top' ? fs : fe, pd.d); // Griff nicht an die Maus springen lassen
              let dragged = false;
              const move = (ev) => {
                if (!dragged && Math.abs(ev.clientY - downY) < 4) return; // Wackeln beim Klicken ist kein Ziehen
                dragged = true;
                const py = ev.clientY - colTop - grab;
                let ms = base + Math.round((py / WEEK_PX_PER_MIN) / 5) * 5 * 60000;
                let best = null;
                for (const pt of snapPts) { const d = Math.abs(yOf(pt, pd.d) - py); if (d <= SNAP_PX && (best == null || d < best.d)) best = { d, pt }; }
                if (best) ms = best.pt;
                if (edge === 'top') { ms = Math.min(ms, curE - 300000); curS = ms; } else { ms = Math.max(ms, curS + 300000); curE = ms; }
                const t = yOf(curS, pd.d), bt = yOf(curE, pd.d);
                frame.style.top = `${t}px`; frame.style.height = `${Math.max(4, bt - t)}px`;
                frame.querySelector(edge === 'top' ? '.wframe-t' : '.wframe-b').textContent = fmtTime(ms);
                frame.classList.toggle('snapped', !!best);
              };
              const up = async () => {
                document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
                frame.classList.remove('snapped'); // sonst bleibt der Rahmen gelb, wenn sich nichts geändert hat
                if (!dragged) { timeDialog(edge); return; }
                if (curS === fs && curE === fe) return;
                try {
                  await saveFrame(curS, curE);
                } catch (ex) { alert(ex.message); }
                route();
              };
              document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
            });
            frame.append(hd);
          }
          if (!sh) {
            frame.append(h('button', { class: 'wframe-make', title: 'Aus diesem Rahmen den Zettel für diesen Tag anlegen', onclick: async (e) => {
              e.stopPropagation();
              try { await createDay(fs, fe); } catch (ex) { alert(ex.message); }
              route();
            } }, 'Zettel anlegen'));
          }
        }
        col.append(frame);
      }
    }
    // Maus über eine leere Stelle: grauer Streifen "+ Zeiteintrag", Klick legt einen Balken an (wie bei Clockodo).
    const hint = h('div', { class: 'wnew', style: 'display:none' }, h('span', {}, '+ Zeiteintrag'), h('span', { class: 'wnew-t' }));
    col.append(hint);
    const snapMin = (e) => {
      const r = col.getBoundingClientRect();
      const min = Math.max(0, Math.min((h1 - h0) * 60 - 5, Math.round(((e.clientY - r.top) / WEEK_PX_PER_MIN) / 5) * 5));
      return min;
    };
    col.addEventListener('mousemove', (e) => {
      if (e.target.closest('.wblock') || e.target.closest('.wframe-h')) { hint.style.display = 'none'; return; }
      const min = snapMin(e);
      hint.style.display = 'flex';
      hint.style.top = `${min * WEEK_PX_PER_MIN}px`;
      hint.querySelector('.wnew-t').textContent = `Start ${pad2(h0 + Math.floor(min / 60))}:${pad2(min % 60)}`;
    });
    col.addEventListener('mouseleave', () => { hint.style.display = 'none'; });
    col.addEventListener('click', (e) => {
      if (e.target.closest('.wblock')) return;
      const min = snapMin(e);
      const clip = BALKEN_CLIP && BALKEN_CLIP.user_id !== user.id ? BALKEN_CLIP : null;
      let pre;
      if (clip) {
        const mins = (ms) => { const x = new Date(ms); return x.getHours() * 60 + x.getMinutes(); };
        const dur = Math.round((clip.end - clip.start) / 60000);
        const same = clip.date === pd.key;
        const st = same ? mins(clip.start) : h0 * 60 + min;
        pre = { cat: clip.cat, site_id: clip.site_id, startMin: st, endMin: Math.min(24 * 60 - 5, same ? mins(clip.end) : st + dur), from_name: clip.from_name };
      }
      newBlockDialog(user, pd.d, h0 * 60 + min, sites, () => route(), pre);
    });
    const loose = notes.filter((n) => n.date === pd.key && n.site_id == null && n.kind !== 'material');
    return { pd, i, col, loose };
  });

  function prüfLeiste() {
    const weeks = [...new Map(billing.open_days.map((d) => [d.week_start, d])).values()];
    const here = toDateStr(mon);
    const chips = weeks.map((d) => {
      const [y, m, dd] = d.week_start.split('-').map(Number);
      const who = d.users.find((u) => u.user_id === user.id) ?? d.users[0];
      return h('a', { href: `#/woche/${who.user_id}/${d.week_start}/${cid}`, style: `margin-right:10px;${d.week_start === here ? 'font-weight:700' : ''}` }, `KW ${isoWeek(new Date(y, m - 1, dd))}`);
    });
    return h('div', { class: 'card', style: 'padding:10px 16px;margin-bottom:12px' },
      h('strong', {}, `Prüfen: ${pcust.name}`),
      h('span', { class: 'hint', style: 'margin-left:10px' }, billing.last_upto ? `abgerechnet bis ${dmyShort(billing.last_upto)}` : 'noch nichts abgerechnet'),
      h('div', { style: 'margin-top:6px' }, weeks.length ? ['Offene Wochen: ', ...chips] : 'Nichts offen.'),
      h('div', { class: 'actions', style: 'margin-top:8px' },
        h('button', { class: 'small', onclick: () => (location.hash = `#/kunde/${cid}`) }, '← Zur Kundenseite'),
        billing.open_days.length ? h('button', { class: 'primary', onclick: () => billingMarkDialog(pcust, billing) }, 'Alles abgerechnet …') : null,
      ),
    );
  }

  const gridCols = `76px ${perDay.map(() => 'minmax(120px,1fr)').join(' ')}`;
  main.replaceChildren(
    h('div', { class: 'stickbar' }, h('div', { class: 'whead', style: 'margin:0' },
      userSel,
      h('div', { class: 'actions', style: 'margin:0' },
        h('button', { onclick: () => go(new Date()) }, 'Heute'), dateIn,
        h('button', { 'aria-label': 'Woche zurück', onclick: () => go(new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() - 7)) }, '‹'),
        h('button', { 'aria-label': 'Woche vor', onclick: () => go(new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 7)) }, '›')),
      h('h1', { style: 'margin:0' }, monthName, h('span', { class: 'wkw' }, ` / KW ${isoWeek(dates[3])}`)),
    )),
    ...(pcust ? [prüfLeiste()] : []),
    ...sideNav('Woche zurück', 'Woche vor', () => go(new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() - 7)), () => go(new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 7))),
    h('div', { class: 'card wcard' },
      // Die Zeile mit den Wochentagen bleibt unter der festen Leiste stehen.
      h('div', { class: 'wgrid whdr', style: `grid-template-columns:${gridCols}` },
        h('div', { class: 'wsum' }, h('div', { class: 'hint' }, 'Woche'), h('strong', {}, fmtH(totalWork)), totalMoney ? h('div', {}, fmtEuro(totalMoney)) : null),
        ...cols.map(({ pd, i }) => h('div', { class: `wday${pd.key === today ? ' today' : ''}`, onclick: () => { try { sessionStorage.setItem('spur-woche-kunde', cid ? String(cid) : ''); } catch { /* egal */ } location.hash = `#/mitarbeiter/${user.id}/${pd.key}`; }, title: 'Tagesansicht öffnen' },
          h('strong', {}, `${pad2(pd.d.getDate())} ${WEEKDAYS[i]}`),
          dayMarks.has(pd.key) ? h('div', { class: `daymark ${dayMarks.get(pd.key)}` }, MARK_NAME[dayMarks.get(pd.key)]) : null,
          pd.list.length && !pd.submitted && !pd.fromClockodo ? h('div', { class: 'hint', style: 'margin:0', title: 'Der Zettel dieses Tages ist noch nicht abgegeben' }, '● nicht abgegeben') : null,
          pcust && pd.blocks.some((b) => b.type === 'site' && b.site?.customer_id === cid)
            ? h('div', { class: 'hint', style: 'margin:0' }, billing.last_upto && pd.key <= billing.last_upto ? '✓ abgerechnet' : '● offen') : null)),
      ),
      h('div', { class: 'wgrid', style: `grid-template-columns:${gridCols}` },
        hoursCol,
        ...cols.map(({ col }) => col),
        h('div', {}),
        ...cols.map(({ pd, loose }) => h('div', { class: 'wfootday', 'data-date': pd.key },
          pd.list.length ? [
            h('strong', {}, fmtH(pd.work)),
            h('div', {}, `${fmtTime(pd.start)} – ${fmtTime(pd.end)}`),
            pd.money ? h('div', {}, fmtEuro(pd.money)) : null,
            h('div', { class: pd.submitted || pd.fromClockodo ? 'hint ok' : 'hint warn' }, pd.submitted ? 'abgegeben ✓' : pd.fromClockodo ? 'aus Clockodo' : 'noch nicht abgegeben'),
          ] : h('span', { class: 'hint' }, '–'),
          ...loose.map((n) => h('div', { class: 'wnote loose' }, n.text)),
        )),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', {}, 'Wochenzettel'),
      (() => {
        const st = weekSheet?.status;
        const msg = !weekSheet ? 'Noch nicht an den Mitarbeiter geschickt.'
          : st === 'confirmed' ? `Bestätigt von ${user.name} am ${new Date(weekSheet.confirmed_at).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })} Uhr. Gesperrt.`
          : st === 'rejected' ? `${user.name} sagt: „${weekSheet.reject_note}“ Bitte prüfen, korrigieren und neu schicken.`
          : `Geschickt am ${new Date(weekSheet.sent_at).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })} Uhr. Wartet auf die Bestätigung.`;
        return h('p', { class: st === 'confirmed' ? 'hint ok' : st === 'rejected' ? 'hint warn' : 'hint' }, msg);
      })(),
      h('div', { class: 'actions' },
        weekSheet?.status === 'confirmed' ? null : h('button', { class: 'primary', onclick: async (e) => {
          const wanted = weekSheet ? 'Die Woche wird mit dem aktuellen Stand neu geschickt.' : `Die Woche geht jetzt an ${user.name}. Alle Tageszettel dieser Woche werden mitgeschickt.`;
          if (!confirm(`${wanted}\n\nPrüfe vorher bitte, ob alle Tage stimmen.`)) return;
          try { await api('/week-sheets', { method: 'POST', body: { user_id: user.id, week_start: toDateStr(dates[0]) } }); route(); }
          catch (ex) { alert(ex.message); }
        } }, weekSheet ? 'Neu an den Mitarbeiter schicken' : 'Woche an den Mitarbeiter schicken'),
        weekSheet?.status === 'confirmed' ? h('button', { onclick: async () => {
          if (!confirm(`Die Woche von ${user.name} ist bestätigt und gesperrt.\n\nWillst du sie wieder öffnen? Dann kannst du ändern und die Woche danach neu zur Bestätigung schicken.`)) return;
          try { await api(`/week-sheets/${weekSheet.id}/reopen`, { method: 'POST', body: {} }); route(); } catch (ex) { alert(ex.message); }
        } }, 'Woche wieder öffnen') : h('button', { onclick: () => takeDayDialog(user, users, dates, sites, () => route()) }, 'Tag vom Kollegen übernehmen'),
        weekSheet ? h('button', { onclick: () => openPdf(`/week-sheets/${weekSheet.id}/pdf`).catch((ex) => alert(ex.message)) }, 'PDF ansehen') : null),
    ),
    h('p', { class: 'hint' }, 'Klick auf einen Block: Zeit, Betrag, Notiz und Fotos, dazu Bearbeiten, Teilen und Löschen. Klick auf den Tag oben: Tagesansicht.'),
  );
  if (BALKEN_CLIP) {
    main.prepend(h('div', { class: 'card', style: 'padding:10px 16px;margin-bottom:12px;border-left:6px solid #F5C400' },
      h('strong', {}, `Kopiert: ${BALKEN_CLIP.label} · ${fmtTime(BALKEN_CLIP.start)}–${fmtTime(BALKEN_CLIP.end)} (${BALKEN_CLIP.from_name})`),
      h('span', { class: 'hint', style: 'margin-left:10px' }, BALKEN_CLIP.user_id === user.id ? 'Wechsle zu einem anderen Mitarbeiter und klicke auf eine freie Stelle.' : `Klicke auf eine freie Stelle bei ${user.name}, um den Balken einzufügen.`),
      h('button', { class: 'small', style: 'margin-left:10px', onclick: () => { BALKEN_CLIP = null; route(); } }, 'Verwerfen')));
  }
  for (const pd of perDay) {
    const frame = frames.get(pd.key);
    const foot = main.querySelector(`.wfootday[data-date="${pd.key}"]`);
    if (frame && foot) homewayHint(user, pd, frame, foot);
  }
  // Höhe der festen Leiste merken, damit die Wochentage direkt darunter stehen bleiben.
  const bar = main.querySelector('.stickbar');
  if (bar) main.style.setProperty('--stickh', `${bar.offsetHeight}px`);
}

// --- Einstellungen ---------------------------------------------------------
async function einstellungen(main) {
  const s = await api('/settings');
  const field = (label, id, value, extra = {}) =>
    h('div', {}, h('label', { for: id }, label), h('input', { id, value, inputmode: 'decimal', ...extra }));

  const ruleRows = h('div', { id: 'rules' });
  const addRule = (hours = '', min = '') => {
    const row = h(
      'div',
      { class: 'row', style: 'align-items:end;margin-bottom:6px' },
      h('div', {}, h('label', {}, 'Ab Stunden Arbeitszeit'), h('input', { class: 'r-h', value: showNum(hours), inputmode: 'decimal' })),
      h('div', {}, h('label', {}, 'Pause in Minuten'), h('input', { class: 'r-m', value: showNum(min), inputmode: 'decimal' })),
      h('div', { style: 'flex:0 0 auto' }, h('button', { type: 'button', class: 'small', onclick: () => row.remove() }, 'Entfernen')),
    );
    ruleRows.append(row);
  };
  s.break_rules.forEach(([hrs, m]) => addRule(hrs, m));

  const status = h('p', { class: 'hint', role: 'status' });
  const f = {
    name: h('input', { id: 'c-name', value: s.company.name }),
    address: h('input', { id: 'c-addr', value: s.company.address }),
    email: h('input', { id: 'c-mail', type: 'email', value: s.company.email ?? '' }),
  };

  const findFirma = h(
    'button',
    {
      type: 'button',
      class: 'small',
      onclick: async () => {
        status.className = 'hint';
        status.textContent = 'Sucht …';
        try {
          const hits = await api(`/geocode?q=${encodeURIComponent(f.address.value)}`);
          if (!hits.length) throw new Error('Zu dieser Adresse wurde nichts gefunden. Trage die Koordinaten von Hand ein.');
          $('firma-lat').value = showNum(Number(hits[0].lat.toFixed(6)));
          $('firma-lng').value = showNum(Number(hits[0].lng.toFixed(6)));
          status.className = 'hint ok';
          status.textContent = `Gefunden: ${hits[0].label}. Bitte prüfen und unten speichern.`;
        } catch (ex) {
          status.className = 'error';
          status.textContent = ex.message;
        }
      },
    },
    'Position aus der Firmenadresse suchen',
  );

  const sayStatus = (msg, kind) => {
    status.className = kind === 'error' ? 'error' : kind === 'ok' ? 'hint ok' : 'hint';
    status.textContent = msg;
  };
  const placeCard = (title, key, hint, extra = null) => {
    const latF = field('Breite (lat)', `${key}-lat`, showNum(s[key].lat));
    const lngF = field('Länge (lng)', `${key}-lng`, showNum(s[key].lng));
    const posBox = positionBox(latF.querySelector('input'), lngF.querySelector('input'), sayStatus);
    return h(
      'div',
      { class: 'card' },
      h('h2', {}, title),
      posBox,
      h('div', { class: 'row' }, latF, lngF, field('Radius in Metern', `${key}-r`, showNum(s[key].radius_m))),
      h('p', { class: 'hint' }, hint),
      extra,
    );
  };

  const form = h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        status.className = 'hint';
        status.textContent = 'Speichert …';
        const read = (id) => num($(id).value);
        const place = (key) => ({ lat: read(`${key}-lat`), lng: read(`${key}-lng`), radius_m: read(`${key}-r`) });
        for (const [key, label] of [['firma', 'Firma'], ['lager', 'Lager']]) {
          const pl = place(key);
          if (Number.isNaN(pl.lat) || Number.isNaN(pl.lng) || Number.isNaN(pl.radius_m)) {
            status.className = 'error';
            status.textContent = `${label}: Breite, Länge und Radius müssen Zahlen sein, zum Beispiel 47,96138.`;
            return;
          }
          if ((pl.lat === null) !== (pl.lng === null)) {
            status.className = 'error';
            status.textContent = `${label}: Breite und Länge nur zusammen eintragen oder beide leer lassen. ${pl.lat === null ? 'Die Breite fehlt.' : 'Die Länge fehlt.'}`;
            return;
          }
        }
        const rules = [...ruleRows.children].map((row) => [num(row.querySelector('.r-h').value), num(row.querySelector('.r-m').value)]);
        const hours = Number($('pts-h').value);
        const routeDays = Number($('route-d').value);
        const body = {
          phone_points_hours: hours,
          server_route_days: routeDays,
          company: { name: f.name.value, address: f.address.value, email: f.email.value },
          firma: place('firma'),
          lager: place('lager'),
          site_radius_m: read('site-r'),
          unknown_place_minutes: read('unknown'),
          km_rate_customer: read('km-c'),
          km_rate_employee: read('km-e'),
          break_rules: rules,
        };
        try {
          await api('/settings', { method: 'PUT', body });
          status.className = 'hint ok';
          status.textContent = 'Gespeichert.';
        } catch (ex) {
          status.className = 'error';
          status.textContent = ex.message;
        }
      },
    },
    h('div', { class: 'card' }, h('h2', {}, 'Firma'), h('label', { for: 'c-name' }, 'Name'), f.name, h('label', { for: 'c-addr' }, 'Adresse'), f.address, h('label', { for: 'c-mail' }, 'E-Mail (steht oben rechts im Kundenbericht)'), f.email),
    placeCard('Firma (Keltenstraße 31) – Standort', 'firma', 'Hier gilt als Start der Anfahrt zu den Kunden. Die App erkennt die Firma als festen Ort, wenn die Position eingetragen ist.', findFirma),
    placeCard('Lager Pöcking – Standort', 'lager', 'Link aus Google Maps oder Koordinaten („47.96138, 11.30548“) oben ins Feld Position einfügen.'),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, 'Baustellen und Fahrten'),
      h('div', { class: 'row' }, field('Radius einer Baustelle (m)', 'site-r', showNum(s.site_radius_m)), field('Nachfragen nach (Minuten) an unbekanntem Ort', 'unknown', showNum(s.unknown_place_minutes))),
      h('div', { class: 'row' }, field('Kilometersatz Kunde (€ pro km)', 'km-c', showNum(s.km_rate_customer)), field('Kilometergeld Mitarbeiter (€ pro km)', 'km-e', showNum(s.km_rate_employee))),
    ),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, 'Automatische Pause (Wochennachweis und Lohnbericht)'),
      ruleRows,
      h('button', { type: 'button', class: 'small', onclick: () => addRule() }, 'Zeile hinzufügen'),
      h('p', { class: 'hint' }, 'Es gilt die längere Pause aus eingetragener Pause und dieser Staffel. Im Kundenbericht gibt es keinen Pausenabzug.'),
    ),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, 'Datenschutz: GPS-Punkte'),
      h('p', { class: 'hint' }, 'Die Handys schicken nur fertige Abschnitte (Ort, Art, Beginn, Ende). Die rohen GPS-Punkte bleiben auf dem Handy und werden dort nach Tagesende gelöscht. Die Kilometer bleiben erhalten.'),
      h('div', { class: 'row' },
        h('div', {}, h('label', { for: 'pts-h' }, 'Löschen auf dem Handy nach (Stunden)'), h('select', { id: 'pts-h' }, ...[24, 48, 72].map((v) => h('option', { value: v, selected: Number(s.phone_points_hours) === v }, `${v} Stunden`)))),
        h('div', {}, h('label', { for: 'route-d' }, 'Weg auf dem Server (Variante B)'), h('select', { id: 'route-d' }, h('option', { value: 0, selected: !(s.server_route_days > 0) }, 'aus (empfohlen)'), ...[7, 10, 14].map((v) => h('option', { value: v, selected: Number(s.server_route_days) === v }, `${v} Tage behalten`)))),
      ),
      h('label', { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: !!me?.gps_test,
          onchange: async (e) => {
            try {
              me = await api(`/users/${me.id}`, { method: 'PATCH', body: { gps_test: e.target.checked } });
            } catch (err) {
              e.target.checked = !e.target.checked;
              alert(err.message);
            }
          },
        }),
        ' Testmodus mit Karte: Mein eigenes Handy schickt den Weg an den Server (nur für den Chef).',
      ),
    ),
    h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Speichern')),
    status,
  );

  const backupMsg = h('span', { class: 'hint' });
  const backupCard = h('div', { class: 'card' },
    h('h2', {}, 'Sicherung'),
    h('p', { class: 'hint' }, 'Lädt eine Kopie der ganzen Datenbank auf diesen PC (Zeiten, Zettel, Baustellen, alte GPS-Punkte). Fotos sind nicht dabei. Bewahre die Datei sicher auf, sie enthält Daten der Mitarbeiter.'),
    h('div', { class: 'actions' }, h('button', { onclick: async () => {
      backupMsg.textContent = 'Wird erstellt …';
      try {
        const res = await fetch('/api/backup', { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) throw new Error('Sicherung fehlgeschlagen');
        const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'spur-sicherung.sqlite';
        const a = h('a', { href: URL.createObjectURL(await res.blob()), download: name });
        document.body.append(a);
        a.click();
        a.remove();
        backupMsg.textContent = `Gespeichert: ${name}`;
      } catch (ex) { backupMsg.textContent = ex.message; }
    } }, 'Datenbank sichern'), backupMsg));
  // Zugang für Agenten (Claude Code in der Werkstatt): nur lesen, eigener Schlüssel, jederzeit sperrbar.
  const agentList = h('div', {});
  const fmtAgentDate = (ms) => (ms ? new Date(ms).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie');
  const loadAgentKeys = async () => {
    try {
      const keys = await api('/agent-keys');
      agentList.replaceChildren(
        keys.length === 0
          ? h('p', { class: 'hint' }, 'Noch kein Schlüssel.')
          : h('table', { style: 'margin:6px 0 10px' },
              h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Erstellt'), h('th', {}, 'Zuletzt benutzt'), h('th', {}, 'Status'), h('th', {}, ''))),
              h('tbody', {}, ...keys.map((k) => h('tr', {},
                h('td', {}, k.label, k.can_mark ? ' (darf Entwurf melden)' : '', k.can_briefkasten ? ' (Briefkasten)' : ''),
                h('td', {}, fmtAgentDate(k.created_at)),
                h('td', {}, fmtAgentDate(k.last_used_at)),
                h('td', {}, k.revoked_at ? `gesperrt am ${fmtAgentDate(k.revoked_at)}` : 'aktiv'),
                h('td', {}, k.revoked_at ? null : h('button', { class: 'small', onclick: async () => {
                  if (!confirm(`Schlüssel „${k.label}“ sperren? Danach hat der Agent keinen Zugriff mehr.`)) return;
                  try { await api(`/agent-keys/${k.id}`, { method: 'DELETE' }); loadAgentKeys(); } catch (ex) { alert(ex.message); }
                } }, 'Sperren')),
              ))),
            ),
      );
    } catch (ex) { agentList.replaceChildren(h('p', { class: 'error' }, ex.message)); }
  };
  const agentCard = h('div', { class: 'card' },
    h('h2', {}, 'Zugang für Agenten (nur lesen)'),
    h('p', { class: 'hint' }, 'Ein Schlüssel für Claude Code in deiner Werkstatt. Der Agent sieht die abgegebenen Zettel, Kunden, Baustellen und Mitarbeiter-Namen. Er kann nichts ändern und sieht keine GPS-Punkte. Der Schlüssel wird nur einmal angezeigt. Trage ihn selbst am PC als Umgebungsvariable SPUR_KEY ein und schicke ihn niemandem im Chat.'),
    agentList,
    h('div', { class: 'actions' }, h('button', { onclick: async () => {
      const label = prompt('Name für den Schlüssel (zum Beispiel Werkstatt):', 'Werkstatt');
      if (!label) return;
      // Nur wenn der Agent „Entwurf angelegt“ melden soll. Mehr kann auch dieser Schlüssel nicht schreiben.
      const canMark = confirm('Soll dieser Schlüssel zusätzlich „Entwurf angelegt“ melden dürfen?\n\nOK = ja (damit der Agent keinen Zettel doppelt abrechnet).\nAbbrechen = nein, nur lesen.');
      // Nur wenn der Schlüssel Aufträge von Lotse abholen und Ergebnisse zurücklegen soll (Briefkasten).
      const canBrief = confirm('Soll dieser Schlüssel den Briefkasten benutzen dürfen?\n\nOK = ja (Aufträge von Lotse abholen, Ergebnisse zurücklegen).\nAbbrechen = nein.');
      try {
        const made = await api('/agent-keys', { method: 'POST', body: { label, can_mark: canMark, can_briefkasten: canBrief } });
        const d = openDialog(
          h('h2', {}, 'Dein Schlüssel'),
          h('p', { class: 'hint' }, 'Kopiere ihn jetzt. Danach ist er nicht mehr zu sehen. Am PC: Systemsteuerung, Umgebungsvariablen, neue Benutzervariable SPUR_KEY.'),
          h('input', { readonly: true, value: made.key, style: 'width:100%;font-family:monospace', onfocus: (e) => e.target.select() }),
          h('div', { class: 'actions', style: 'margin-top:14px' },
            h('button', { class: 'primary', onclick: async (e) => { try { await navigator.clipboard.writeText(made.key); e.target.textContent = 'Kopiert'; } catch { e.target.textContent = 'Bitte von Hand kopieren'; } } }, 'Kopieren'),
            h('button', { onclick: () => { d.close(); loadAgentKeys(); } }, 'Fertig')),
        );
        loadAgentKeys();
      } catch (ex) { alert(ex.message); }
    } }, 'Neuen Schlüssel erzeugen')),
  );
  loadAgentKeys();
  const mapsStatus = h('p', { class: 'hint' }, 'Lade …');
  const mapsInput = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Google-Schlüssel hier einfügen', style: 'width:100%;font-family:monospace' });
  const mapsResult = h('p', { class: 'hint' }, '');
  const loadMaps = async () => {
    try { const r = await api('/maps/key'); mapsStatus.textContent = r.set ? `Schlüssel ist eingetragen (endet auf ${r.hint}).` : 'Noch kein Schlüssel eingetragen.'; }
    catch (ex) { mapsStatus.textContent = ex.message; }
  };
  const mapsCard = h('div', { class: 'card' },
    h('h2', {}, 'Google-Karten (Entfernungen)'),
    h('p', { class: 'hint' }, 'Für die Kilometer auf dem Kilometerzettel. Der Schlüssel bleibt auf dem Server. Er geht nie an Handys oder Browser. Füge ihn nur hier ein, nie im Chat.'),
    mapsStatus, mapsInput,
    h('div', { class: 'actions', style: 'margin-top:10px' },
      h('button', { class: 'primary', onclick: async () => {
        try { await api('/maps/key', { method: 'PUT', body: { key: mapsInput.value } }); mapsInput.value = ''; mapsResult.textContent = 'Gespeichert. Jetzt auf „Testen“ drücken.'; loadMaps(); }
        catch (ex) { mapsResult.textContent = ex.message; }
      } }, 'Speichern'),
      h('button', { onclick: async () => {
        mapsResult.textContent = 'Teste …';
        try { const r = await api('/maps/test', { method: 'POST', body: {} }); mapsResult.textContent = `Funktioniert: Firma bis Lager sind ${String(r.km).replace('.', ',')} km, etwa ${r.minutes} Minuten.`; }
        catch (ex) { mapsResult.textContent = ex.message; }
      } }, 'Testen'),
      h('button', { onclick: async () => {
        if (!confirm('Google-Schlüssel entfernen?')) return;
        try { await api('/maps/key', { method: 'DELETE' }); mapsResult.textContent = 'Entfernt.'; loadMaps(); } catch (ex) { mapsResult.textContent = ex.message; }
      } }, 'Entfernen')),
    mapsResult,
  );
  loadMaps();
  // Lotse: Wladis Sprach-Zentrale am Handy. Anthropic-Schlüssel und Lotse-Schlüssel bleiben auf dem Server bzw. werden nur einmal gezeigt.
  const lotseStatus = h('p', { class: 'hint' }, 'Lade …');
  const lotseInput = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Anthropic-Schlüssel hier einfügen (sk-ant-…)', style: 'width:100%;font-family:monospace' });
  const lotseMsg = h('p', { class: 'hint' }, '');
  const lotseKeys = h('div', {});
  const driveStatus = h('p', { class: 'hint' }, 'Lade …');
  const driveInput = h('textarea', { rows: 4, autocomplete: 'off', spellcheck: false, placeholder: 'Schlüsseldatei von Google (JSON) hier einfügen. Sie beginnt mit { und enthält "type": "service_account".', style: 'width:100%;font-family:monospace' });
  const loadDrive = async () => {
    try { const r = await api('/lotse/drive-key'); driveStatus.textContent = r.set ? `Drive-Schlüssel ist eingetragen (Dienstkonto ${r.email}).` : 'Noch kein Drive-Schlüssel eingetragen. Ohne ihn kann Lotse nicht im Drive lesen.'; }
    catch (ex) { driveStatus.textContent = ex.message; }
  };
  const lotseZentrale = h('textarea', { rows: 10, style: 'width:100%', placeholder: 'Wer ist Wladi, was macht die Firma, welche Regeln gelten, welche Baustellen laufen …' });
  const loadLotse = async () => {
    try { const r = await api('/lotse/anthropic-key'); lotseStatus.textContent = r.set ? `Anthropic-Schlüssel ist eingetragen (endet auf ${r.hint}).` : 'Noch kein Anthropic-Schlüssel eingetragen. Ohne ihn kann Lotse nicht antworten.'; }
    catch (ex) { lotseStatus.textContent = ex.message; }
    try {
      const keys = await api('/lotse/keys');
      lotseKeys.replaceChildren(keys.length === 0 ? h('p', { class: 'hint' }, 'Noch kein Schlüssel für die Handy-App.') : h('table', { style: 'margin:6px 0 10px' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Erstellt'), h('th', {}, 'Zuletzt benutzt'), h('th', {}, 'Status'), h('th', {}, ''))),
        h('tbody', {}, ...keys.map((k) => h('tr', {},
          h('td', {}, k.label), h('td', {}, fmtAgentDate(k.created_at)), h('td', {}, fmtAgentDate(k.last_used_at)),
          h('td', {}, k.revoked_at ? `gesperrt am ${fmtAgentDate(k.revoked_at)}` : 'aktiv'),
          h('td', {}, k.revoked_at ? null : h('button', { class: 'small', onclick: async () => {
            if (!confirm(`Schlüssel „${k.label}“ sperren? Danach kann die Lotse-App nichts mehr abfragen.`)) return;
            try { await api(`/lotse/keys/${k.id}`, { method: 'DELETE' }); loadLotse(); } catch (ex) { alert(ex.message); }
          } }, 'Sperren')))))));
    } catch (ex) { lotseKeys.replaceChildren(h('p', { class: 'error' }, ex.message)); }
    try { lotseZentrale.value = (await api('/lotse/zentrale')).text; } catch { /* egal */ }
  };
  const lotseCard = h('div', { class: 'card' },
    h('h2', {}, 'Lotse (Sprach-Zentrale am Handy)'),
    h('p', { class: 'hint' }, 'Lotse ist deine private Handy-App. Er spricht mit Claude und kann Spur lesen. Er sendet und ändert nichts selbst. Der Anthropic-Schlüssel (von console.anthropic.com) bleibt auf dem Server. Füge ihn nur hier ein, nie im Chat.'),
    lotseStatus, lotseInput,
    h('div', { class: 'actions', style: 'margin:10px 0 18px' },
      h('button', { class: 'primary', onclick: async () => {
        try { await api('/lotse/anthropic-key', { method: 'PUT', body: { key: lotseInput.value } }); lotseInput.value = ''; lotseMsg.textContent = 'Gespeichert.'; loadLotse(); }
        catch (ex) { lotseMsg.textContent = ex.message; }
      } }, 'Anthropic-Schlüssel speichern'),
      h('button', { onclick: async () => {
        if (!confirm('Anthropic-Schlüssel vom Server entfernen? Lotse kann dann nicht mehr antworten.')) return;
        try { await api('/lotse/anthropic-key', { method: 'DELETE' }); lotseMsg.textContent = 'Entfernt.'; loadLotse(); } catch (ex) { lotseMsg.textContent = ex.message; }
      } }, 'Entfernen')),
    h('h3', {}, 'Schlüssel für die Lotse-App'),
    h('p', { class: 'hint' }, 'Der Schlüssel wird nur einmal angezeigt. Tippe ihn in der Lotse-App unter Einstellungen ein oder füge ihn dort ein.'),
    lotseKeys,
    h('div', { class: 'actions' }, h('button', { onclick: async () => {
      const label = prompt('Name für den Schlüssel (zum Beispiel Wladis Handy):', 'Wladis Handy');
      if (!label) return;
      try {
        const made = await api('/lotse/keys', { method: 'POST', body: { label } });
        const d = openDialog(
          h('h2', {}, 'Dein Lotse-Schlüssel'),
          h('p', { class: 'hint' }, 'Kopiere ihn jetzt. Danach ist er nicht mehr zu sehen. Füge ihn in der Lotse-App ein.'),
          h('input', { readonly: true, value: made.key, style: 'width:100%;font-family:monospace', onfocus: (e) => e.target.select() }),
          h('div', { class: 'actions', style: 'margin-top:14px' },
            h('button', { class: 'primary', onclick: async (e) => { try { await navigator.clipboard.writeText(made.key); e.target.textContent = 'Kopiert'; } catch { e.target.textContent = 'Bitte von Hand kopieren'; } } }, 'Kopieren'),
            h('button', { onclick: () => { d.close(); loadLotse(); } }, 'Fertig')),
        );
        loadLotse();
      } catch (ex) { alert(ex.message); }
    } }, 'Neuen Schlüssel erzeugen')),
    h('h3', { style: 'margin-top:22px' }, 'Google Drive für Lotse (nur lesen)'),
    h('p', { class: 'hint' }, 'Lotse liest damit in den Drive-Ordnern, die du mit dem Dienstkonto „lotse-drive“ geteilt hast (nur Betrachter). Er kann dort nichts ändern. Füge die Schlüsseldatei nur hier ein, nie im Chat. Sie wird nach dem Speichern nicht mehr angezeigt.'),
    driveStatus, driveInput,
    h('div', { class: 'actions', style: 'margin:10px 0 18px' },
      h('button', { class: 'primary', onclick: async () => {
        try { await api('/lotse/drive-key', { method: 'PUT', body: { key: driveInput.value } }); driveInput.value = ''; lotseMsg.textContent = 'Drive-Schlüssel gespeichert. Jetzt auf „Verbindung prüfen“ drücken.'; loadDrive(); }
        catch (ex) { lotseMsg.textContent = ex.message; }
      } }, 'Drive-Schlüssel speichern'),
      h('button', { onclick: async () => {
        lotseMsg.textContent = 'Prüfe …';
        try { const r = await api('/lotse/drive-test', { method: 'POST', body: {} }); lotseMsg.textContent = r.message; }
        catch (ex) { lotseMsg.textContent = ex.message; }
      } }, 'Verbindung prüfen'),
      h('button', { onclick: async () => {
        if (!confirm('Drive-Schlüssel vom Server entfernen? Lotse kann dann nicht mehr im Drive lesen.')) return;
        try { await api('/lotse/drive-key', { method: 'DELETE' }); lotseMsg.textContent = 'Entfernt.'; loadDrive(); } catch (ex) { lotseMsg.textContent = ex.message; }
      } }, 'Entfernen')),
    h('h3', { style: 'margin-top:22px' }, 'Lotse-Zentrale (Wissen für Lotse)'),
    h('p', { class: 'hint' }, 'Alles, was Lotse immer wissen soll: wer du bist, was die Firma macht, Regeln, laufende Baustellen. Jeder neue Lotse liest das zuerst. Keine Passwörter oder Schlüssel hier hinein.'),
    lotseZentrale,
    h('div', { class: 'actions', style: 'margin-top:10px' }, h('button', { class: 'primary', onclick: async () => {
      try { const r = await api('/lotse/zentrale', { method: 'PUT', body: { text: lotseZentrale.value } }); lotseMsg.textContent = `Zentrale gespeichert (${r.length} Zeichen).`; }
      catch (ex) { lotseMsg.textContent = ex.message; }
    } }, 'Zentrale speichern')),
    lotseMsg,
  );
  loadLotse();
  loadDrive();
  main.replaceChildren(h('h1', {}, 'Einstellungen'), h('p', { class: 'sub' }, 'Firma, Standorte, Pausenregel und Sätze.'), form, backupCard, mapsCard, lotseCard, agentCard, clockodoCard());
  watchPair($('firma-lat'), $('firma-lng'), sayStatus);
  watchPair($('lager-lat'), $('lager-lng'), sayStatus);
}

// --- Aus Clockodo übernehmen: CSV- oder Excel-Export wird zu Balken (Abschnitte) mit Notizen ---
function clockodoCard() {
  const status = h('p', { class: 'hint', role: 'status' });
  const preview = h('div', {});
  const fileIn = h('input', { type: 'file', id: 'clk-datei', accept: '.csv,.xlsx,text/csv', style: 'max-width:none' });
  const toB64 = (buf) => { let bin = ''; const bytes = new Uint8Array(buf); for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
  const read = async (file) => {
    preview.replaceChildren();
    status.className = 'hint';
    status.textContent = 'Liest die Datei …';
    try {
      const r = await api('/import/clockodo/preview', { method: 'POST', body: { name: file.name, data: toB64(await file.arrayBuffer()) } });
      status.textContent = '';
      showPreview(r);
    } catch (ex) {
      status.className = 'error';
      status.textContent = ex.message;
    }
  };
  fileIn.addEventListener('change', () => fileIn.files[0] && read(fileIn.files[0]));
  const showPreview = (r) => {
    const winsBox = h('input', { type: 'checkbox', id: 'clk-gilt' });
    const userSel = (name) => h('select', { 'data-name': name, style: 'width:auto' }, h('option', { value: '' }, '– wählen –'), ...r.users.map((u) => h('option', { value: u.id, selected: u.id === r.names[name] }, u.name)));
    const siteSel = (cust) => h('select', { 'data-cust': cust, style: 'width:auto' }, h('option', { value: '' }, '– Baustelle wählen –'), ...r.sites.map((x) => h('option', { value: x.id, selected: x.id === r.customers[cust] }, `${x.name}${x.customer_name ? ' · ' + x.customer_name : ''}`)));
    const nameSels = Object.keys(r.names).map(userSel);
    const custSels = Object.keys(r.customers).map(siteSel);
    const hours = r.entries.reduce((a, e) => { const [h1, m1] = e.start.split(':').map(Number); const [h2, m2] = e.end.split(':').map(Number); return a + (h2 * 60 + m2 - h1 * 60 - m1); }, 0) / 60;
    const fmtD = (d) => d.split('-').reverse().join('.');
    preview.replaceChildren(
      h('p', {}, `${r.entries.length} Einträge, zusammen ${showNum(Math.round(hours * 100) / 100)} h.`),
      h('h3', { style: 'margin:10px 0 4px;font-size:1rem' }, 'Mitarbeiter (Clockodo → Spur)'),
      ...Object.keys(r.names).map((n, i) => h('div', { class: 'actions', style: 'margin:4px 0;align-items:center' }, h('span', { style: 'min-width:200px' }, n), nameSels[i])),
      h('h3', { style: 'margin:10px 0 4px;font-size:1rem' }, 'Kunde (Clockodo) → Baustelle (Spur)'),
      ...Object.keys(r.customers).map((c, i) => h('div', { class: 'actions', style: 'margin:4px 0;align-items:center' }, h('span', { style: 'min-width:200px' }, c || '(ohne Kunde)'), custSels[i])),
      h('details', { style: 'margin:10px 0' }, h('summary', {}, 'Alle Einträge ansehen'),
        h('table', {}, h('thead', {}, h('tr', {}, ...['Datum', 'Start', 'Ende', 'Mitarbeiter', 'Kunde', 'Beschreibung'].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...r.entries.map((e) => h('tr', {}, h('td', {}, fmtD(e.date)), h('td', {}, e.start), h('td', {}, e.end), h('td', {}, e.employee), h('td', {}, e.customer), h('td', { style: 'white-space:pre-line;font-size:0.85rem' }, e.text)))))),
      h('p', { class: 'hint' }, 'Die Zuordnung wird gemerkt. Dieselbe Datei zweimal übernehmen legt nichts doppelt an. Einträge, die sich mit einer Spur-Aufzeichnung überschneiden, werden ausgelassen.'),
      h('label', { class: 'check' }, winsBox, 'Clockodo gilt: nichts auslassen. Beim Kunden aus der Datei zählen dann nur die Clockodo-Zeiten, eigene Spur-Balken dort werden ausgeblendet. Andere Kunden bleiben.'),
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'button', onclick: async (ev) => {
        const names = Object.fromEntries(nameSels.map((x) => [x.dataset.name, x.value ? Number(x.value) : null]));
        const customers = Object.fromEntries(custSels.map((x) => [x.dataset.cust, x.value ? Number(x.value) : null]));
        ev.target.disabled = true;
        try {
          const res = await api('/import/clockodo/apply', { method: 'POST', body: { entries: r.entries, names, customers, override: winsBox.checked } });
          status.className = 'hint ok';
          status.textContent = `Übernommen: ${res.made} Einträge.${res.skipped.length ? ` Ausgelassen: ${res.skipped.length}.` : ''} Sie stehen jetzt in der Wochenansicht.${res.cut ? ` ${res.cut} eigene Spur-Balken ausgeblendet oder gekürzt.` : ''}`;
          preview.replaceChildren(
            ...(res.skipped.length ? [h('p', { class: 'warn' }, 'Ausgelassen:'), h('ul', {}, ...res.skipped.map((x) => h('li', {}, `${fmtD(x.date)} ${x.start}–${x.end} ${x.employee}: ${x.why}`)))] : []),
            ...(res.clipped?.length ? [h('p', { class: 'warn' }, 'Gekürzt, weil du in der Zeit bei einem anderen Kunden warst:'), h('ul', {}, ...res.clipped.map((x) => h('li', {}, `${fmtD(x.date)} ${x.start}–${x.end} ${x.employee}: ${x.minutes} Minuten bei ${x.site}`)))] : []),
          );
          fileIn.value = '';
          showLast();
        } catch (ex) {
          ev.target.disabled = false;
          status.className = 'error';
          status.textContent = ex.message;
        }
      } }, 'Übernehmen')),
    );
  };
  const lastBox = h('div', {});
  const showLast = async () => {
    const last = (await api('/import/clockodo/last').catch(() => null))?.last;
    lastBox.replaceChildren(...(last ? [h('p', { style: 'margin:12px 0 4px' }, `Letzte Übernahme: ${fmtDateTime(last.created_at)}, ${last.count} Einträge. `,
      h('button', { class: 'small danger', type: 'button', id: 'clk-undo', onclick: async () => {
        if (!confirm(`Die letzte Übernahme rückgängig machen?\n\n${last.count} Balken aus Clockodo und ihre Beschreibungen werden gelöscht, auch wenn du sie danach geändert hast. Ausgeblendete Spur-Balken kommen zurück. Deine anderen Zeiten bleiben. Zettel, die du danach angelegt hast, bleiben auch.`)) return;
        try {
          const res = await api('/import/clockodo/undo', { method: 'POST', body: {} });
          status.className = 'hint ok';
          status.textContent = `Rückgängig: ${res.removed} Balken gelöscht.`;
          preview.replaceChildren();
          showLast();
        } catch (ex) { status.className = 'error'; status.textContent = ex.message; }
      } }, 'Rückgängig machen'))] : []));
  };
  showLast();
  const card = h('div', { class: 'card', id: 'clockodo-import',
    ondragover: (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); e.currentTarget.style.outline = '3px dashed var(--gelb, #F5C400)'; } },
    ondragleave: (e) => { e.currentTarget.style.outline = ''; },
    ondrop: (e) => { e.preventDefault(); e.currentTarget.style.outline = ''; const f = e.dataTransfer?.files?.[0]; if (f) read(f); },
  },
    h('h2', {}, 'Aus Clockodo übernehmen'),
    h('p', { class: 'hint' }, 'Export aus Clockodo als CSV- oder Excel-Datei wählen oder hier hineinziehen. Jeder Eintrag wird ein Balken beim Mitarbeiter, die Beschreibung wird zur Notiz. Lücken zwischen den Einträgen heißen „nicht erfasst“.'),
    h('label', { for: 'clk-datei' }, 'Datei'), fileIn,
    status, preview, lastBox,
  );
  return card;
}

// --- Start -----------------------------------------------------------------

// --- Belege: Eingangskorb und Material pro Baustelle -------------------------------------
async function belege(main, siteArg) {
  const sites = await api('/sites?all=1');
  const siteById = new Map(sites.map((x) => [x.id, x]));
  const choices = sites.filter((x) => x.kind !== 'haendler');
  const filterSel = h('select', { style: 'width:auto' },
    h('option', { value: '' }, 'Eingangskorb (ohne Baustelle)'),
    h('option', { value: 'all' }, 'Alle Belege'),
    ...choices.map((x) => h('option', { value: String(x.id) }, x.name + (x.customer_name ? ` · ${x.customer_name}` : ''))),
  );
  filterSel.value = siteArg ?? '';
  filterSel.onchange = () => (location.hash = `#/belege/${filterSel.value}`);
  const box = h('div', {});
  main.replaceChildren(
    h('h1', {}, 'Belege und Material'),
    h('p', { class: 'hint' }, 'Lieferscheine und Rechnungen, die am Handy gescannt wurden. Ordne sie Baustellen oder dem Lager zu. Ein Beleg kann auf mehrere Ziele aufgeteilt werden.'),
    h('div', { class: 'actions', style: 'margin:10px 0 18px;align-items:center' }, h('label', { style: 'margin:0' }, 'Anzeigen: '), filterSel),
    box,
  );
  const query = !siteArg ? '?unassigned=1' : siteArg === 'all' ? '' : `?site_id=${siteArg}`;
  const receipts = await api(`/receipts${query}`);

  const openFile = async (r) => {
    const res = await fetch(`/api/receipts/${r.id}/file`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return alert('Beleg nicht ladbar');
    fileViewer(await res.blob(), 'Beleg');
  };
  const editAllocs = (r) => {
    const rows = r.allocs.map((a) => ({ ...a }));
    const list = h('div', {});
    const draw = () => list.replaceChildren(...rows.map((a, i) => h('div', { style: 'display:flex;gap:8px;margin:6px 0;align-items:center' },
      (() => { const sel = h('select', {}, ...choices.map((x) => h('option', { value: String(x.id) }, x.name))); sel.value = String(a.site_id); sel.onchange = () => (a.site_id = Number(sel.value)); return sel; })(),
      h('input', { type: 'text', value: a.text ?? '', placeholder: 'Menge oder Notiz, zum Beispiel „10 von 20 Stück“', style: 'flex:1', oninput: (e) => (a.text = e.target.value) }),
      h('button', { type: 'button', class: 'small', onclick: () => { rows.splice(i, 1); draw(); } }, 'Entfernen'))));
    draw();
    const msg = h('p', { class: 'hint' });
    const dlg = openDialog(
      h('h2', {}, 'Beleg zuordnen'),
      h('p', { class: 'hint' }, `${fmtDateTime(r.taken_at)} · ${r.user_name}`),
      list,
      h('button', { type: 'button', onclick: () => { rows.push({ site_id: choices[0]?.id, text: '' }); draw(); } }, '+ Ziel hinzufügen'),
      msg,
      h('div', { class: 'actions', style: 'margin-top:12px' },
        h('button', { type: 'button', class: 'primary', onclick: async () => {
          try {
            await api(`/receipts/${r.id}/allocs`, { method: 'PUT', body: { allocs: rows.filter((a) => a.site_id).map((a) => ({ site_id: a.site_id, text: a.text ?? '' })) } });
            dlg?.close?.();
            route();
          } catch (err) { msg.className = 'error'; msg.textContent = err.message; }
        } }, 'Speichern'),
        h('button', { type: 'button', onclick: () => dlg?.close?.() }, 'Abbrechen')),
    );
  };
  const card = (r) => h('div', { class: 'card' },
    h('div', { style: 'display:flex;gap:12px;align-items:center;flex-wrap:wrap' },
      h('strong', {}, `${fmtDateTime(r.taken_at)} · ${r.user_name}`),
      h('button', { type: 'button', class: 'small', onclick: () => openFile(r) }, r.ext === 'pdf' ? 'PDF öffnen' : 'Bild öffnen'),
      h('button', { type: 'button', class: 'small', onclick: () => editAllocs(r) }, r.allocs.length ? 'Zuordnung ändern' : 'Zuordnen'),
      h('button', { type: 'button', class: 'small', onclick: async () => { if (confirm('Diesen Beleg endgültig löschen?')) { await api(`/receipts/${r.id}`, { method: 'DELETE' }); route(); } } }, 'Löschen')),
    r.allocs.length
      ? h('ul', {}, ...r.allocs.map((a) => h('li', {}, h('strong', {}, siteById.get(a.site_id)?.name ?? 'Baustelle'), a.text ? ` – ${a.text}` : '')))
      : h('p', { class: 'hint' }, 'Noch keiner Baustelle zugeordnet.'));
  box.replaceChildren(
    ...(receipts.length ? receipts.map(card) : [h('div', { class: 'card placeholder' }, siteArg ? 'Keine Belege.' : 'Der Eingangskorb ist leer.')]),
  );

  // Material (Notizen „Material“) einer gewählten Baustelle
  if (siteArg && siteArg !== 'all') {
    const mat = await api(`/notes?from=2020-01-01&to=2100-01-01&kind=material&site_id=${siteArg}`);
    box.append(
      h('div', { class: 'card' },
        h('h2', {}, '📦 Material aus dem Lager (Notizen der Mitarbeiter)'),
        mat.length
          ? h('table', {}, h('tbody', {}, ...mat.map((n) => h('tr', {}, h('td', {}, n.date.split('-').reverse().join('.')), h('td', {}, n.user_name), h('td', { style: 'white-space:pre-wrap' }, n.text)))))
          : h('p', { class: 'hint' }, 'Keine Material-Notizen.')),
    );
  }
}

// --- Lohn und Kilometer: Berichte aus den abgegebenen Zetteln --------------------------
async function lohn(main) {
  const users = (await api('/users')).filter((u) => u.active && u.role !== 'admin');
  const sites = await api('/sites?all=1').catch(() => []);
  const siteById = new Map(sites.map((x) => [x.id, x]));
  const today = new Date();
  const thisMon = mondayOf(today);
  // Kalenderwochen: die aktuelle zuerst, dann rückwärts
  const weeks = [...Array(26)].map((_, i) => {
    const m = new Date(thisMon.getFullYear(), thisMon.getMonth(), thisMon.getDate() - 7 * i);
    const e = new Date(m.getFullYear(), m.getMonth(), m.getDate() + 6);
    return { key: toDateStr(m), mon: m, label: `KW ${isoWeek(m)} · ${pad2(m.getDate())}.${pad2(m.getMonth() + 1)}. – ${pad2(e.getDate())}.${pad2(e.getMonth() + 1)}.${e.getFullYear()}${i === 0 ? ' (diese Woche)' : ''}` };
  });
  const lastUser = Number(storage('get', 'spur-last-user')) || null;
  const userSel = h('select', { id: 'lk-user' }, users.map((u) => h('option', { value: u.id, selected: u.id === lastUser }, u.name)));
  const weekSel = h('select', { id: 'lk-kw' }, weeks.map((w) => h('option', { value: w.key }, w.label)));
  const monthIn = h('input', { id: 'lk-monat', type: 'month', value: `${today.getFullYear()}-${pad2(today.getMonth() + 1)}` });
  const weekBox = h('div', {});
  const monthBox = h('div', {});
  const err = h('p', { class: 'error' });
  const num = (n, d = 1) => Number(n).toFixed(d).replace('.', ',');
  const hours = (ms) => num(ms / 3600000, 2);
  const wdName = (d) => ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][new Date(`${d}T12:00:00`).getDay()];
  const deDay = (d) => `${wdName(d)} ${d.slice(8)}.${d.slice(5, 7)}.`;
  const stamp = (ms) => new Date(ms).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });

  const showWeek = async (note) => {
    err.textContent = '';
    const uid = Number(userSel.value);
    const user = users.find((u) => u.id === uid);
    if (!user) { weekBox.replaceChildren(h('p', { class: 'hint' }, 'Noch keine Mitarbeiter.')); return; }
    storage('set', 'spur-last-user', String(uid));
    const ws = weekSel.value;
    const [wy, wm, wd] = ws.split('-').map(Number);
    const we = toDateStr(new Date(wy, wm - 1, wd + 6));
    try {
      const [sheets, wsh] = await Promise.all([
        api(`/sheets?from=${ws}&to=${we}&user_id=${uid}`),
        api(`/week-sheets?from=${ws}&to=${ws}&user_id=${uid}`),
      ]);
      const weekSheet = wsh[0] ?? null;
      const locked = weekSheet?.status === 'confirmed' && user.role !== 'admin';
      const sorted = [...sheets].sort((a, b) => a.date.localeCompare(b.date));
      const paid = (s) => Math.max(0, s.end - s.start - s.pause_min * 60000);
      const total = sorted.reduce((a, s) => a + paid(s), 0);
      const km = sorted.flatMap((s) => s.lines).filter((l) => l.kind === 'travel' && l.vehicle === 'privat').reduce((a, l) => a + (l.km ?? 0), 0);
      const st = weekSheet?.status;
      const msg = !weekSheet ? 'Noch nicht an den Mitarbeiter geschickt.'
        : st === 'confirmed' ? `Bestätigt von ${user.name} am ${stamp(weekSheet.confirmed_at)} Uhr. Gesperrt, liegt im Archiv.`
        : st === 'rejected' ? `${user.name} sagt: „${weekSheet.reject_note}“ Bitte prüfen, korrigieren und neu schicken.`
        : `Geschickt am ${stamp(weekSheet.sent_at)} Uhr. Wartet auf die Bestätigung.`;
      const create = async (replace) => {
        if (replace && !confirm('Alle Zettel dieser Woche werden neu aus den Balken gemacht. Deine Änderungen an den Zetteln gehen dabei verloren. Weitermachen?')) return;
        try {
          const r = await api('/sheets/from-bars', { method: 'POST', body: { user_id: uid, week_start: ws, replace } });
          await showWeek(`${r.made.length} Zettel erstellt${r.kept.length ? `, ${r.kept.length} schon vorhanden (nicht verändert)` : ''}${r.skipped.length ? `. Ohne Zettel: ${r.skipped.map((x) => `${deDay(x.date)} (${x.why})`).join(', ')}` : ''}.`);
        } catch (ex) { err.textContent = ex.message; }
      };
      weekBox.replaceChildren(
        h('div', { class: 'card' },
          h('h2', {}, `Wochenzettel · ${user.name}`),
          h('p', { class: st === 'confirmed' ? 'hint ok' : st === 'rejected' ? 'hint warn' : 'hint' }, msg),
          note ? h('p', { class: 'hint ok' }, note) : null,
          ...sorted.filter((s) => s.employee_version).map((s) => h('div', {}, h('strong', {}, deDay(s.date)), pendingBox(s, siteById, () => showWeek()))),
          sorted.length
            ? h('table', {}, h('thead', {}, h('tr', {}, ...['Tag', 'Beginn', 'Ende', 'Pause', 'Bezahlt', 'Herkunft', ''].map((t) => h('th', {}, t)))),
                h('tbody', {}, ...sorted.map((s) => h('tr', {},
                  h('td', {}, deDay(s.date)), h('td', {}, fmtTime(s.start)), h('td', {}, fmtTime(s.end)), h('td', {}, `${s.pause_min} Min`), h('td', {}, `${hours(paid(s))} Std`),
                  h('td', { class: 'hint' }, s.by_boss ? 'vom Chef nachgetragen' : 'Zettel'),
                  h('td', {}, locked ? null : h('button', { onclick: () => sheetEditDialog(s, siteById, () => showWeek()) }, 'Zettel ansehen / ändern')))),
                  h('tr', {}, h('td', {}, h('strong', {}, 'Summe')), h('td', {}), h('td', {}), h('td', {}), h('td', {}, h('strong', {}, `${hours(total)} Std`)), h('td', {}, km ? `Privatauto: ${num(km)} km` : ''), h('td', {}))))
            : h('p', { class: 'hint' }, 'Für diese Woche gibt es noch keine Zettel. Mit „Wochenzettel erstellen“ werden sie aus den Balken der Wochenansicht gemacht.'),
          h('div', { class: 'actions', style: 'margin-top:12px' },
            locked ? null : h('button', { class: sorted.length ? '' : 'primary', onclick: () => create(false) }, sorted.length ? 'Fehlende Tage aus den Balken ergänzen' : 'Wochenzettel erstellen'),
            locked || !sorted.length ? null : h('button', { onclick: () => create(true) }, 'Alle Zettel neu aus den Balken machen'),
            sorted.length ? h('button', { class: 'primary', onclick: () => openPdf(`/week-sheets/preview?user_id=${uid}&week_start=${ws}`).catch((ex) => { err.textContent = ex.message; }) }, 'Vorschau ansehen') : null,
            h('button', { onclick: () => { location.hash = `#/woche/${uid}/${ws}`; } }, 'Wochenansicht öffnen'),
            locked || !sorted.length ? null : h('button', { onclick: async () => {
              if (!confirm(`Die Woche geht jetzt an ${user.name}. Alle Tageszettel dieser Woche werden mitgeschickt.\n\nPrüfe vorher bitte, ob alle Tage stimmen.`)) return;
              try { await api('/week-sheets', { method: 'POST', body: { user_id: uid, week_start: ws } }); await showWeek('An den Mitarbeiter geschickt.'); }
              catch (ex) { err.textContent = ex.message; }
            } }, weekSheet ? 'Neu an den Mitarbeiter schicken' : 'An den Mitarbeiter schicken'),
            weekSheet ? h('button', { onclick: () => openPdf(`/week-sheets/${weekSheet.id}/pdf`).catch((ex) => { err.textContent = ex.message; }) }, 'PDF ansehen') : null),
          sorted.length ? h('p', { class: 'hint' }, 'Der Zettel wird beim Erstellen aus den Balken gemacht (Beginn 7:00, Ende am letzten Balken, Pause nach der Regel). Danach ist er unabhängig von den Balken. „Fehlende Tage ergänzen“ lässt vorhandene Zettel in Ruhe. „Alle neu machen“ ersetzt sie und löscht deine Änderungen. „Vorschau ansehen“ zeigt den Zettel so, wie der Mitarbeiter ihn bekommt.') : null),
      );
    } catch (e) { err.textContent = e.message; weekBox.replaceChildren(); }
  };

  const showMonth = async () => {
    err.textContent = '';
    const uid = Number(userSel.value);
    const user = users.find((u) => u.id === uid);
    if (!user || !/^\d{4}-\d{2}$/.test(monthIn.value)) { monthBox.replaceChildren(); return; }
    const [y, m] = monthIn.value.split('-').map(Number);
    const first = `${monthIn.value}-01`;
    const last = toDateStr(new Date(y, m, 0));
    try {
      const wsh = await api(`/week-sheets?from=${toDateStr(new Date(y, m - 1, -5))}&to=${last}&user_id=${uid}`);
      const okRow = (await api(`/month-sheets?user_id=${uid}`).catch(() => [])).find((r) => r.month === monthIn.value) ?? null;
      const conf = wsh.filter((w) => w.status === 'confirmed').sort((a, b) => a.week_start.localeCompare(b.week_start));
      const days = conf.flatMap((w) => w.snapshot.days.map((d) => ({ ...d, kw: w.snapshot.kw }))).filter((d) => d.date >= first && d.date <= last);
      const open = wsh.filter((w) => w.status !== 'confirmed');
      const total = days.reduce((a, d) => a + d.paid_ms, 0);
      const kmOf = (d) => d.lines.filter((l) => l.kind === 'travel' && l.vehicle === 'privat').reduce((a, l) => a + (l.km ?? 0), 0);
      const km = days.reduce((a, d) => a + kmOf(d), 0);
      const rate = 0.3;
      monthBox.replaceChildren(h('div', { class: 'card' },
        h('h2', {}, `Monatszettel · ${user.name} · ${String(m).padStart(2, '0')}/${y}`),
        days.length
          ? h('table', {}, h('thead', {}, h('tr', {}, ...['KW', 'Tag', 'Bezahlt', 'Privatauto km'].map((t) => h('th', {}, t)))),
              h('tbody', {}, ...days.map((d) => h('tr', {}, h('td', {}, String(d.kw)), h('td', {}, deDay(d.date)), h('td', {}, `${hours(d.paid_ms)} Std`), h('td', {}, kmOf(d) ? num(kmOf(d)) : '–'))),
                h('tr', {}, h('td', {}, h('strong', {}, 'Summe')), h('td', {}), h('td', {}, h('strong', {}, `${hours(total)} Std`)), h('td', {}, h('strong', {}, km ? `${num(km)} km · ${num(km * rate, 2)} €` : '–')))))
          : h('p', { class: 'hint' }, 'In diesem Monat gibt es noch keine bestätigten Wochen.'),
        open.length ? h('p', { class: 'hint warn' }, `Noch nicht bestätigt: ${open.map((w) => `KW ${w.snapshot.kw}`).join(', ')}. Diese Tage fehlen hier.`) : null,
        h('p', { class: 'hint' }, 'Es zählen nur bestätigte Wochen. Kilometergeld: 0,30 € pro Kilometer mit dem Privatauto.'),
        okRow ? h('p', { class: 'hint ok' }, `OK gegeben am ${stamp(okRow.ok_at)} Uhr. Das ist die Grundlage für die Lohnabrechnung.`) : null,
        days.length ? h('div', { class: 'actions' }, h('button', { onclick: () => openPdf(okRow ? `/month-sheets/${okRow.id}/pdf` : `/month-sheets/preview?user_id=${uid}&month=${monthIn.value}`).catch((ex) => { err.textContent = ex.message; }) }, okRow ? 'Monatszettel als PDF ansehen' : 'Vorschau ansehen'), h('button', { class: okRow ? '' : 'primary', onclick: async () => {
          if (!confirm(`Monatszettel ${String(m).padStart(2, '0')}/${y} für ${user.name} mit OK freigeben?\n\n${hours(total)} Std${km ? `, ${num(km)} km` : ''}. Das ist dann die Grundlage für die Lohnabrechnung.${open.length ? '\n\nAchtung: Es gibt noch Wochen ohne Bestätigung.' : ''}`)) return;
          try { await api('/month-sheets', { method: 'POST', body: { user_id: uid, month: monthIn.value } }); await showMonth(); } catch (ex) { err.textContent = ex.message; }
        } }, okRow ? 'Monatszettel neu mit OK freigeben' : 'Monatszettel OK')) : null));
      if (user.uses_private_car) {
        const park = h('textarea', { rows: '3', style: 'width:100%', placeholder: 'Eine Zeile pro Parkgebühr, zum Beispiel:\n12.11. 3,50 Parkhaus Starnberg' });
        const kmErr = h('p', { class: 'error' });
        const parkList = () => park.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
          const mm = l.match(/^(\d{1,2})\.(\d{1,2})\.?\s+(\d+(?:[.,]\d{1,2})?)\s*€?\s*(.*)$/);
          if (!mm) throw new Error(`Diese Zeile verstehe ich nicht: „${l}“. Schreibe: Datum, Betrag, Text. Zum Beispiel: 12.11. 3,50 Parkhaus`);
          return { date: `${y}-${mm[2].padStart(2, '0')}-${mm[1].padStart(2, '0')}`, amount: Number(mm[3].replace(',', '.')), text: mm[4] || 'Parkgebühr' };
        });
        monthBox.append(h('div', { class: 'card' },
          h('h2', {}, `Kilometerzettel · ${user.name} · ${String(m).padStart(2, '0')}/${y}`),
          h('p', { class: 'hint' }, `Start und Ziel ist die Startadresse${user.start_address ? ` (${user.start_address})` : ' (fehlt noch: bei Mitarbeiter eintragen)'}. Pro Tag eine Rundfahrt zu den Baustellen. Die Strecken kommen von Google. 0,30 € pro Kilometer.`),
          h('label', {}, 'Parkgebühren (von Hand)'), park, kmErr,
          h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => {
            kmErr.textContent = '';
            let list; try { list = parkList(); } catch (ex) { kmErr.textContent = ex.message; return; }
            openPdf(`/km-sheets/preview?user_id=${uid}&month=${monthIn.value}&park=${encodeURIComponent(JSON.stringify(list))}`, 'Kilometerzettel').catch((ex) => { kmErr.textContent = ex.message; });
          } }, 'Kilometerzettel ansehen (PDF)'))));
      }
    } catch (e) { err.textContent = e.message; monthBox.replaceChildren(); }
  };

  userSel.onchange = () => { showWeek(); showMonth(); };
  weekSel.onchange = () => showWeek();
  monthIn.onchange = () => showMonth();
  main.replaceChildren(
    h('h1', {}, 'Lohn und Kilometer'),
    h('p', { class: 'hint' }, 'Hier machst du die Woche für einen Mitarbeiter fertig: Zettel erstellen, prüfen, schicken. Wenn er bestätigt hat, liegt die Woche im Archiv. Aus den bestätigten Wochen entsteht der Monatszettel für die Lohnabrechnung.'),
    h('div', { class: 'card' }, h('div', { class: 'form-row' }, h('div', {}, h('label', {}, 'Mitarbeiter'), userSel), h('div', {}, h('label', {}, 'Kalenderwoche'), weekSel))),
    err, weekBox,
    h('div', { class: 'card' }, h('div', { class: 'form-row' }, h('div', {}, h('label', {}, 'Monatszettel für Monat'), monthIn))),
    monthBox,
  );
  if (users.length) { showWeek(); showMonth(); }
}

Object.assign(pages, { mitarbeiter, tag, woche, kunde, kunden, berichte, statistik, einstellungen, belege, lohn });

(async function init() {
  token = storage('get', 'spur-token');
  if (token) {
    try {
      me = await api('/me');
      if (me.role === 'admin') return startShell();
    } catch {
      /* Anmeldung abgelaufen */
    }
  }
  signOutLocally();
})();

// Installierbar machen (Symbol auf dem Desktop).
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Wochenansicht: bei Größenänderung des Fensters neu zeichnen (Höhe der Stunden passt sich an).
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (me && $('main').classList.contains('wide')) route(); }, 300);
});
