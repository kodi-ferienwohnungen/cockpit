{
const SUPABASE_URL = "https://fimdmqdkkvgoteeukfsk.supabase.co";
const SUPABASE_KEY = "sb_publishable_DE8u5Zt0fM-RtrTr8GgO-Q_o9-KOdvo"; // öffentlicher Schlüssel, darf im Code stehen
const API = SUPABASE_URL + "/functions/v1/cockpit";
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const D0 = new Date(); D0.setHours(0, 0, 0, 0);
const parse = (s) => { const [y, m, d] = String(s).slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); };
const diff = (s) => Math.round((parse(s) - D0) / 864e5);
const day = (n) => { const d = new Date(D0); d.setDate(d.getDate() + n); return d; };
const fmt = (d, o) => d.toLocaleDateString("de-DE", o);
const fmtS = (s) => fmt(parse(s), { weekday: "short", day: "numeric", month: "numeric" });
const eur = (n) => Number(n || 0).toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const short = (n) => String(n || "").split("/").pop().trim();
const CH = { air: "Airbnb", bkg: "Booking.com", dir: "Direkt / andere", blk: "Gesperrt" };
const chan = (b) => b["is-blocked-booking"] ? "blk" : /airbnb/i.test(b.channel?.name) ? "air" : /booking/i.test(b.channel?.name) ? "bkg" : "dir";
const nights = (b) => diff(b.departure) - diff(b.arrival);

let data = null, role = null, off = -2, cur = null;

// ---------- Anmeldung ----------
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("email").value.trim();
  $("login-msg").textContent = "Sende Code …";
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname } });
  if (error) { $("login-msg").textContent = /rate|limit|security/i.test(error.message) ? "Gerade wurden zu viele Mails verschickt. Bitte in ein paar Minuten nochmal versuchen. Hast du schon einen Code bekommen, kannst du ihn direkt eingeben." : "Das hat nicht geklappt: " + error.message; }
  else $("login-msg").textContent = "Mail ist unterwegs. Gib den Code hier ein oder tippe auf den Link in der Mail (auch im Spam-Ordner schauen).";
  try { localStorage.setItem("kodi-email", email); } catch {}
  $("login-form").hidden = true; $("code-form").hidden = false; $("code").value = ""; $("code").focus();
});
$("code-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("email").value.trim(), token = $("code").value.replace(/\D/g, "");
  $("login-msg").textContent = "Prüfe Code …";
  const { error } = await sb.auth.verifyOtp({ email, token, type: "email" });
  $("login-msg").textContent = error ? "Der Code passt nicht oder ist abgelaufen. Bitte nochmal prüfen oder einen neuen anfordern." : "";
});
$("code-back").addEventListener("click", () => { $("code-form").hidden = true; $("login-form").hidden = false; $("login-msg").textContent = ""; });
try { const em = localStorage.getItem("kodi-email"); if (em) $("email").value = em; } catch {}
$("logout").addEventListener("click", async () => { try { localStorage.removeItem("kodi-cache"); } catch {} await sb.auth.signOut(); location.hash = ""; location.reload(); });

async function api(params = "", opts = {}) {
  const { data: { session } } = await sb.auth.getSession();
  const r = await fetch(API + params, { ...opts, headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json", apikey: SUPABASE_KEY } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Fehler " + r.status);
  return j;
}

async function load() {
  $("loading").hidden = false; $("error").hidden = true;
  try {
    data = await api("?action=overview");
    role = data.role;
    try { localStorage.setItem("kodi-cache", JSON.stringify(data)); } catch {}
    render();
    loadEvents();
  } catch (e) {
    $("error").textContent = e.message === "Kein Zugriff"
      ? "Du bist angemeldet, hast aber noch keine Freigabe. Sag Daniel Bescheid, dann wird dein Zugang freigeschaltet."
      : "Daten konnten nicht geladen werden: " + e.message;
    $("error").hidden = false;
  } finally { $("loading").hidden = true; }
}
document.querySelectorAll("[data-reload]").forEach((b) => b.addEventListener("click", load));

// ---------- Navigation ----------
function views() { return role === "cleaning" ? ["reinigung"] : ["heute", "kalender", "posteingang", "reinigung", "umsatz"]; }
function show() {
  const vs = views(), h = location.hash.slice(1), v = vs.includes(h) ? h : vs[0];
  document.querySelectorAll(".view").forEach((s) => s.classList.toggle("on", s.id === "v-" + v));
  document.querySelectorAll("nav a").forEach((a) => { a.classList.toggle("on", a.dataset.v === v); a.hidden = !vs.includes(a.dataset.v); });
}
addEventListener("hashchange", show);

// ---------- Darstellung ----------
function render() {
  show();
  renderPlan();
  if (role !== "owner") return;
  const B = data.bookings.filter((b) => b.type !== "cancellation");
  const real = B.filter((b) => !b["is-blocked-booking"]);
  const flats = data.apartments;

  // Heute
  const arr = real.filter((b) => diff(b.arrival) === 0), dep = real.filter((b) => diff(b.departure) === 0);
  const occ = flats.filter((f) => real.some((b) => b.apartment?.id === f.id && diff(b.arrival) <= 0 && diff(b.departure) > 0)).length;
  const since = Date.now() - 864e5, unread = (data.threads?.threads ?? []).filter((t) => new Date(String(t.latest_message?.created_at || "").replace(" ", "T")) > since).length;
  $("hello").textContent = "Heute, " + fmt(D0, { weekday: "long", day: "numeric", month: "long" });
  $("today-sub").textContent = `${arr.length} Anreisen, ${dep.length} Abreisen`;
  $("kpis").innerHTML = [[unread, "Unterhaltungen mit neuen Nachrichten (24 Std.)", unread > 0], [occ + " / " + flats.length, "Wohnungen belegt"], [arr.length, "Anreisen heute"], [dep.length, "Abreisen heute"]]
    .map((k) => `<div class="kpi${k[2] ? " hot" : ""}"><b>${esc(k[0])}</b><span>${esc(k[1])}</span></div>`).join("");
  const row = (b, k, t) => `<div class="row"><i class="dot ${chan(b)}"></i><div class="t">${esc(b["guest-name"])}<small>${esc(short(b.apartment?.name))} · ${esc(b.channel?.name)} · ${nights(b)} Nächte · ${(b.adults || 0) + (b.children || 0)} Pers.</small></div><span class="tag ${k}">${esc(t)}</span></div>`;
  $("moves").innerHTML = [...dep.map((b) => row(b, "out", "Abreise " + (b["check-out"] || ""))), ...arr.map((b) => row(b, "in", "Anreise " + (b["check-in"] || "")))].join("") || '<p class="empty">Heute keine An- oder Abreisen.</p>';
  const nx = real.filter((b) => diff(b.arrival) > 0).sort((a, b) => a.arrival.localeCompare(b.arrival)).slice(0, 6);
  $("next").innerHTML = nx.map((b) => row(b, "in", fmtS(b.arrival))).join("") || '<p class="empty">Keine kommenden Anreisen.</p>';

  // Kalender
  cal(B, flats);

  // Posteingang
  $("unread").textContent = unread || ""; $("unread").style.display = unread ? "" : "none";
  const th = (data.threads?.threads ?? []).slice().sort((a, b) => String(b.latest_message?.created_at || "").localeCompare(String(a.latest_message?.created_at || "")));
  const when = (t) => { const d = new Date(String(t.latest_message?.created_at || "").replace(" ", "T")); if (isNaN(d)) return ""; return diff(d.toISOString().slice(0, 10)) === 0 && d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("de-DE", { day: "numeric", month: "numeric" }); };
  $("threads").innerHTML = th.map((t) => {
    const b = B.find((x) => x.id === t.booking?.id);
    return `<button type="button" class="th${t.booking?.id === cur ? " on" : ""}" data-id="${esc(t.booking?.id)}"><b><i class="dot ${b ? chan(b) : "dir"}"></i>${esc(t.booking?.guest_name)}<span class="tm">${esc(when(t))}</span></b><small>${esc(short(t.apartment?.name))} · ${esc(t.latest_message?.text_content)}</small></button>`;
  }).join("") || '<p class="empty" style="padding:16px">Keine Unterhaltungen.</p>';

  // Umsatz: Buchungen mit Abreise im laufenden Monat
  const m = D0.getMonth(), y = D0.getFullYear();
  $("rev-title").textContent = "Umsatz " + fmt(D0, { month: "long", year: "numeric" });
  const inM = real.filter((b) => { const d = parse(b.departure); return d.getMonth() === m && d.getFullYear() === y; });
  const rev = flats.map((f) => { const r = { air: 0, bkg: 0, dir: 0 }; inM.filter((b) => b.apartment?.id === f.id).forEach((b) => r[chan(b)] += Number(b.price) || 0); return [short(f.name), r]; });
  const sum = (r) => r.air + r.bkg + r.dir, tot = rev.reduce((s, [, r]) => s + sum(r), 0), max = Math.max(1, ...rev.map(([, r]) => sum(r)));
  const by = (k) => rev.reduce((s, [, r]) => s + r[k], 0);
  $("rev-kpis").innerHTML = [[eur(tot), "Umsatz gesamt", 1], [eur(by("air")), "über Airbnb"], [eur(by("bkg")), "über Booking.com"], [eur(by("dir")), "direkt / andere"]]
    .map((k) => `<div class="kpi${k[2] ? " hot" : ""}"><b>${esc(k[0])}</b><span>${esc(k[1])}</span></div>`).join("");
  $("rev").innerHTML = rev.map(([f, r]) => `<div class="br"><span>${esc(f)}</span><div class="track">${["air", "bkg", "dir"].map((k) => `<i class="${k}" style="width:${(r[k] / max) * 100}%" title="${esc(CH[k] + ": " + eur(r[k]))}"></i>`).join("")}</div><b>${esc(eur(sum(r)))}</b></div>`).join("");
}

function cal(B, flats) {
  B = B || data.bookings.filter((b) => b.type !== "cancellation"); flats = flats || data.apartments;
  const N = 14, days = [...Array(N)].map((_, i) => day(off + i));
  let h = '<tr><th class="name">Wohnung</th>' + days.map((d, i) => `<th class="${off + i === 0 ? "today" : ""}">${fmt(d, { weekday: "short" })}<br>${d.getDate()}.</th>`).join("") + "</tr>";
  h += flats.map((f) => {
    const mine = B.filter((b) => b.apartment?.id === f.id);
    const cells = days.map((d, i) => {
      const n = off + i;
      const b = mine.find((b) => diff(b.arrival) === n || (i === 0 && diff(b.arrival) < n && diff(b.departure) > n));
      if (!b) return "<td></td>";
      const a = diff(b.arrival), len = diff(b.departure) - Math.max(a, off), left = a < off ? 0 : 50, w = len * 100 + (a < off ? 50 : 0);
      const tip = `${b["guest-name"] || "Gesperrt"} · ${b.channel?.name || ""} · ${fmtS(b.arrival)} bis ${fmtS(b.departure)}`;
      return `<td><span class="bar ${chan(b)}" style="left:${left}%;width:calc(${Math.min(w, (N - i) * 100 - left)}% - 4px)" title="${esc(tip)}">${esc(b["is-blocked-booking"] ? "Gesperrt" : b["guest-name"])}</span></td>`;
    }).join("");
    return `<tr><td class="name">${esc(short(f.name))}</td>${cells}</tr>`;
  }).join("");
  $("cal").innerHTML = h;
}
$("prev").addEventListener("click", () => { off -= 7; cal(); });
$("next-wk").addEventListener("click", () => { off += 7; cal(); });
$("now").addEventListener("click", () => { off = -2; cal(); });

function renderPlan() {
  const p = data.cleaning ?? [];
  let last = "";
  $("plan").innerHTML = p.map((c) => {
    const head = c.date !== last ? `<h3 style="margin:18px 0 4px">${esc(fmt(parse(c.date), { weekday: "long", day: "numeric", month: "long" }))}</h3>` : "";
    last = c.date;
    const nxt = c.nextArrival ? (c.sameDay ? `Neue Gäste heute ab ${c.nextCheckin}` : `Nächste Anreise ${fmtS(c.nextArrival)}`) + ` · ${c.nextGuests} Pers.` : "Danach keine Buchung";
    return `${head}<label class="row"><input type="checkbox" class="chk" id="clean-${esc(c.id)}"><div class="t">${esc(short(c.apartment))}<small>Abreise bis ${esc(c.checkout)} · ${esc(nxt)}</small></div>${c.sameDay ? '<span class="tag same">Eilig</span>' : ""}</label>`;
  }).join("") || '<p class="empty">Keine Reinigungen geplant.</p>';
  // Abgehakte Reinigungen merken (nur auf diesem Gerät)
  let done = {}; try { done = JSON.parse(localStorage.getItem("kodi-clean") || "{}"); } catch {}
  document.querySelectorAll("#plan .chk").forEach((c) => { c.checked = !!done[c.id]; c.addEventListener("change", () => { done[c.id] = c.checked; try { localStorage.setItem("kodi-clean", JSON.stringify(done)); } catch {} }); });
}

// ---------- Nachrichten ----------
$("threads").addEventListener("click", async (e) => {
  const b = e.target.closest(".th"); if (!b) return;
  cur = Number(b.dataset.id);
  document.querySelectorAll(".th").forEach((x) => x.classList.toggle("on", x === b));
  const t = data.threads.threads.find((x) => x.booking?.id === cur);
  document.querySelector(".inbox").classList.add("open"); scrollTo(0, 0);
  $("conv").innerHTML = `<header><button type="button" class="btn back" id="back">← Alle Unterhaltungen</button><h3>${esc(t?.booking?.guest_name)}</h3><small>${esc(short(t?.apartment?.name))}</small></header><div class="msgs" id="msgs"><p class="empty">Lade Nachrichten …</p></div>
  <div class="ai"><label for="reply">Antwort schreiben</label><textarea id="reply"></textarea><div class="tools"><button type="button" class="btn" id="suggest">KI-Vorschlag</button><button type="button" class="btn pri" id="send">Senden</button></div><p class="msg" id="send-msg"></p></div>`;
  try {
    const m = await api("?action=messages&onlyRelatedToGuest=false&booking=" + cur);
    const list = (m.messages ?? []).slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    $("msgs").innerHTML = list.map((x) => `<div class="m ${x.type === 2 ? "me" : ""}">${esc(x.message)}<small>${esc(x.type === 2 ? "Du" : "Gast")} · ${esc(String(x.createdAt || "").slice(0, 16))}</small></div>`).join("") || '<p class="empty">Noch keine Nachrichten.</p>';
    $("msgs").scrollTop = 1e9;
    if (matchMedia("(max-width:860px)").matches) $("reply").scrollIntoView({ block: "end" });
  } catch (err) { $("msgs").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
});
$("conv").addEventListener("click", async (e) => {
  if (e.target.id === "back") { document.querySelector(".inbox").classList.remove("open"); return; }
  if (e.target.id === "suggest") {
    e.target.disabled = true; $("send-msg").textContent = "KI schreibt einen Vorschlag …";
    try {
      const r = await api("?action=suggest", { method: "POST", body: JSON.stringify({ booking: cur }) });
      $("reply").value = r.reply || ""; $("send-msg").textContent = "Vorschlag eingefügt. Bitte prüfen und dann senden.";
    } catch (err) { $("send-msg").textContent = err.message; }
    e.target.disabled = false; return;
  }
  if (e.target.id !== "send") return;
  const text = $("reply").value.trim(); if (!text) return;
  e.target.disabled = true; $("send-msg").textContent = "Sende …";
  try {
    await api("?action=send", { method: "POST", body: JSON.stringify({ booking: cur, text }) });
    $("msgs").insertAdjacentHTML("beforeend", `<div class="m me">${esc(text)}<small>gerade gesendet</small></div>`);
    $("reply").value = ""; $("send-msg").textContent = "Gesendet.";
  } catch (err) { $("send-msg").textContent = "Nicht gesendet: " + err.message; }
  e.target.disabled = false;
});

// ---------- Anfragen und Meldungen ----------
const KIND = { new: ["new", "Neue Buchung"], cancel: ["cx", "Storniert"], update: ["new", "Buchung geändert"], time_request: ["req", "Zeit-Anfrage"] };
async function loadEvents() {
  try {
    const r = await api("?action=events");
    const ev = (r.events ?? []).filter((x) => x.kind === "time_request" || !x.departure || diff(x.departure) >= -1);
    $("events").innerHTML = ev.map((x) => {
      const [k, label] = KIND[x.kind] || ["new", x.kind];
      const when = new Date(x.created_at).toLocaleString("de-DE", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
      const stay = x.arrival ? `${fmtS(x.arrival)} bis ${fmtS(x.departure)} · ${x.guests ?? "?"} Pers.` : "";
      let body = "";
      if (x.kind === "time_request") {
        const what = x.time_type === "checkout" ? "Check-out" : "Check-in";
        body = `<div class="q">${esc(x.guest_message)}${x.requested_time ? `<br><small>Gewünscht: ${esc(what)} ${esc(x.requested_time)} Uhr</small>` : ""}</div>`;
        if (x.status === "open") body += `<div class="act" data-id="${esc(x.id)}"><label>${esc(what)} um <input type="time" value="${esc((x.requested_time || "").padStart(5, "0"))}"></label><button class="btn pri" type="button" data-ok="1">Passt</button><input type="text" placeholder="Notiz (optional), z. B. erst ab 13 Uhr"><button class="btn" type="button" data-ok="0">Passt nicht</button></div>`;
        else body += `<div><span class="tag ${x.status === "accepted" ? "ok" : "no"}">${x.status === "accepted" ? `Bestätigt: ${esc(what)} ${esc(x.requested_time)} Uhr, in Smoobu eingetragen` : "Abgelehnt"}</span>${x.answer_note ? ` <small>${esc(x.answer_note)}</small>` : ""}</div>`;
      }
      return `<div class="ev"><div class="h"><span class="tag ${k}">${esc(label)}</span><b>${esc(x.apartment)}</b><small>${esc(stay)}</small><small style="margin-left:auto">${esc(when)}</small></div>${body}</div>`;
    }).join("") || '<p class="empty">Keine neuen Meldungen in den letzten drei Wochen.</p>';
  } catch (e) { $("events").innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
$("events").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-ok]"); if (!b) return;
  const box = b.closest(".act"), accept = b.dataset.ok === "1";
  const time = box.querySelector("input[type=time]").value, note = box.querySelector("input[type=text]").value.trim();
  box.querySelectorAll("button").forEach((x) => (x.disabled = true));
  try {
    await api("?action=answer", { method: "POST", body: JSON.stringify({ id: Number(box.dataset.id), accept, time, note }) });
    loadEvents(); load();
  } catch (err) { alertBox(box, err.message); box.querySelectorAll("button").forEach((x) => (x.disabled = false)); }
});
function alertBox(box, m) { let p = box.querySelector(".err"); if (!p) { p = document.createElement("p"); p.className = "err"; box.append(p); } p.textContent = m; }

// ---------- Push-Benachrichtigungen ----------
const VAPID = "BIRsi-ceBHsxWUSUImNka5T4e11QIe6S_l7Ts8MXyBO0ojaHKdxt10CYsAmsj_QoRsHWzRnsKS_zWEo3iJbykn8";
const b64u = (s) => { const p = "=".repeat((4 - (s.length % 4)) % 4), r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(r, (c) => c.charCodeAt(0)); };
async function pushState() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    $("push-card").hidden = false; $("push").hidden = true;
    $("push-msg").textContent = /iPhone|iPad/.test(navigator.userAgent) ? "Auf dem iPhone: unten auf Teilen tippen, dann \"Zum Home-Bildschirm\". Danach das Cockpit vom Home-Bildschirm öffnen und hier Benachrichtigungen aktivieren." : "Dieser Browser kann keine Benachrichtigungen empfangen.";
    return;
  }
  const reg = await navigator.serviceWorker.register("sw.js");
  const sub = await reg.pushManager.getSubscription();
  $("push-card").hidden = !!sub && Notification.permission === "granted";
  if (sub) api("?action=subscribe", { method: "POST", body: JSON.stringify(sub) }).catch(() => {});
}
$("push").addEventListener("click", async () => {
  $("push-msg").textContent = "Einen Moment …";
  try {
    if ((await Notification.requestPermission()) !== "granted") throw new Error("Benachrichtigungen wurden nicht erlaubt. Du kannst das in den Einstellungen des Browsers ändern.");
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(VAPID) }));
    await api("?action=subscribe", { method: "POST", body: JSON.stringify(sub) });
    $("push-msg").textContent = "Aktiviert. Du bekommst ab jetzt Benachrichtigungen auf diesem Gerät.";
    setTimeout(() => ($("push-card").hidden = true), 4000);
  } catch (err) { $("push-msg").textContent = err.message; }
});

// ---------- Start ----------
async function start(session) {
  if (!session) { $("login").hidden = false; $("app").hidden = true; return; }
  $("login").hidden = true; $("app").hidden = false;
  try { const c = JSON.parse(localStorage.getItem("kodi-cache") || "null"); if (c) { data = c; role = c.role; render(); } } catch {}
  load();
  pushState().catch(() => {});
}
let started = false;
sb.auth.onAuthStateChange((ev, session) => { if (ev === "SIGNED_OUT") return start(null); if (session && !started) { started = true; start(session); } });
sb.auth.getSession().then(({ data: { session } }) => { if (!session) start(null); else if (!started) { started = true; start(session); } });
}
