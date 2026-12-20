// Kundenbericht (Stundennachweis) als PDF.
// Aufbau: pro Tag ein Block. Das Datum steht in derselben Zeile wie die erste Arbeitskraft und ihre Zeiten,
// weitere Namen darunter, die Werte Zeile für Zeile daneben, die Tagesnotiz einmal oben in der Zelle.
import PDFDocument from 'pdfkit';

const TZ = 'Europe/Berlin';
const DAY_MS = 86400000;
const WEEKDAYS = ['Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.', 'So.'];
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

// --- Datum und Zahlen -------------------------------------------------------
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const numFmt = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const dateKey = (ms) => dateFmt.format(ms); // 2026-05-26 (Ortszeit)
export const clock = (ms) => timeFmt.format(ms); // 07:15
const parseKey = (k) => {
  const [y, m, d] = k.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const keyOf = (utcMs) => new Date(utcMs).toISOString().slice(0, 10);
export const isDateKey = (k) => typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k) && keyOf(parseKey(k)) === k;
export const dmy = (k) => k.split('-').reverse().join('.');
const weekdayOf = (k) => (new Date(parseKey(k)).getUTCDay() + 6) % 7; // 0 = Montag
export const daysBetween = (from, to) => {
  const out = [];
  for (let t = parseKey(from); t <= parseKey(to); t += DAY_MS) out.push(keyOf(t));
  return out;
};
export function isoWeek(k) {
  const d = new Date(parseKey(k));
  d.setUTCDate(d.getUTCDate() - weekdayOf(k) + 3); // Donnerstag derselben Woche
  const year = d.getUTCFullYear();
  const week1 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((d - week1) / DAY_MS - 3 + ((week1.getUTCDay() + 6) % 7)) / 7);
  return { year, week };
}
export function periodLabel(type, from, to) {
  if (type === 'week') {
    const { year, week } = isoWeek(from);
    return `KW ${week}/${year}`;
  }
  if (type === 'month') {
    const [y, m] = from.split('-');
    return `${MONTHS[Number(m) - 1]} ${y}`;
  }
  return `${dmy(from)} – ${dmy(to)}`;
}
const round2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
export const fmtH = (h) => `${numFmt.format(h)} h`;
export const fmtEur = (e) => `${numFmt.format(e)} €`;

export const DEFAULT_OPTIONS = {
  // Spalten (Häkchen). Der Satz steht standardmäßig einmal im Kopf, nicht in der Spalte.
  cols: { names: true, times: true, pause: true, brutto: true, netto: true, rate: false, amount: true, note: true },
  rate_head: true,
  totals: true,
  zero_days: false, // Tage ohne Arbeit zeigen
  weekend_color: true,
  travel: false, // Anfahrten (Fahrzeit und Kilometer, hin und zurück) mitberechnen
  head_customer: true, // Kunde im Kopf (klein)
  head_site: true, // Baustelle im Kopf (groß)
  round_minutes: 0, // 0, 5, 10 oder 15: „Von“ und „Bis“ auf die nächsten X Minuten runden, daraus Dauer und Betrag
  orientation: 'auto', // auto, portrait, landscape
};

function mergeOptions(input = {}) {
  const o = { ...DEFAULT_OPTIONS, ...input, cols: { ...DEFAULT_OPTIONS.cols, ...(input.cols ?? {}) } };
  for (const k of Object.keys(DEFAULT_OPTIONS.cols)) o.cols[k] = !!o.cols[k];
  for (const k of ['rate_head', 'totals', 'zero_days', 'weekend_color', 'travel', 'head_customer', 'head_site']) o[k] = !!o[k];
  o.round_minutes = [5, 10, 15].includes(Number(o.round_minutes)) ? Number(o.round_minutes) : 0;
  if (!['auto', 'portrait', 'landscape'].includes(o.orientation)) o.orientation = 'auto';
  return o;
}

// --- Berechnung ---------------------------------------------------------------
// segments: Arbeitsabschnitte beim Kunden [{ userId, name, start, end }] (Millisekunden)
// breaks: Pausen [{ userId, start, end }], notes: { 'YYYY-MM-DD': 'Text' } (ganzer Tag), timedNotes: [{ date, at, text }] (zu einem Balken)
// sites: Baustellen des Kunden, an denen im Zeitraum gearbeitet wurde [{ id, name, address }] (für Kopf und Spalte „Baustelle“).
const VISIT_GAP_MS = 15 * 60000;
const LONG_GAP_MS = 90 * 60000;

// Haben spätere Besuche eigene Texte, wird der Tag im PDF geteilt: je Besuch die Zeilen mit ihrem Text.
function noteBlocks(persons, visits, dayNote, dayNotes) {
  if (!dayNotes.length) return null;
  const groups = []; // Besuche, die sich zeitlich überschneiden, gehören zusammen
  for (const v of [...visits].sort((a, b) => a.start - b.start)) {
    const g = groups[groups.length - 1];
    if (g && v.start < g.end) { g.end = Math.max(g.end, v.end); g.lines.add(v.line); }
    else groups.push({ start: v.start, end: v.end, lines: new Set([v.line]), texts: [] });
  }
  if (groups.length < 2) return null;
  const distance = (g, t) => (t < g.start ? g.start - t : t >= g.end ? t - g.end + 1 : 0);
  if (dayNote) groups[0].texts.push(dayNote);
  for (const n of dayNotes) groups.reduce((best, g) => (distance(g, n.at) < distance(best, n.at) ? g : best)).texts.push(n.text);
  if (groups.slice(1).every((g) => !g.texts.length)) return null;
  return groups.map((g) => ({ persons: persons.filter((p) => g.lines.has(p)), note: g.texts.join('\n') }));
}

export function buildReportModel({ segments, breaks = [], customer, rate = null, issuer = {}, type = 'range', from, to, options, notes = {}, timedNotes = [], sites = [] }) {
  const o = mergeOptions(options);
  // Erst die Uhrzeiten runden, dann rechnen: so passen „Von“, „Bis“, Stunden und Betrag zusammen.
  // (Deutschland liegt immer ganze Stunden neben UTC, deshalb geht das Runden direkt auf den Millisekunden.)
  const stepMs = o.round_minutes * 60000;
  const snap = (x) => (stepMs ? { ...x, start: Math.round(x.start / stepMs) * stepMs, end: Math.round(x.end / stepMs) * stepMs } : x);
  const days = new Map(); // Tag -> Mitarbeiter -> Besuche
  const allBreaks = breaks.map(snap);
  // Eine neue Zeile beginnt, wenn die Person weg war (Lücke über 15 Minuten, die keine Pause ist) und dann
  // an dieselbe Baustelle zurückkommt oder sehr lange weg war. Der direkte Weg zur zweiten Baustelle des Kunden bleibt eine Zeile.
  const away = (userId, from_, to_) => {
    const paused = allBreaks.filter((b) => b.userId === userId).reduce((a, b) => a + Math.max(0, Math.min(b.end, to_) - Math.max(b.start, from_)), 0);
    return to_ - from_ - paused > VISIT_GAP_MS;
  };
  for (const s of segments.map(snap).sort((a, b) => a.start - b.start)) {
    if (!(s.end > s.start)) continue;
    const k = dateKey(s.start);
    if (k < from || k > to) continue;
    if (!days.has(k)) days.set(k, new Map());
    const people = days.get(k);
    if (!people.has(s.userId)) people.set(s.userId, []);
    const visits = people.get(s.userId);
    let p = visits[visits.length - 1];
    if (!p || (away(s.userId, p.end, s.start) && (p.siteIds.includes(s.siteId) || s.start - p.end > LONG_GAP_MS))) {
      p = { userId: s.userId, name: s.name, start: s.start, end: s.end, workMs: 0, breakMs: 0, freeMs: 0, siteIds: [] };
      visits.push(p);
    }
    if (s.siteId != null && !p.siteIds.includes(s.siteId)) p.siteIds.push(s.siteId);
    p.end = Math.max(p.end, s.end);
    p.workMs += s.end - s.start;
    if (s.free) p.freeMs += s.end - s.start;
  }
  if (o.cols.pause) {
    for (const rawBreak of breaks) {
      const b = snap(rawBreak);
      for (const p of days.get(dateKey(b.start))?.get(b.userId) ?? []) {
        const overlap = Math.min(b.end, p.end) - Math.max(b.start, p.start);
        if (overlap > 0) p.breakMs += overlap;
      }
    }
  }

  // In der Spalte „Baustelle“ ohne den Kundennamen („Pauliweg 1, Feldhütter“ → „Pauliweg 1“), der steht schon im Kopf.
  const cut = (n) => { const c = String(customer?.name ?? '').trim(); const parts = String(n).split(/\s*,\s*/); return c && parts.length > 1 ? parts.filter((x) => x.toLowerCase() !== c.toLowerCase()).join(', ') || n : n; };
  const siteName = (id) => cut(sites.find((x) => x.id === id)?.name ?? '');
  const rows = [];
  let nettoSum = 0;
  let amountSum = 0;
  for (const k of daysBetween(from, to)) {
    const people = [...(days.get(k)?.values() ?? [])].sort((a, b) => a[0].name.localeCompare(b[0].name, 'de'));
    if (!people.length && !o.zero_days) continue;
    const visits = [];
    const persons = people.flatMap((own) => {
      // Fortlaufend runden: die Zeilen einer Person ergeben zusammen genau ihre Tagesstunden.
      let workMs = 0;
      let paidMs = 0;
      let doneH = 0;
      let donePaid = 0;
      return own.map((p) => {
        workMs += p.workMs;
        paidMs += p.workMs - p.freeMs;
        const totalH = round2(Math.round(workMs / 60000) / 60);
        const netto = round2(totalH - doneH);
        doneH = totalH;
        const paidH = round2(Math.round(paidMs / 60000) / 60);
        const betrag = round2(round2(paidH * (rate ?? 0)) - round2(donePaid * (rate ?? 0)));
        donePaid = paidH;
        const pause = round2(Math.round(p.breakMs / 60000) / 60);
        nettoSum += netto;
        amountSum += betrag;
        const line = { name: p.name, von: clock(p.start), bis: clock(p.end), pause, brutto: round2(netto + pause), netto, satz: rate, betrag, site: p.siteIds.map(siteName).filter(Boolean).join(' / ') };
        visits.push({ start: p.start, end: p.end, line });
        return line;
      });
    });
    const dayNotes = timedNotes.filter((n) => n.date === k).sort((a, b) => a.at - b.at);
    const note = [notes[k], ...dayNotes.map((n) => n.text)].filter(Boolean).join('\n');
    const blocks = noteBlocks(persons, visits, notes[k] ?? '', dayNotes);
    // Baustellen des Tages in der Reihenfolge, in der dort gearbeitet wurde (für die Anfahrt).
    const daySegs = segments.map(snap).filter((x) => x.end > x.start && dateKey(x.start) === k && x.siteId != null).sort((a, b) => a.start - b.start);
    const siteIds = [...new Set(daySegs.map((x) => x.siteId))];
    rows.push({ date: k, label: `${WEEKDAYS[weekdayOf(k)]} ${dmy(k)}`, weekday: weekdayOf(k), persons, note, siteIds, ...(blocks ? { blocks } : {}) });
  }
  return {
    customer,
    sites,
    issuer,
    period: periodLabel(type, from, to),
    rate,
    rows,
    totals: { netto: round2(nettoSum), betrag: round2(amountSum) },
    options: o,
  };
}

// Daten aus der Datenbank holen (Ortszeit-Tage; ein Abschnitt zählt zum Tag seines Beginns).
export function loadCustomerSegments(db, customerId, from, to) {
  const lo = parseKey(from) - DAY_MS;
  const hi = parseKey(to) + 3 * DAY_MS;
  const rows = db
    .prepare(
      `SELECT s.kind AS kind, s.started_at AS start, s.ended_at AS end, s.activity AS activity, s.billing AS billing, d.user_id AS userId, u.name AS name, si.customer_id AS customerId, s.site_id AS siteId
       FROM segments s
       JOIN days d ON d.id = s.day_id
       JOIN users u ON u.id = d.user_id
       LEFT JOIN sites si ON si.id = s.site_id
       WHERE s.started_at >= ? AND s.started_at < ? AND s.ended_at IS NOT NULL AND s.deleted_at IS NULL AND s.kind IN ('work','break')`,
    )
    .all(lo, hi);
  return {
    segments: rows
      .filter((r) => r.kind === 'work' && r.customerId === customerId && !(r.activity && r.billing === 'hide'))
      .map((r) => ({ ...r, free: r.activity ? r.billing !== 'bill' : r.billing === 'free' })),
    breaks: rows.filter((r) => r.kind === 'break'),
  };
}

export function reportFileName(model, type, from, to) {
  // Bei genau einer Baustelle: deren Straße (aus Adresse oder Name), sonst die Straße des Kunden.
  const one = model.sites?.length === 1 ? model.sites[0] : null;
  const street = String((one ? one.address || one.name : model.customer.address) ?? '').split(',')[0].trim();
  let when;
  if (type === 'range') when = `${dmy(from).slice(0, 6)} bis ${dmy(to)}`;
  else when = model.period.replace('/', ' ');
  const name = [model.customer.name, street, when].filter(Boolean).join(', ');
  return name.replace(/[\\/:*?"<>|]/g, '-');
}

// Die Anfahrt-Seite kommt nur, wenn sie etwas kostet. Bei 0 € (z. B. niemand angehakt) fällt sie ganz weg.
export function hasTravelPage(model) {
  const t = model.travel;
  return !!(t && t.days.length && (t.totals.timeAmount > 0 || t.totals.kmAmount > 0 || t.warnings?.length));
}

// --- PDF ------------------------------------------------------------------------
const PAD = 4;
const P_LINE = 12; // Zeilenhöhe Namen und Werte
const N_LINE = 13; // Zeilenhöhe Notiz
const F_TEXT = 9;
const F_NOTE = 10;
const WEIGHTS = { date: 0, name: 1.7, site: 1.7, von: 0.9, bis: 0.9, pause: 1, brutto: 1, netto: 1, rate: 1.1, amount: 1.3, note: 3.3 };

function wrapText(doc, text, width) {
  const out = [];
  for (const para of String(text).split(/\r?\n/)) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) {
      out.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (doc.widthOfString(test) <= width) {
        line = test;
        continue;
      }
      if (line) out.push(line);
      line = '';
      let rest = word;
      while (doc.widthOfString(rest) > width && rest.length > 1) {
        let n = rest.length - 1;
        while (n > 1 && doc.widthOfString(rest.slice(0, n)) > width) n--;
        out.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    out.push(line);
  }
  return out;
}

export function renderReportPdf(model) {
  const o = model.options;
  const c = o.cols;
  const cols = [{ key: 'date', title: 'Datum' }];
  if (c.names) cols.push({ key: 'name', title: 'Arbeitskraft' });
  // Mehrere Baustellen im Zeitraum: Spalte „Baustelle“.
  const multiSite = (model.sites?.length ?? 0) > 1;
  if (multiSite) cols.push({ key: 'site', title: 'Baustelle' });
  if (c.times) cols.push({ key: 'von', title: 'Von' }, { key: 'bis', title: 'Bis' });
  if (c.pause) cols.push({ key: 'pause', title: 'Pause' });
  if (c.brutto) cols.push({ key: 'brutto', title: 'Brutto' });
  if (c.netto) cols.push({ key: 'netto', title: 'Netto' });
  if (c.rate) cols.push({ key: 'rate', title: 'Satz' });
  if (c.amount) cols.push({ key: 'amount', title: 'Betrag' });
  if (c.note) cols.push({ key: 'note', title: 'Notiz' });
  const landscape = o.orientation === 'landscape' || (o.orientation === 'auto' && cols.length - (c.names ? 1 : 0) >= 9);

  const doc = new PDFDocument({
    size: 'A4',
    layout: landscape ? 'landscape' : 'portrait',
    margins: { top: 36, left: 36, right: 36, bottom: 0 },
    bufferPages: true,
    info: { Title: `Stundennachweis ${model.period}`, Author: model.issuer.name ?? '' },
  });
  const chunks = [];
  doc.on('data', (d) => chunks.push(d));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const pageW = doc.page.width;
  const pageH = doc.page.height;
  const left = 36;
  const contentW = pageW - 72;
  const limit = pageH - 48; // unterer Rand der Tabelle
  // Die Datumsspalte ist so breit wie das Datum, den Rest teilen sich die anderen Spalten.
  doc.font('Helvetica-Bold').fontSize(F_TEXT);
  const dateW = doc.widthOfString('Mi. 00.00.0000') + 2 * PAD + 2;
  // Ohne Namen, Zeiten usw. bleiben wenige Spalten übrig: auch dann füllt die Tabelle die ganze Breite.
  const totalWeight = cols.reduce((s, col) => s + WEIGHTS[col.key], 0);
  let x = left;
  for (const col of cols) {
    col.w = col.key === 'date' ? (totalWeight ? dateW : contentW) : ((contentW - dateW) * WEIGHTS[col.key]) / totalWeight;
    col.x = x;
    x += col.w;
  }
  const noteCol = cols.find((col) => col.key === 'note');
  const dateCol = cols[0];
  const nameCol = cols.find((col) => col.key === 'name');

  const setFont = (bold, size = F_TEXT) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor('#000');

  // --- Kopf des Berichts (nur Seite 1) ---
  const headTop = 36;
  const third = contentW / 3;
  let leftH = 0;
  let rightH = 0;
  // Links: Baustelle groß (Name und Adresse), Kunde klein darunter. Gleiche Adresse nur einmal.
  const headW = third * 1.05;
  const norm = (a) => String(a ?? '').toLowerCase().replace(/[^a-z0-9äöüß]/g, '');
  const sites = model.sites ?? [];
  const shown = new Set();
  let hy = headTop;
  const put = (text, bold, size, gap = 0) => { setFont(bold, size); doc.text(text, left, hy + gap, { width: headW }); hy = doc.y; };
  if (o.head_site && sites.length) {
    if (sites.length <= 3) {
      sites.forEach((st, i) => {
        put(st.name, true, 12, i ? 4 : 0);
        if (st.address && norm(st.address) !== norm(st.name)) { put(st.address, false, F_TEXT, 1); shown.add(norm(st.address)); }
        else if (st.address) shown.add(norm(st.address));
      });
    } else {
      put(`${sites.length} Baustellen, siehe Tabelle`, true, 12);
    }
  }
  if (o.head_customer) {
    const small = o.head_site && sites.length;
    put(small ? `Kunde: ${model.customer.name ?? ''}` : model.customer.name ?? '', !small, small ? 8.5 : 11, small ? 6 : 0);
    if (model.customer.address && !shown.has(norm(model.customer.address))) put(model.customer.address, false, small ? 8 : F_TEXT, 1);
  }
  leftH = hy - headTop;
  setFont(false, F_TEXT);
  const issuerText = [model.issuer.name, model.issuer.email, model.sn ? `Zettel ${model.sn}` : null, model.invoiceNo ? `Stundennachweis zu Rechnung ${model.invoiceNo}` : null].filter(Boolean).join('\n');
  if (issuerText) {
    doc.text(issuerText, left + contentW - third * 1.05, headTop, { width: third * 1.05, align: 'right' });
    rightH = doc.y - headTop;
  }
  setFont(true, 13);
  doc.text(model.period, left + third * 0.9, headTop, { width: contentW - third * 1.8, align: 'center' });
  let midH = doc.y - headTop;
  if (o.rate_head && model.rate != null) {
    setFont(false, F_TEXT);
    doc.text(`Stundensatz: ${fmtEur(model.rate)} netto`, left + third * 0.9, doc.y + 2, { width: contentW - third * 1.8, align: 'center' });
    midH = doc.y - headTop;
  }
  let y = headTop + Math.max(leftH, rightH, midH) + 16;

  // --- Tabelle ---
  const border = '#444444';
  const cell = (col, cy, h, fill, texts) => {
    doc.save().lineWidth(0.5).rect(col.x, cy, col.w, h).fillAndStroke(fill, border).restore();
    for (const t of texts) {
      setFont(t.bold, t.size ?? F_TEXT);
      // Ausrichtung selbst berechnen: Mit „width“ bricht pdfkit Zeilen von sich aus um und überdruckt die nächste.
      let text = t.text;
      let w = doc.widthOfString(text);
      // Passt ein langer Name nicht in die Spalte: erst kleiner schreiben, dann kürzen.
      if (t.fit && w > col.w - 2 * PAD) {
        let size = t.size ?? F_TEXT;
        while (w > col.w - 2 * PAD && size > 7) { setFont(t.bold, (size -= 0.5)); w = doc.widthOfString(text); }
        while (w > col.w - 2 * PAD && text.length > 2) { text = `${text.slice(0, -2)}.`; w = doc.widthOfString(text); }
      }
      const align = t.align ?? 'left';
      const tx = align === 'right' ? col.x + col.w - PAD - w : align === 'center' ? col.x + (col.w - w) / 2 : col.x + PAD;
      doc.text(text, tx, cy + t.dy, { lineBreak: false });
    }
  };
  const drawRow = (cy, h, fill, perCol) => {
    for (const col of cols) cell(col, cy, h, fill, perCol(col) ?? []);
  };
  const HEAD_H = P_LINE + 2 * PAD;
  const tableHeader = () => {
    drawRow(y, HEAD_H, '#DCDCDC', (col) => [{ text: col.title, bold: true, align: 'center', dy: PAD }]);
    y += HEAD_H;
  };
  const newPage = () => {
    doc.addPage();
    y = 36;
    tableHeader();
  };
  tableHeader();

  const valueText = (col, p) => {
    switch (col.key) {
      case 'name': return p.name;
      case 'site': return p.site ?? '';
      case 'von': return p.von;
      case 'bis': return p.bis;
      case 'pause': return fmtH(p.pause);
      case 'brutto': return fmtH(p.brutto);
      case 'netto': return fmtH(p.netto);
      case 'rate': return p.satz == null ? '' : fmtEur(p.satz);
      case 'amount': return fmtEur(p.betrag);
      default: return '';
    }
  };
  const alignOf = (col) => (col.key === 'name' || col.key === 'site' || col.key === 'note' ? 'left' : col.key === 'von' || col.key === 'bis' ? 'center' : 'right');

  // Höhe eines Tagesblocks: so hoch wie die Namen oder die Notiz.
  const blockHeight = (persons, noteLines) => Math.max(persons.length * P_LINE, noteLines.length * N_LINE, P_LINE) + 2 * PAD;
  // Einen Tag zeichnen. Datum, erste Arbeitskraft und ihre Zeiten stehen in derselben Zeile.
  // persons/noteLines können leer sein (Fortsetzung auf der nächsten Seite).
  const drawDay = (row, fill, persons, noteLines, zero) => {
    const blockH = blockHeight(persons, noteLines);
    drawRow(y, blockH, fill, (col) => {
      if (col.key === 'date') return [{ text: row.label, bold: true, dy: PAD }];
      if (col.key === 'note') {
        return noteLines.map((t, i) => ({ text: t, size: F_NOTE, dy: PAD + i * N_LINE }));
      }
      if (zero) {
        if (col.key === 'netto') return [{ text: fmtH(0), align: 'right', dy: PAD }];
        if (col.key === 'amount') return [{ text: fmtEur(0), align: 'right', dy: PAD }];
        return [];
      }
      return persons.map((p, i) => ({ text: valueText(col, p), align: alignOf(col), fit: col.key === 'name' || col.key === 'site', dy: PAD + i * P_LINE }));
    });
    y += blockH;
  };

  for (const row of model.rows.flatMap((r) => (r.blocks ? r.blocks.map((b) => ({ ...r, ...b })) : [r]))) {
    const fill = o.weekend_color && row.weekday >= 5 ? '#F9D6DC' : '#FFFFFF';
    setFont(false, F_NOTE);
    const noteLines = noteCol && row.note ? wrapText(doc, row.note, noteCol.w - 2 * PAD - 1) : [];
    const zero = row.persons.length === 0;
    const need = blockHeight(row.persons, noteLines);
    if (y + need <= limit) {
      drawDay(row, fill, row.persons, noteLines, zero);
      continue;
    }
    const bodyH = limit - (36 + HEAD_H);
    if (need <= bodyH) {
      newPage();
      drawDay(row, fill, row.persons, noteLines, zero);
      continue;
    }
    // Der Block ist länger als eine ganze Seite: die Notiz wird auf mehrere Seiten verteilt, das Datum wiederholt sich.
    const personsH = Math.max(row.persons.length, 1) * P_LINE;
    let rest = noteLines;
    let first = true;
    while (true) {
      let avail = limit - y - 2 * PAD;
      const minLines = first ? Math.ceil(personsH / N_LINE) + 1 : 2;
      if (avail < minLines * N_LINE) {
        newPage();
        avail = limit - y - 2 * PAD;
      }
      const take = Math.max(1, Math.floor(avail / N_LINE));
      drawDay(row, fill, first ? row.persons : [], rest.slice(0, take), first && zero);
      rest = rest.slice(take);
      if (!rest.length) break;
      first = false;
      newPage();
    }
  }

  // --- Gesamtsumme ---
  if (o.totals) {
    const h = P_LINE + 2 * PAD;
    if (y + h > limit) newPage();
    drawRow(y, h, '#FFFFFF', (col) => {
      if (col === dateCol) return [];
      if (col.key === 'netto') return [{ text: fmtH(model.totals.netto), bold: true, align: 'right', dy: PAD }];
      if (col.key === 'amount') return [{ text: fmtEur(model.totals.betrag), bold: true, align: 'right', dy: PAD }];
      return [];
    });
    // „Gesamtsumme“ steht über Datum und Arbeitskraft (und Baustelle) hinweg.
    const siteCol = cols.find((col) => col.key === 'site');
    const labelW = dateCol.w + (nameCol?.w ?? 0) + (siteCol?.w ?? 0);
    cell({ x: left, w: labelW }, y, h, '#FFFFFF', [{ text: 'Gesamtsumme', bold: true, dy: PAD }]);
    y += h;
  }

  // --- Anfahrten (Fahrzeit und Kilometer, hin und zurück) ---
  if (hasTravelPage(model)) {
    const t = model.travel;
    const tMulti = (model.sites?.length ?? 0) > 1;
    const tcols = [
      { title: 'Datum', w: dateW }, ...(tMulti ? [{ title: 'Baustelle', w: 0, wt: 1.8 }] : []), { title: 'Pers.', w: 0, wt: 0.45 }, { title: 'Fahrzeit je Person', w: 0 }, { title: 'Fahrzeit gesamt', w: 0 }, { title: 'Fahrzeit-Betrag', w: 0 }, { title: 'Kilometer', w: 0 }, { title: 'Km-Betrag', w: 0 },
    ];
    const weightSum = tcols.reduce((a, c) => a + (c.w ? 0 : c.wt ?? 1), 0);
    let tx = left;
    for (const c of tcols) { if (!c.w) c.w = ((contentW - dateW) * (c.wt ?? 1)) / weightSum; c.x = tx; tx += c.w; }
    const rowH = P_LINE + 2 * PAD;
    const mins = (m) => (m < 60 ? `${m} Min.` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} Min.`);
    const kmTxt = (n) => `${numFmt.format(n)} km`;
    if (y + 3 * rowH + 24 > limit) { doc.addPage(); y = 36; }
    y += 14;
    setFont(true, 10);
    // Kurz und mit Umbruch, damit nichts über den Rand läuft.
    doc.text(`Anfahrt hin und zurück: Firma – ${t.destination ?? model.customer.name ?? 'Kunde'}`, left, y, { width: contentW });
    y = doc.y + 2;
    setFont(false, 8);
    doc.fillColor('#444444').text(`Fahrzeit für jede Person${t.rate ? ` (${fmtEur(t.rate)} pro Stunde)` : ''}, Kilometer einmal (ein Fahrzeug), ${fmtEur(t.kmRate)} pro Kilometer.`, left, y, { width: contentW });
    y = doc.y + 2;
    for (const w of t.warnings ?? []) {
      setFont(true, 8);
      doc.fillColor('#B00020').text(w, left, y, { width: contentW });
      y = doc.y + 2;
    }
    y += 2;
    const drawT = (cells, fill, bold, align) => {
      tcols.forEach((c, i) => cell(c, y, rowH, fill, [{ text: cells[i], bold, align: i === 0 || (c.title === 'Baustelle' && align !== 'center') ? 'left' : align, dy: PAD, fit: true }]));
      y += rowH;
    };
    drawT(tcols.map((c) => c.title), '#DCDCDC', true, 'center');
    for (const d of t.days) {
      if (y + rowH > limit) { doc.addPage(); y = 36; drawT(tcols.map((c) => c.title), '#DCDCDC', true, 'center'); }
      drawT([d.label, ...(tMulti ? [d.site ?? ''] : []), String(d.persons), mins(d.minutes), mins(d.minutes * d.persons), fmtEur(d.timeAmount), kmTxt(d.km), fmtEur(d.kmAmount)], o.weekend_color && d.weekday >= 5 ? '#F9D6DC' : '#FFFFFF', false, 'right');
    }
    if (y + 2 * rowH > limit) { doc.addPage(); y = 36; }
    drawT(['Anfahrt gesamt', ...(tMulti ? [''] : []), '', '', mins(t.totals.personMinutes), fmtEur(t.totals.timeAmount), kmTxt(t.totals.km), fmtEur(t.totals.kmAmount)], '#FFFFFF', true, 'right');
    // Gesamtsumme mit Anfahrt
    const grand = Math.round((model.totals.betrag + t.totals.timeAmount + t.totals.kmAmount) * 100) / 100;
    const gw = tcols[tcols.length - 2].w + tcols[tcols.length - 1].w;
    cell({ x: left, w: contentW - gw }, y, rowH, '#FFFFFF', [{ text: 'Gesamtsumme mit Anfahrt (netto)', bold: true, dy: PAD }]);
    cell({ x: left + contentW - gw, w: gw }, y, rowH, '#FFFFFF', [{ text: fmtEur(grand), bold: true, align: 'right', dy: PAD }]);
    y += rowH;
  }

  // --- Hinweis netto ---
  if (o.totals || hasTravelPage(model)) {
    if (y + 26 > limit) { doc.addPage(); y = 36; }
    setFont(false, 8);
    doc.fillColor('#444444').text('Alle Beträge netto, zuzüglich gesetzlicher Umsatzsteuer.', left, y + 8, { lineBreak: false });
    y += 22;
  }

  // --- Seitenzahlen ---
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    setFont(false, 8);
    doc.fillColor('#666666').text(`Seite ${i + 1} von ${range.count}`, left, pageH - 30, { width: contentW, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}
