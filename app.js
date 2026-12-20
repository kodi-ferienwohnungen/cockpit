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
const CH = { air: "Airbnb", bkg: "Booking.com", dir: "Eigene Buchung", blk: "Gesperrt" };
const chan = (b) => b["is-blocked-booking"] ? "blk" : /airbnb/i.test(b.channel?.name) ? "air" : /booking/i.test(b.channel?.name) ? "bkg" : "dir";
const nights = (b) => diff(b.departure) - diff(b.arrival);

let data = null, role = null, off = -14, cur = null, rates = {}, team = [];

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
    loadTeam();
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
  // Reihenfolge nach Nummer im Namen: No 1 la forêt, No 2 le soleil, No 3 la barrèt
  const num = (f) => Number((String(f.name).match(/(\d+)\s*$/) || [])[1] || 99);
  const flats = data.apartments.sort((a, b) => num(a) - num(b));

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
  const when = (t) => { const d = new Date(String(t.latest_message?.created_at || "").replace(" ", "T")); if (isNaN(d)) return ""; return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("de-DE", { day: "numeric", month: "numeric" }); };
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
  const N = 195, days = [...Array(N)].map((_, i) => day(off + i));
  const box = document.querySelector(".cal"), keep = box.scrollLeft, first = !$("cal").rows.length;
  let h = `<colgroup><col class="cn">${days.map(() => "<col>").join("")}</colgroup>`;
  h += '<tr><th class="name">Wohnung</th>' + days.map((d, i) => `<th class="${off + i === 0 ? "today" : ""}${d.getDate() === 1 ? " m1" : ""}">${d.getDate() === 1 || i === 0 ? `<em>${esc(fmt(d, { month: "short" }))}</em>` : ""}${fmt(d, { weekday: "short" })}<br>${d.getDate()}.</th>`).join("") + "</tr>";
  h += flats.map((f) => {
    const mine = B.filter((b) => b.apartment?.id === f.id);
    const cells = days.map((d, i) => {
      const n = off + i;
      const b = mine.find((b) => diff(b.arrival) === n || (i === 0 && diff(b.arrival) < n && diff(b.departure) > n));
      if (!b) return `<td class="free-cell" data-f="${esc(f.id)}" data-n="${n}"></td>`;
      const a = diff(b.arrival), len = diff(b.departure) - Math.max(a, off), left = a < off ? 0 : 50, w = len * 100 + (a < off ? 50 : 0);
      const tip = `${b["guest-name"] || "Gesperrt"} · ${b.channel?.name || ""} · ${fmtS(b.arrival)} bis ${fmtS(b.departure)}`;
      return `<td><span class="bar ${chan(b)}" data-b="${esc(b.id)}" role="button" tabindex="0" style="left:${left}%;width:calc(${Math.min(w, (N - i) * 100 - left)}% - 4px)" title="${esc(tip)}">${esc(b["is-blocked-booking"] ? "Gesperrt" : b["guest-name"])}</span></td>`;
    }).join("");
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const prices = days.map((d) => {
      const r = rates[f.id]?.[iso(d)], free = r && r.available > 0;
      return `<td class="pr${free ? " free" : ""}"><button type="button" class="pb${sel.has(f.id + "|" + iso(d)) ? " sel" : ""}" data-f="${esc(f.id)}" data-d="${iso(d)}" title="Antippen zum Auswählen">${r?.price != null ? esc(Math.round(r.price)) + " €" : "–"}${r?.min_length_of_stay > 1 ? `<small>ab ${esc(r.min_length_of_stay)} N.</small>` : ""}</button></td>`;
    }).join("");
    return `<tr><td class="name">${esc(short(f.name))}</td>${cells}</tr><tr class="prow"><td class="name"><small>Preis/Nacht</small></td>${prices}</tr>`;
  }).join("");
  $("cal").innerHTML = h;
  box.scrollLeft = first ? colX(-2) : keep;
  loadRates(days, flats);
}
let ratesKey = "";
async function loadRates(days, flats) {
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const key = iso(days[0]) + "|" + iso(days[days.length - 1]);
  if (key === ratesKey) return; ratesKey = key;
  try {
    const r = await api(`?action=rates&from=${iso(days[0])}&to=${iso(days[days.length - 1])}&apartments=${flats.map((f) => f.id).join(",")}`);
    for (const [id, v] of Object.entries(r.rates || {})) rates[id] = { ...(rates[id] || {}), ...v };
    if (ratesKey === key) cal();
  } catch (e) { ratesKey = ""; }
}

// Buchung im Kalender antippen
$("cal").addEventListener("click", (e) => {
  const bar = e.target.closest(".bar[data-b]"); if (bar) return showBooking(Number(bar.dataset.b));
  const pb = e.target.closest(".pb"); if (pb) return toggleSel(pb);
  const fc = e.target.closest(".free-cell"); if (fc) { const d = day(Number(fc.dataset.n)); return showNew(Number(fc.dataset.f), isoD(d)); }
});
$("cal").addEventListener("keydown", (e) => { const bar = e.target.closest(".bar[data-b]"); if (bar && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); showBooking(Number(bar.dataset.b)); } });
function showBooking(id) {
  const b = data.bookings.find((x) => x.id === id); if (!b) return;
  const blk = b["is-blocked-booking"], tel = String(b.phone || "").replace(/[^\d+]/g, "");
  const line = (k, v) => v || v === 0 ? `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>` : "";
  $("dlg-body").innerHTML = `<h2>${esc(blk ? "Gesperrt" : b["guest-name"])}</h2><p class="sub">${esc(short(b.apartment?.name))} · ${esc(b.channel?.name || "")}</p>
    ${line("Anreise", fmtS(b.arrival) + (b["check-in"] ? ", ab " + b["check-in"] : ""))}${line("Abreise", fmtS(b.departure) + (b["check-out"] ? ", bis " + b["check-out"] : ""))}
    ${line("Nächte", nights(b))}${blk ? "" : line("Gäste", `${b.adults || 0} Erwachsene${b.children ? ", " + b.children + " Kinder" : ""}`)}
    ${blk ? "" : line("Preis", b.price ? eur(b.price) + (b["price-paid"] === "Yes" ? " (bezahlt)" : "") : "")}${line("Telefon", b.phone)}${line("E-Mail", b.email)}${line("Buchungsnr.", b["reference-id"] || b.id)}
    ${b.notice ? `<div class="note">${esc(b.notice)}</div>` : ""}
    <div class="dlg-act">${tel ? `<a class="btn pri" href="tel:${esc(tel)}">Anrufen</a>` : ""}${blk ? "" : `<button type="button" class="btn pri" id="dlg-chat">Chat öffnen</button>`}${b.email && !/guest\.(airbnb|booking)/.test(b.email) ? `<a class="btn" href="mailto:${esc(b.email)}">E-Mail</a>` : ""}<button type="button" class="btn" data-close>Schließen</button></div>
    ${chan(b) === "dir" || blk ? `<div class="danger"><button type="button" class="btn" id="dlg-cancel">${blk ? "Sperre aufheben" : "Buchung stornieren"}</button><p class="msg" id="dlg-msg"></p></div>` : ""}`;
  const x = $("dlg-body").querySelector("#dlg-cancel");
  if (x) x.addEventListener("click", async () => {
    if (!x.dataset.sure) { x.dataset.sure = "1"; x.textContent = blk ? "Wirklich aufheben? Nochmal tippen" : "Wirklich stornieren? Nochmal tippen"; x.classList.add("warn"); return; }
    x.disabled = true; $("dlg-msg").textContent = "Wird in Smoobu storniert …";
    try { await api("?action=cancel", { method: "POST", body: JSON.stringify({ id: b.id }) }); $("dlg").close(); await load(); }
    catch (err) { $("dlg-msg").textContent = err.message; x.disabled = false; }
  });
  const c = $("dlg-body").querySelector("#dlg-chat");
  if (c) c.addEventListener("click", () => { $("dlg").close(); location.hash = "posteingang"; openConv(b.id, b["guest-name"], b.apartment?.name); });
  $("dlg").showModal();
}
// Eigene Buchung oder Sperre eintragen
const isoD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function showNew(fid, date) {
  const flats = data.apartments, start = date || isoD(D0), end = isoD(new Date(parse(start).getTime() + 2 * 864e5));
  $("dlg-body").innerHTML = `<h2>Eintragen</h2><p class="sub">Eigene Buchungen erscheinen gelb, Sperren grau. Beides blockiert die Wohnung automatisch auch bei Airbnb und Booking.com.</p>
    <form id="new-form" class="pf">
      <div class="seg"><label><input type="radio" name="kind" value="own" checked> Eigene Buchung</label><label><input type="radio" name="kind" value="block"> Nur sperren</label></div>
      <label>Wohnung <select id="nf-apt">${flats.map((f) => `<option value="${esc(f.id)}"${f.id === fid ? " selected" : ""}>${esc(short(f.name))}</option>`).join("")}</select></label>
      <div class="two"><label>Anreise <input type="date" id="nf-from" value="${esc(start)}" required></label><label>Abreise <input type="date" id="nf-to" value="${esc(end)}" required></label></div>
      <div class="own">
        <div class="two"><label>Vorname <input type="text" id="nf-first" autocomplete="off"></label><label>Nachname <input type="text" id="nf-last" autocomplete="off"></label></div>
        <div class="two"><label>Erwachsene <input type="number" id="nf-ad" min="1" max="20" value="2"></label><label>Kinder <input type="number" id="nf-ch" min="0" max="20" value="0"></label></div>
        <div class="two"><label>Preis gesamt (€) <input type="number" id="nf-price" min="0" step="1"></label><label class="chkl"><input type="checkbox" id="nf-paid"> schon bezahlt</label></div>
        <div class="two"><label>Telefon <input type="tel" id="nf-phone"></label><label>E-Mail <input type="email" id="nf-mail"></label></div>
      </div>
      <label>Notiz <textarea id="nf-note" rows="3" placeholder="z. B. Freunde, Schlüssel liegt bereit"></textarea></label>
      <div class="dlg-act"><button class="btn pri" type="submit">Eintragen</button><button type="button" class="btn" data-close>Abbrechen</button></div>
      <p class="msg" id="nf-msg"></p>
    </form>`;
  const form = $("new-form"), own = form.querySelector(".own");
  form.addEventListener("change", () => { own.hidden = form.kind.value === "block"; });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const block = form.kind.value === "block", from = $("nf-from").value, to = $("nf-to").value;
    if (to <= from) { $("nf-msg").textContent = "Die Abreise muss nach der Anreise liegen."; return; }
    if (!block && !$("nf-last").value.trim() && !$("nf-first").value.trim()) { $("nf-msg").textContent = "Bitte einen Namen eintragen."; return; }
    const apt = Number($("nf-apt").value);
    const clash = data.bookings.some((b) => b.type !== "cancellation" && b.apartment?.id === apt && b.arrival < to && b.departure > from);
    if (clash) { $("nf-msg").textContent = "In diesem Zeitraum ist die Wohnung schon belegt."; return; }
    const btn = form.querySelector("button[type=submit]"); btn.disabled = true; $("nf-msg").textContent = "Wird in Smoobu eingetragen …";
    try {
      await api("?action=book", { method: "POST", body: JSON.stringify({
        kind: block ? "block" : "own", apartmentId: apt, arrival: from, departure: to,
        firstName: $("nf-first").value, lastName: $("nf-last").value || (block ? "" : $("nf-first").value),
        adults: Number($("nf-ad").value) || 0, children: Number($("nf-ch").value) || 0, price: Number($("nf-price").value) || 0, paid: $("nf-paid").checked,
        phone: $("nf-phone").value, email: $("nf-mail").value, notice: $("nf-note").value,
      }) });
      $("dlg").close(); await load();
    } catch (err) { $("nf-msg").textContent = "Nicht eingetragen: " + err.message; btn.disabled = false; }
  });
  $("dlg").showModal();
}
$("new-booking").addEventListener("click", () => showNew(data.apartments[0]?.id, null));

// Preise auswählen (mehrere Tage, auch über Wohnungen hinweg)
const sel = new Set();
function toggleSel(pb) {
  const k = pb.dataset.f + "|" + pb.dataset.d;
  if (sel.has(k)) sel.delete(k); else sel.add(k);
  pb.classList.toggle("sel", sel.has(k));
  selBar();
}
function selBar() {
  $("selbar").hidden = !sel.size;
  $("sel-n").textContent = sel.size === 1 ? "1 Tag ausgewählt" : sel.size + " Tage ausgewählt";
}
$("sel-clear").addEventListener("click", () => { sel.clear(); document.querySelectorAll(".pb.sel").forEach((x) => x.classList.remove("sel")); selBar(); });
$("sel-edit").addEventListener("click", () => showPrice());

// Preis ändern für die ausgewählten Tage
function showPrice() {
  const items = [...sel].map((k) => { const [f, d] = k.split("|"); return { f: Number(f), d }; }).sort((a, b) => a.d.localeCompare(b.d));
  const flatsSel = [...new Set(items.map((x) => x.f))], names = flatsSel.map((id) => short(data.apartments.find((a) => a.id === id)?.name)).join(", ");
  const prices = [...new Set(items.map((x) => rates[x.f]?.[x.d]?.price).filter((x) => x != null))];
  const fid = flatsSel[0], date = items[0]?.d, r = prices.length === 1 ? { price: prices[0] } : {};
  const range = items.length === 1 ? fmtS(date) : `${items.length} Tage, ${fmtS(items[0].d)} bis ${fmtS(items[items.length - 1].d)}`;
  $("dlg-body").innerHTML = `<h2>Preis ändern</h2><p class="sub">${esc(names)} · ${esc(range)}</p>
    <form id="price-form" class="pf">
      <label>Preis pro Nacht (€) <input type="number" id="pf-price" min="10" max="5000" step="1" value="${esc(r.price != null ? Math.round(r.price) : "")}" required></label>
      <label>Mindestaufenthalt (Nächte, optional) <input type="number" id="pf-min" min="1" max="30" step="1"></label>
      <label class="chkl"><input type="checkbox" id="pf-all"${flatsSel.length > 1 ? " checked disabled" : ""}> Dieselben Tage auch für alle anderen Wohnungen</label>
      <p class="sub">Der Preis wird in Smoobu gespeichert und von dort an Airbnb und Booking.com weitergegeben.</p>
      <div class="dlg-act"><button class="btn pri" type="submit">Speichern</button><button type="button" class="btn" data-close>Abbrechen</button></div>
      <p class="msg" id="pf-msg"></p>
    </form>`;
  $("pf-price").focus();
  $("price-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const price = Number($("pf-price").value), minStay = $("pf-min").value ? Number($("pf-min").value) : null;
    // je Wohnung die ausgewählten Tage; bei "alle Wohnungen" dieselben Tage überall
    const groups = new Map();
    const allDays = [...new Set(items.map((x) => x.d))];
    if ($("pf-all").checked && flatsSel.length === 1) data.apartments.forEach((a) => groups.set(a.id, allDays));
    else items.forEach((x) => groups.set(x.f, [...(groups.get(x.f) || []), x.d]));
    const btn = e.target.querySelector("button[type=submit]"); btn.disabled = true; $("pf-msg").textContent = "Speichere in Smoobu …";
    try {
      for (const [id, dates] of groups) {
        await api("?action=rates", { method: "POST", body: JSON.stringify({ apartments: [id], dates, price, minStay }) });
        for (const k of dates) { rates[id] = rates[id] || {}; rates[id][k] = { ...(rates[id][k] || {}), price, ...(minStay ? { min_length_of_stay: minStay } : {}) }; }
      }
      sel.clear(); selBar(); $("dlg").close(); cal();
    } catch (err) { $("pf-msg").textContent = "Nicht gespeichert: " + err.message; btn.disabled = false; }
  });
  $("dlg").showModal();
}
$("dlg").addEventListener("click", (e) => { if (e.target.closest("[data-close]") || e.target === $("dlg")) $("dlg").close(); });

// Spalte für Tag n (0 = heute) im scrollbaren Kalender
function colX(n) { const th = $("cal").rows[0]?.cells[n - off + 1], name = $("cal").rows[0]?.cells[0]; return th ? th.offsetLeft - (name?.offsetWidth || 0) : 0; }
const calBox = () => document.querySelector(".cal"), colW = () => $("cal").rows[0]?.cells[1]?.offsetWidth || 60;
$("prev").addEventListener("click", () => calBox().scrollBy({ left: -7 * colW(), behavior: "smooth" }));
$("next-wk").addEventListener("click", () => calBox().scrollBy({ left: 7 * colW(), behavior: "smooth" }));
$("now").addEventListener("click", () => calBox().scrollTo({ left: colX(-2), behavior: "smooth" }));

function renderPlan() {
  const p = data.cleaning ?? [], f = $("plan-filter").value;
  const opts = (sel) => `<option value="">Nicht zugeteilt</option>` + team.map((m) => `<option value="${m.id}"${m.id === sel ? " selected" : ""}>${esc(m.name)}</option>`).join("");
  let last = "";
  $("plan").innerHTML = p.filter((c) => f === "" || String(c.cleanerId ?? 0) === f).map((c) => {
    const head = c.date !== last ? `<h3 style="margin:18px 0 4px">${esc(fmt(parse(c.date), { weekday: "long", day: "numeric", month: "long" }))}</h3>` : "";
    last = c.date;
    const nxt = c.nextArrival ? (c.sameDay ? `Neue Gäste heute ab ${c.nextCheckin}` : `Nächste Anreise ${fmtS(c.nextArrival)}`) + ` · ${c.nextGuests} Pers.` : "Danach keine Buchung";
    const who = team.length ? `<select class="who${c.cleanerId ? "" : " none"}" data-id="${esc(c.id)}" aria-label="Reinigungskraft">${opts(c.cleanerId)}</select>` : "";
    return `${head}<div class="row"><input type="checkbox" class="chk" id="clean-${esc(c.id)}"><div class="t"><label for="clean-${esc(c.id)}">${esc(short(c.apartment))}<small>Abreise bis ${esc(c.checkout)} · ${esc(nxt)}</small></label>${who}</div>${c.sameDay ? '<span class="tag same">Eilig</span>' : ""}</div>`;
  }).join("") || '<p class="empty">Keine Reinigungen in dieser Auswahl.</p>';
  // Abgehakte Reinigungen merken (nur auf diesem Gerät)
  let done = {}; try { done = JSON.parse(localStorage.getItem("kodi-clean") || "{}"); } catch {}
  document.querySelectorAll("#plan .chk").forEach((c) => { c.checked = !!done[c.id]; c.addEventListener("change", () => { done[c.id] = c.checked; try { localStorage.setItem("kodi-clean", JSON.stringify(done)); } catch {} }); });
}
$("plan-filter").addEventListener("change", renderPlan);
$("plan").addEventListener("change", async (e) => {
  const s = e.target.closest("select.who"); if (!s) return;
  const c = data.cleaning.find((x) => String(x.id) === s.dataset.id); if (!c) return;
  const before = c.cleanerId ?? null;
  c.cleanerId = s.value ? Number(s.value) : null;
  s.classList.toggle("none", !s.value); s.disabled = true;
  try { await api("?action=assign", { method: "POST", body: JSON.stringify({ booking_id: c.id, cleaner_id: c.cleanerId, note: c.cleanNote ?? null }) }); }
  catch (err) { c.cleanerId = before; alertMsg("Zuteilung hat nicht geklappt: " + err.message); renderPlan(); }
  finally { s.disabled = false; }
});
function alertMsg(t) { $("team-msg").textContent = t; }

// ---------- Team der Putzfirma ----------

async function loadTeam() {
  try { team = (await api("?action=team")).cleaners ?? []; } catch (e) { $("team").innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  const f = $("plan-filter"), keep = f.value;
  f.innerHTML = `<option value="">Alle anzeigen</option><option value="0">Noch nicht zugeteilt</option>` + team.map((m) => `<option value="${m.id}">Nur ${esc(m.name)}</option>`).join("");
  f.value = [...f.options].some((o) => o.value === keep) ? keep : "";
  const count = (id) => (data?.cleaning ?? []).filter((c) => c.cleanerId === id).length;
  $("team").innerHTML = team.map((m) => `<div class="row"><div class="t">${esc(m.name)}<small>${count(m.id) === 1 ? "1 Reinigung" : count(m.id) + " Reinigungen"} zugeteilt${m.phone ? " · " + esc(m.phone) : ""}</small></div><button type="button" class="btn" data-cal="${m.id}">Kalender-Link</button></div>`).join("") || '<p class="empty">Noch niemand angelegt.</p>';
  renderPlan();
}
$("team-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const b = e.submitter || $("team-form").querySelector("button"); b.disabled = true;
  try { await api("?action=team_add", { method: "POST", body: JSON.stringify({ name: $("tm-name").value, phone: $("tm-phone").value }) }); $("tm-name").value = ""; $("tm-phone").value = ""; alertMsg(""); await loadTeam(); }
  catch (err) { alertMsg(err.message); } finally { b.disabled = false; }
});
$("team").addEventListener("click", (e) => { const b = e.target.closest("[data-cal]"); if (b) showMember(Number(b.dataset.cal)); });
function showMember(id) {
  const m = team.find((x) => x.id === id); if (!m) return;
  const webcal = m.ics.replace(/^https:/, "webcal:");
  const text = `Hallo ${m.name}, hier ist dein Reinigungskalender für die KoDi-Ferienwohnungen. Einmal abonnieren, dann siehst du deine Einsätze immer aktuell im Handy-Kalender:\n${m.ics}`;
  const ph = String(m.phone || "").replace(/[^\d+]/g, "").replace(/^00/, "+").replace(/^0/, "+49").replace(/^\+/, "");
  $("dlg-body").innerHTML = `<h2>${esc(m.name)}</h2><p class="sub">Persönlicher Kalender mit allen Reinigungen, die ${esc(m.name)} zugeteilt sind. Er aktualisiert sich von selbst.</p>
    <div class="dlg-act"><a class="btn pri" target="_blank" rel="noopener" href="https://wa.me/${ph}?text=${encodeURIComponent(text)}">Per WhatsApp schicken</a><button type="button" class="btn" id="cal-copy">Link kopieren</button></div>
    <p class="msg" id="cal-msg"></p>
    <h3>So abonniert ${esc(m.name)} den Kalender</h3>
    <p class="sub"><b>Android / Google Kalender:</b> Am Computer oder im Handy-Browser calendar.google.com öffnen, links bei „Weitere Kalender“ auf + tippen, „Per URL“ wählen und den Link einfügen. Danach erscheint er auch in der Kalender-App auf dem Handy (in den Einstellungen der App ggf. „Synchronisieren“ einschalten).</p>
    <p class="sub"><b>iPhone:</b> <a href="${esc(webcal)}">Diesen Link auf dem iPhone antippen</a> und „Abonnieren“ wählen.</p>
    <div class="danger"><button type="button" class="btn" id="tm-del">${esc(m.name)} entfernen</button><p class="msg" id="tm-msg"></p></div>`;
  $("dlg").showModal();
  $("cal-copy").addEventListener("click", async () => { try { await navigator.clipboard.writeText(m.ics); $("cal-msg").textContent = "Link kopiert."; } catch { $("cal-msg").textContent = m.ics; } });
  const del = $("tm-del"); let armed = false;
  del.addEventListener("click", async () => {
    if (!armed) { armed = true; del.textContent = "Wirklich entfernen? Nochmal tippen"; $("tm-msg").textContent = "Ihre Zuteilungen werden aufgehoben und der Kalender-Link funktioniert nicht mehr."; return; }
    del.disabled = true;
    try { await api("?action=team_remove", { method: "POST", body: JSON.stringify({ id }) }); (data.cleaning ?? []).forEach((c) => { if (c.cleanerId === id) c.cleanerId = null; }); $("dlg").close(); await loadTeam(); }
    catch (err) { $("tm-msg").textContent = err.message; del.disabled = false; }
  });
}

// ---------- Nachrichten ----------
$("threads").addEventListener("click", (e) => {
  const b = e.target.closest(".th"); if (!b) return;
  const id = Number(b.dataset.id), t = data.threads.threads.find((x) => x.booking?.id === id);
  openConv(id, t?.booking?.guest_name, t?.apartment?.name);
});
async function openConv(id, name, apt) {
  cur = id;
  document.querySelectorAll(".th").forEach((x) => x.classList.toggle("on", Number(x.dataset.id) === id));
  document.querySelector(".inbox").classList.add("open"); scrollTo(0, 0);
  $("conv").innerHTML = `<header><button type="button" class="btn back" id="back">← Alle Unterhaltungen</button><h3>${esc(name)}</h3><small>${esc(short(apt))}</small></header><div class="msgs" id="msgs"><p class="empty">Lade Nachrichten …</p></div>
  <div class="ai"><label for="reply">Antwort schreiben</label><textarea id="reply"></textarea><div class="tools"><button type="button" class="btn" id="suggest">KI-Vorschlag</button><button type="button" class="btn pri" id="send">Senden</button></div><p class="msg" id="send-msg"></p></div>`;
  try {
    const m = await api("?action=messages&onlyRelatedToGuest=false&booking=" + cur);
    const list = (m.messages ?? []).slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    $("msgs").innerHTML = list.map((x) => `<div class="m ${x.type === 2 ? "me" : ""}">${esc(x.message)}<small>${esc(x.type === 2 ? "Du" : "Gast")} · ${esc(String(x.createdAt || "").slice(0, 16))}</small></div>`).join("") || '<p class="empty">Noch keine Nachrichten.</p>';
    $("msgs").scrollTop = 1e9;
    if (matchMedia("(max-width:860px)").matches) $("reply").scrollIntoView({ block: "end" });
  } catch (err) { $("msgs").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}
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
