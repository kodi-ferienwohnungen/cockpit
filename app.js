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
const eurS = (n) => Number(n || 0).toLocaleString("de-DE", { style: "currency", currency: "EUR", minimumFractionDigits: Number(n) % 1 ? 2 : 0 });
const eur = (n) => Number(n || 0).toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
// Putzfirma kennt die Wohnungen unter den Straßennamen
const STREET = [[/for[eêè]t/i, "Jürgenohl"], [/soleil/i, "Marktstraße"], [/barr[eèé]t/i, "Schilderstraße"]];
const street = (n) => STREET.find(([r]) => r.test(String(n || "")))?.[1];
const short = (n) => (typeof role !== "undefined" && (role === "cleaning" || role === "cleaner") && street(n)) || String(n || "").split("/").pop().trim();
const CH = { air: "Airbnb", bkg: "Booking.com", dir: "Eigene Buchung", blk: "Gesperrt" };
const chan = (b) => b["is-blocked-booking"] ? "blk" : /airbnb/i.test(b.channel?.name) ? "air" : /direct/i.test(b.channel?.name) ? "dir" : /booking/i.test(b.channel?.name) ? "bkg" : "dir";
const fmtD = (s) => fmt(parse(s), { day: "numeric", month: "numeric" });
const nights = (b) => diff(b.departure) - diff(b.arrival);
const noteOf = (id) => (data?.notes || []).find((n) => Number(n.booking_id) === Number(id))?.note || "";

const PHOTO = [[/for[eêè]t/i, "foret"], [/soleil/i, "soleil"], [/barr[eèé]t/i, "barret"]];
const photo = (n) => { const p = PHOTO.find(([r]) => r.test(String(n || "")))?.[1]; return p ? `info/wohnung-${p}.jpg` : ""; };

let inboxF = "all"; // Filter im Posteingang: all, new, air, bkg, dir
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
    // Rolle für den Service Worker merken (Push-Texte mit Straßennamen für die Putzfirma)
    try { caches.open("kodi-meta").then((c) => c.put("role", new Response(role))); } catch {}
    try { localStorage.setItem("kodi-cache", JSON.stringify(data)); } catch {}
    if (role === "cleaner") team = data.team ?? [];
    render();
    // Einzelne Reinigungskraft (z. B. Bianca): nur eigene Reinigungen, keine Anfragen und kein Team
    if (role === "cleaner") return;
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
function views() { return role === "cleaner" ? ["reinigung"] : role === "cleaning" ? ["reinigung", "kalender"] : ["heute", "kalender", "posteingang", "reinigung", "vorlagen", "umsatz"]; }
function show() {
  const vs = views(), h = location.hash.slice(1), v = vs.includes(h) ? h : vs[0], opened = !$("v-" + v).classList.contains("on");
  document.querySelectorAll(".view").forEach((s) => s.classList.toggle("on", s.id === "v-" + v));
  document.querySelectorAll("nav a, #more-dlg a").forEach((a) => { a.classList.toggle("on", a.dataset.v === v); a.hidden = !vs.includes(a.dataset.v); });
  $("more").classList.toggle("on", v === "vorlagen" || v === "umsatz");
  if (v === "kalender" && opened) calToday(); // erst jetzt ist der Kalender sichtbar und lässt sich scrollen
  if (v === "vorlagen" && role === "owner") loadTpl();
  if (v === "umsatz" && role === "owner") loadRev(revY);
}
addEventListener("hashchange", show);
// Handy: Leiste unten, seltenere Punkte (Vorlagen, Umsatz, Abmelden) unter "Menü"
document.querySelectorAll("nav a, #more-dlg a").forEach((a) => a.addEventListener("click", () => {
  if (a.dataset.v === "posteingang") document.querySelector(".inbox").classList.remove("open");
  $("more-dlg").close(); scrollTo(0, 0);
}));
$("more").addEventListener("click", () => $("more-dlg").showModal());
$("more-out").addEventListener("click", () => $("logout").click());
$("more-dlg").addEventListener("click", (e) => { if (e.target === $("more-dlg") || e.target.id === "more-x") $("more-dlg").close(); });

// ---------- Darstellung ----------
function render() {
  document.body.classList.toggle("is-cleaner", role === "cleaner");
  if (role === "cleaner") { $("rein-title").textContent = `Hallo ${data.me?.name ?? ""}`; $("rein-sub").textContent = "Hier siehst du, wann und wo du putzt und ab welcher Uhrzeit."; }
  show();
  renderPlan();
  if (role !== "owner" && role !== "cleaning") return;
  const B = (data.bookings ?? []).filter((b) => b.type !== "cancellation");
  const real = B.filter((b) => !b["is-blocked-booking"]);
  // Reihenfolge nach Nummer im Namen: No 1 la forêt, No 2 le soleil, No 3 la barrèt
  const num = (f) => Number((String(f.name).match(/(\d+)\s*$/) || [])[1] || 99);
  const flats = (data.apartments ?? []).sort((a, b) => num(a) - num(b));
  // Putzfirma: Belegung mit Namen und Personenzahl (ohne Preise)
  document.body.classList.toggle("is-cleaning", role === "cleaning");
  if (role === "cleaning") { cal(B, flats); loadCodesR(); return; }

  // Heute
  const arr = real.filter((b) => diff(b.arrival) === 0), dep = real.filter((b) => diff(b.departure) === 0);
  const occ = flats.filter((f) => real.some((b) => b.apartment?.id === f.id && diff(b.arrival) <= 0 && diff(b.departure) > 0)).length;
  const unreadSet = new Set((data.unread ?? []).map(Number)), unread = (data.threads?.threads ?? []).filter((t) => unreadSet.has(t.booking?.id)).length;
  $("hello").textContent = "Heute, " + fmt(D0, { weekday: "long", day: "numeric", month: "long" });
  $("today-sub").textContent = `${arr.length} Anreisen, ${dep.length} Abreisen`;
  $("kpis").innerHTML = [[unread, unread === 1 ? "ungelesene Unterhaltung" : "ungelesene Unterhaltungen", unread > 0], [occ + " / " + flats.length, "Wohnungen belegt"], [arr.length, "Anreisen heute"], [dep.length, "Abreisen heute"]]
    .map((k) => `<div class="kpi${k[2] ? " hot" : ""}"><b>${esc(k[0])}</b><span>${esc(k[1])}</span></div>`).join("");
  const row = (b, k, t) => `<div class="row clk" data-b="${esc(b.id)}" role="button" tabindex="0"><i class="dot ${chan(b)}"></i><div class="t">${esc(b["guest-name"])}<small>${esc(short(b.apartment?.name))} · ${esc(b.channel?.name)} · ${nights(b)} Nächte · ${(b.adults || 0) + (b.children || 0)} Pers.</small>${noteOf(b.id) ? `<span class="hint">⚠️ ${esc(noteOf(b.id))}</span>` : ""}</div><span class="tag ${k}">${esc(t)}</span></div>`;
  $("moves").innerHTML = [...dep.map((b) => row(b, "out", "Abreise " + (b["check-out"] || ""))), ...arr.map((b) => row(b, "in", "Anreise " + (b["check-in"] || "")))].join("") || '<p class="empty">Heute keine An- oder Abreisen.</p>';
  const nx = real.filter((b) => diff(b.arrival) > 0).sort((a, b) => a.arrival.localeCompare(b.arrival)).slice(0, 6);
  $("next").innerHTML = nx.map((b) => row(b, "in", fmtS(b.arrival))).join("") || '<p class="empty">Keine kommenden Anreisen.</p>';
  const hs = real.filter((b) => noteOf(b.id) && diff(b.departure) >= 0).sort((a, b) => a.arrival.localeCompare(b.arrival));
  $("hints-card").hidden = !hs.length;
  $("hints").innerHTML = hs.map((b) => row(b, diff(b.arrival) <= 0 ? "out" : "in", diff(b.arrival) > 0 ? "Anreise " + fmtS(b.arrival) : "im Haus")).join("");

  // Kalender
  cal(B, flats);

  // Posteingang
  $("unread").textContent = unread || ""; $("unread").style.display = unread ? "" : "none";
  const th = (data.threads?.threads ?? []).slice().sort((a, b) => String(b.latest_message?.created_at || "").localeCompare(String(a.latest_message?.created_at || "")));
  // Daniel 23.12.2026: Liste wie bei Airbnb (Foto der Wohnung, Name, Nachricht, Status mit Zeitraum)
  const when = (t) => { const s = String(t.latest_message?.created_at || ""), n = s ? diff(s) : NaN; return isNaN(n) ? "" : n === 0 ? s.slice(11, 16) : n === -1 ? "Gestern" : fmt(parse(s), { day: "numeric", month: "short" }); };
  const state = (b) => { const a = diff(b.arrival), d = diff(b.departure); return d < 0 ? "" : d === 0 ? "Check-out heute" : a < 0 ? "Aktueller Gast" : a === 0 ? "Check-in heute" : a === 1 ? "Check-in morgen" : "Bestätigt"; };
  const byId = new Map(B.map((b) => [b.id, b]));
  const inFilter = (t) => { const id = t.booking?.id, b = byId.get(id); return inboxF === "all" || (inboxF === "new" ? unreadSet.has(id) || id === cur : !!b && chan(b) === inboxF); };
  document.querySelectorAll("#inbox-f button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.f === inboxF)));
  $("threads").innerHTML = th.filter(inFilter).map((t) => {
    const id = t.booking?.id, b = byId.get(id), nw = unreadSet.has(id), ch = b && chan(b), img = photo(t.apartment?.name || b?.apartment?.name), st = b && state(b);
    return `<button type="button" class="th${id === cur ? " on" : ""}${nw ? " unread" : ""}" data-id="${esc(id)}"><span class="pic" aria-hidden="true">${img ? `<img src="${img}" alt="">` : '<i class="noimg"></i>'}${b ? `<span class="po ${ch}">${{ air: "A", bkg: "B.", dir: "D", blk: "S" }[ch]}</span>` : '<img class="po" src="icon-192.png" alt="">'}<span class="av">${esc(initials(t.booking?.guest_name))}</span></span>
      <span class="tx"><span class="l1"><span class="gn">${esc(t.booking?.guest_name)}</span>${b ? `<span class="vh">, ${esc(CH[ch])}</span>` : ""}<span class="tm">${esc(when(t))}</span>${nw ? '<i class="nd"></i><span class="vh">ungelesen</span>' : ""}</span><span class="l2">${esc(String(t.latest_message?.text_content ?? "").trim())}</span><span class="l3">${st ? `<i class="sd"></i>${esc(st)} · ` : ""}${b ? esc(fmtStay(b.arrival, b.departure)) + " · " : ""}${esc(short(t.apartment?.name))}</span></span></button>`;
  }).join("") || `<p class="empty" style="padding:16px">${inboxF === "new" ? "Alles gelesen." : "Keine Unterhaltungen."}</p>`;

  // Umsatz
  revFlats = flats;
  if (!revData[revY]) revData[revY] = real.filter((b) => parse(b.departure).getFullYear() === revY);
  renderRev();
}

// ---------- Umsatz (Monat wählbar, Jahresübersicht) ----------
let revY = D0.getFullYear(), revM = D0.getMonth(), revFlats = [], smoobuM = null, cleanC = null, revExtras = {};
const revData = {}, revLoaded = {}, revStays = {};
async function loadRev(y) {
  if (revLoaded[y]) return;
  try { const r = await api("?action=revenue&year=" + y); revData[y] = r.bookings; revStays[y] = r.stays; revLoaded[y] = true; revExtras[y] = r.extras || []; smoobuM = r.smoobuMonthly; cleanC = r.cleaningCost; renderRev(); }
  catch (e) { $("rev-note").textContent = "Umsatz konnte nicht geladen werden: " + e.message; }
}
function renderRev() {
  if (!$("rev-kpis")) return;
  const all = revData[revY], d = new Date(revY, revM, 1);
  $("rev-title").textContent = "Umsatz " + fmt(d, { month: "long", year: "numeric" });
  $("rev-note").textContent = revLoaded[revY] ? "" : "Lade Buchungen für " + revY + " …";
  $("rev-next").disabled = revY > D0.getFullYear() + 1;
  if (!all) { $("rev-kpis").innerHTML = ""; $("rev").innerHTML = ""; $("rev-year").innerHTML = ""; return; }
  const cc = Number(cleanC) || 0, z = () => ({ air: 0, bkg: 0, dir: 0, fa: 0, fb: 0, n: 0, ex: 0 }), sum = (r) => r.air + r.bkg + r.dir, fee = (r) => r.fa + r.fb + r.n * cc + r.ex;
  const exs = revExtras[revY] || [];
  const add = (r, b) => { const k = chan(b); if (k === "blk") return; const p = Number(b.price) || 0, c = Number(b["commission-included"]) || 0; r[k] += p; r.n++; if (k === "air") r.fa += c; else if (k === "bkg") r.fb += c; };
  const sm = Number(smoobuM) || 0, past = (i) => new Date(revY, i, 1) <= D0 || all.some((b) => parse(b.departure).getMonth() === i);
  const months = [...Array(12)].map(z);
  all.forEach((b) => add(months[parse(b.departure).getMonth()], b));
  exs.forEach((e) => { months[parse(e.cleaning_date).getMonth()].ex += Number(e.amount) || 0; });
  const netM = (i) => sum(months[i]) - fee(months[i]) - (sum(months[i]) || past(i) ? sm : 0);
  const inM = all.filter((b) => parse(b.departure).getMonth() === revM);
  const exM = exs.filter((e) => parse(e.cleaning_date).getMonth() === revM);
  const rev = revFlats.map((f) => { const r = z(); r.id = f.id; inM.filter((b) => b.apartment?.id === f.id).forEach((b) => add(r, b)); const ids = new Set(all.filter((b) => b.apartment?.id === f.id).map((b) => b.id)); r.ex = exM.filter((e) => ids.has(e.booking_id)).reduce((t, e) => t + Number(e.amount), 0); return [short(f.name), r]; });
  // Auslastung: gebuchte Nächte im Monat / Tage im Monat (je Wohnung)
  const stays = revStays[revY] || all.map((b) => ({ a: b.apartment?.id, from: b.arrival, to: b.departure }));
  const dim = (i) => new Date(revY, i + 1, 0).getDate();
  const occN = (i, aid) => { const s = new Date(revY, i, 1), e = new Date(revY, i + 1, 1); return stays.filter((x) => aid == null || x.a === aid).reduce((n, x) => n + Math.max(0, Math.round((Math.min(e, parse(x.to)) - Math.max(s, parse(x.from))) / 864e5)), 0); };
  const pct = (n, d) => Math.round((100 * n) / Math.max(1, d)) + " %";
  const nf = Math.max(1, revFlats.length), occM = (i) => pct(occN(i), dim(i) * nf);
  const yDays = [...Array(12)].reduce((s, _, i) => s + dim(i), 0), yOcc = pct([...Array(12)].reduce((s, _, i) => s + occN(i), 0), yDays * nf);
  const k = months[revM], tot = sum(k), nts = inM.reduce((s, b) => s + nights(b), 0), max = Math.max(1, ...rev.map(([, r]) => sum(r)));
  const yNet = months.reduce((s, _, i) => s + (sum(months[i]) ? netM(i) : 0), 0), yGross = months.reduce((s, r) => s + sum(r), 0);
  $("rev-kpis").innerHTML = [[eur(netM(revM)), "Ergebnis " + fmt(d, { month: "long" }) + " nach Abgaben", 1], [eur(tot), "Umsatz brutto"], ["− " + eur(k.fa), "Airbnb-Gebühr"], ["− " + eur(k.fb), "Booking.com-Provision"], [`− ${eur(k.n * cc + k.ex)}`, `${k.n} Reinigungen à ${eur(cc)}${k.ex ? ` + ${eur(k.ex)} Mehraufwand` : ""}`], ["− " + eur(sm), "Smoobu"], [occM(revM), "Auslastung (" + occN(revM) + " von " + dim(revM) * nf + " Nächten)"]]
    .map((x) => `<div class="kpi${x[2] ? " hot" : ""}"><b>${esc(x[0])}</b><span>${esc(x[1])}</span></div>`).join("");
  $("rev-sm").value = smoobuM ?? ""; $("rev-cc").value = cleanC ?? "";
  $("rev").innerHTML = rev.map(([f, r]) => `<div class="br"><span>${esc(f)}</span><div class="track">${["air", "bkg", "dir"].map((c) => `<i class="${c}" style="width:${(r[c] / max) * 100}%" title="${esc(CH[c] + ": " + eur(r[c]))}"></i>`).join("")}</div><b title="Ergebnis nach Gebühren und Reinigungen (Smoobu anteilig)">${esc(eur(sum(r) - fee(r) - sm / Math.max(1, revFlats.length)))}<small>${esc(eur(sum(r)))} brutto · ${r.n} Reinig. · ${esc(pct(occN(revM, r.id), dim(revM)))} belegt</small></b></div>`).join("");
  // Abrechnung der Putzfirma: 2 Tage vor Monatsende, Zeitraum vom Tag nach dem letzten Stichtag bis zum Stichtag
  const ds = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  const pFrom = ds(new Date(revY, revM, -1)), pTo = ds(new Date(revY, revM + 1, -2));
  if (revM === 0 && !revLoaded[revY - 1]) loadRev(revY - 1);
  const pB = [...(revData[revY - 1] || []), ...all].filter((b) => chan(b) !== "blk" && b.departure >= pFrom && b.departure <= pTo);
  const pEx = [...(revExtras[revY - 1] || []), ...exs].filter((e) => e.cleaning_date >= pFrom && e.cleaning_date <= pTo), pExS = pEx.reduce((t, e) => t + Number(e.amount), 0);
  const dd = (v) => fmt(parse(v), { day: "2-digit", month: "2-digit" });
  $("rev-clean").innerHTML = `<p class="sub">Zeitraum ${esc(dd(pFrom))}–${esc(dd(pTo))}: ${pB.length} Reinigungen à ${esc(eur(cc))} = ${esc(eur(pB.length * cc))}${pExS ? ` · Mehraufwand ${esc(eur(pExS))}` : ""} · <b>gesamt ${esc(eur(pB.length * cc + pExS))}</b></p>` +
    (pEx.length ? pEx.map((e) => `<div class="row"><span>${esc(fmt(parse(e.cleaning_date), { day: "2-digit", month: "2-digit" }))} · ${esc(String(e.apartment || "").split(" ")[0])}</span><span class="t">${esc(e.reason)}${e.created_by ? ` <small>(${esc(e.created_by)})</small>` : ""}</span><b>${esc(eur(Number(e.amount)))}</b></div>`).join("") : `<p class="empty">Kein Mehraufwand in diesem Zeitraum.</p>`);
  const mx = Math.max(1, ...months.map(sum));
  $("rev-year-h").textContent = "Jahresübersicht " + revY;
  $("rev-year-sub").textContent = `Brutto ${eur(yGross)} · ${months.reduce((s, r) => s + r.n, 0)} Reinigungen · Auslastung ${yOcc} · nach Abgaben ${eur(yNet)}. Zahlen über den Balken: Ergebnis nach Abgaben. Tippe auf einen Monat, um ihn anzuzeigen.`;
  $("rev-year").innerHTML = months.map((r, i) => `<button type="button" class="ym${i === revM ? " on" : ""}" data-m="${i}" title="${esc(fmt(new Date(revY, i, 1), { month: "long" }) + ": " + eur(sum(r)) + " brutto, " + eur(netM(i)) + " nach Abgaben")}"><span class="yv">${sum(r) ? esc(eur(netM(i)).replace(/\s?€/, "")) : ""}</span><span class="col">${["dir", "bkg", "air"].map((c) => `<i class="${c}" style="height:${(r[c] / mx) * 100}%"></i>`).join("")}</span><span class="yl">${esc(fmt(new Date(revY, i, 1), { month: "short" }).replace(".", ""))}</span><span class="yo">${sum(r) || occN(i) ? esc(occM(i)) : ""}</span></button>`).join("");
}
$("rev-sm-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const num = (id) => Number(String($(id).value).replace(",", ".")) || 0;
  $("rev-sm-msg").textContent = "Speichere …";
  try {
    const [a, c] = await Promise.all([["smoobu_monthly", "rev-sm"], ["cleaning_cost", "rev-cc"]].map(([key, id]) => api("?action=setting", { method: "POST", body: JSON.stringify({ key, value: num(id) }) })));
    smoobuM = a.value; cleanC = c.value; $("rev-sm-msg").textContent = "Gespeichert."; renderRev();
  }
  catch (err) { $("rev-sm-msg").textContent = "Das hat nicht geklappt: " + err.message; }
});
function revGo(dm) {
  let m = revM + dm, y = revY;
  if (m < 0) { m = 11; y--; } if (m > 11) { m = 0; y++; }
  revM = m; if (y !== revY) { revY = y; }
  renderRev(); loadRev(revY);
}
$("rev-prev").addEventListener("click", () => revGo(-1));
$("rev-next").addEventListener("click", () => revGo(1));
$("rev-year").addEventListener("click", (e) => { const b = e.target.closest(".ym"); if (b) { revM = Number(b.dataset.m); renderRev(); } });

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
      const tc = n === 0 ? " today" : "";
      if (!b) return `<td class="free-cell${tc}" data-f="${esc(f.id)}" data-n="${n}"></td>`;
      const a = diff(b.arrival), len = diff(b.departure) - Math.max(a, off), left = a < off ? 0 : 50, w = len * 100 + (a < off ? 50 : 0);
      const pers = `${(b.adults || 0) + (b.children || 0)} Pers.`, label = b["is-blocked-booking"] ? "Gesperrt" : role === "cleaning" ? `${b["guest-name"] || ""} · ${pers}` : b["guest-name"];
      const tip = `${label} · ${b.channel?.name || ""} · ${fmtS(b.arrival)} bis ${fmtS(b.departure)}`;
      const now = diff(b.arrival) <= 0 && diff(b.departure) > 0 && !b["is-blocked-booking"];
      return `<td class="${tc.trim()}"><span class="bar ${chan(b)}${now ? " now" : ""}" data-b="${esc(b.id)}" role="button" tabindex="0" style="left:${left}%;width:calc(${Math.min(w, (N - i) * 100 - left)}% - 4px)" title="${esc(now ? "Gerade da: " + tip : tip)}">${now ? '<i class="here" aria-label="gerade da"></i>' : ""}${esc(label)}</span></td>`;
    }).join("");
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const prices = days.map((d, i) => {
      const r = rates[f.id]?.[iso(d)], free = r && r.available > 0;
      return `<td class="pr${free ? " free" : ""}${off + i === 0 ? " today" : ""}"><button type="button" class="pb${sel.has(f.id + "|" + iso(d)) ? " sel" : ""}" data-f="${esc(f.id)}" data-d="${iso(d)}" title="Antippen zum Auswählen">${r?.price != null ? esc(Math.round(r.price)) + " €" : "–"}${r?.min_length_of_stay > 1 ? `<small>ab ${esc(r.min_length_of_stay)} N.</small>` : ""}</button></td>`;
    }).join("");
    if (role === "cleaning") return `<tr><td class="name">${esc(short(f.name))}</td>${cells}</tr>`;
    return `<tr><td class="name">${esc(short(f.name))}</td>${cells}</tr><tr class="prow"><td class="name"><small>Preis/Nacht</small></td>${prices}</tr>`;
  }).join("");
  $("cal").innerHTML = h;
  box.scrollLeft = first ? colX(-2) : keep;
  if (role === "owner") loadRates(days, flats);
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
  const fc = e.target.closest(".free-cell"); if (fc && role === "owner") { const d = day(Number(fc.dataset.n)); return showNew(Number(fc.dataset.f), isoD(d)); }
});
$("cal").addEventListener("keydown", (e) => { const bar = e.target.closest(".bar[data-b]"); if (bar && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); showBooking(Number(bar.dataset.b)); } });
["moves", "next", "hints"].forEach((id) => {
  $(id).addEventListener("click", (e) => { const r = e.target.closest(".row[data-b]"); if (r) showBooking(Number(r.dataset.b)); });
  $(id).addEventListener("keydown", (e) => { const r = e.target.closest(".row[data-b]"); if (r && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); showBooking(Number(r.dataset.b)); } });
});
function showBooking(id) {
  const b = data.bookings.find((x) => x.id === id); if (!b) return;
  if (role === "cleaning") return showStay(b);
  const blk = b["is-blocked-booking"], tel = String(b.phone || "").replace(/[^\d+]/g, "");
  const line = (k, v) => v || v === 0 ? `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>` : "";
  $("dlg-body").innerHTML = `<h2>${esc(blk ? "Gesperrt" : b["guest-name"])}</h2><p class="sub">${esc(short(b.apartment?.name))} · ${esc(b.channel?.name || "")}</p>
    ${line("Anreise", fmtS(b.arrival) + (b["check-in"] ? ", ab " + b["check-in"] : ""))}${line("Abreise", fmtS(b.departure) + (b["check-out"] ? ", bis " + b["check-out"] : ""))}
    ${line("Nächte", nights(b))}${blk ? "" : line("Gäste", `${b.adults || 0} Erwachsene${b.children ? ", " + b.children + " Kinder" : ""}`)}
    ${blk ? "" : line("Preis", b.price ? eur(b.price) + (b["price-paid"] === "Yes" ? " (bezahlt)" : "") : "")}${line("Telefon", b.phone)}${line("E-Mail", b.email)}${line("Buchungsnr.", b["reference-id"] || b.id)}
    ${b.notice ? `<div class="note">${esc(b.notice)}</div>` : ""}
    ${blk ? "" : `<div class="hint-edit"><label for="dlg-note">Besonderer Hinweis <small>geht sofort per Push an die Putzfirma und am Tag vor der Anreise nochmal an euch beide, Serkan bekommt ihn dann auch per WhatsApp</small></label><textarea id="dlg-note" rows="3" maxlength="1000" placeholder="z. B. Babybett aufbauen, Gäste reisen mit Hund an, Geburtstag …">${esc(noteOf(b.id))}</textarea><div class="tools"><button type="button" class="btn pri" id="dlg-note-save">Hinweis speichern</button><span class="msg" id="dlg-note-msg"></span></div></div>`}
    <div class="dlg-act">${tel ? `<a class="btn pri" href="tel:${esc(tel)}">Anrufen</a>` : ""}${blk ? "" : `<button type="button" class="btn pri" id="dlg-chat">Chat öffnen</button>`}${b.email && !/guest\.(airbnb|booking)/.test(b.email) ? `<a class="btn" href="mailto:${esc(b.email)}">E-Mail</a>` : ""}<button type="button" class="btn" data-close>Schließen</button></div>
    ${chan(b) === "dir" || blk ? `<div class="danger"><button type="button" class="btn" id="dlg-cancel">${blk ? "Sperre aufheben" : "Buchung stornieren"}</button><p class="msg" id="dlg-msg"></p></div>` : ""}`;
  const x = $("dlg-body").querySelector("#dlg-cancel");
  if (x) x.addEventListener("click", async () => {
    if (!x.dataset.sure) { x.dataset.sure = "1"; x.textContent = blk ? "Wirklich aufheben? Nochmal tippen" : "Wirklich stornieren? Nochmal tippen"; x.classList.add("warn"); return; }
    x.disabled = true; $("dlg-msg").textContent = "Wird in Smoobu storniert …";
    try { await api("?action=cancel", { method: "POST", body: JSON.stringify({ id: b.id }) }); $("dlg").close(); await load(); }
    catch (err) { $("dlg-msg").textContent = err.message; x.disabled = false; }
  });
  const ns = $("dlg-body").querySelector("#dlg-note-save");
  if (ns) ns.addEventListener("click", async () => {
    const note = $("dlg-note").value.trim();
    ns.disabled = true; $("dlg-note-msg").textContent = "Speichere …";
    try {
      await api("?action=note_save", { method: "POST", body: JSON.stringify({ booking_id: b.id, note }) });
      data.notes = (data.notes || []).filter((n) => Number(n.booking_id) !== b.id);
      if (note) data.notes.push({ booking_id: b.id, note });
      $("dlg-note-msg").textContent = note ? "Gespeichert. Die Putzfirma ist informiert." : "Hinweis entfernt.";
      render();
    } catch (err) { $("dlg-note-msg").textContent = "Das hat nicht geklappt: " + err.message; }
    finally { ns.disabled = false; }
  });
  const c = $("dlg-body").querySelector("#dlg-chat");
  if (c) c.addEventListener("click", () => { $("dlg").close(); location.hash = "posteingang"; openConv(b.id, b["guest-name"], b.apartment?.name); });
  $("dlg").showModal();
}
// Putzfirma: Aufenthalt ohne Preise und Kontaktdaten
function showStay(b) {
  const blk = b["is-blocked-booking"];
  const line = (k, v) => v || v === 0 ? `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>` : "";
  const hint = (data.cleaning ?? []).map((c) => c.id === b.id ? c.hint : c.nextId === b.id ? c.nextHint : null).find(Boolean);
  $("dlg-body").innerHTML = `<h2>${esc(blk ? "Gesperrt" : b["guest-name"] || "Gast")}</h2><p class="sub">${esc(short(b.apartment?.name))}${blk ? "" : " · " + esc(b.channel?.name || "")}</p>
    ${line("Anreise", fmtS(b.arrival) + (blk ? "" : ", ab " + (b["check-in"] || "16:00")))}${line("Abreise", fmtS(b.departure) + (blk ? "" : ", bis " + (b["check-out"] || "10:00")))}
    ${line("Nächte", nights(b))}${blk ? "" : line("Gäste", `${b.adults || 0} Erwachsene${b.children ? ", " + b.children + " Kinder" : ""}`)}
    ${hint ? `<div class="hint">⚠️ ${esc(hint)}</div>` : ""}
    <div class="dlg-act"><button type="button" class="btn" data-close>Schließen</button></div>`;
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
function calToday(behavior = "auto") { calBox().scrollTo({ left: colX(-2), behavior }); }
$("now").addEventListener("click", () => calToday("smooth"));
// App blieb über Mitternacht offen: "heute" neu bestimmen und alles neu zeichnen
function newDay() {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  if (+t === +D0) return;
  D0.setTime(+t);
  if (data) { render(); calToday(); }
}

// Uhrzeiten für die Reinigung: 7:00 bis 20:00 im Viertelstundentakt (Auswahlliste statt Uhrzeitfeld, iPhone setzt sonst die aktuelle Zeit)
function timeOpts(sel) {
  sel = sel || "10:00"; // ohne eigene Uhrzeit: ab Check-out 10:00
  let o = "";
  for (let m = 7 * 60; m <= 20 * 60; m += 15) { const t = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; o += `<option${t === sel ? " selected" : ""}>${t}</option>`; }
  if (sel && !o.includes(`>${sel}<`)) o += `<option selected>${esc(sel)}</option>`;
  return o;
}
function renderPlan() {
  const p = data.cleaning ?? [], f = $("plan-filter").value;
  const opts = (sel) => `<option value="">Nicht zugeteilt</option>` + team.map((m) => `<option value="${m.id}"${m.id === sel ? " selected" : ""}>${esc(m.name)}</option>`).join("");
  let last = "";
  $("plan").innerHTML = p.filter((c) => f === "" || String(c.cleanerId ?? 0) === f).map((c) => {
    const head = c.date !== last ? `<h3 style="margin:18px 0 4px">${esc(fmt(parse(c.date), { weekday: "long", day: "numeric", month: "long" }))}</h3>` : "";
    last = c.date;
    const nxt = nextTxt(c);
    const who = team.length ? `<div class="asg"><select class="who${c.cleanerId ? "" : " none"}" data-id="${esc(c.id)}" aria-label="Reinigungskraft">${opts(c.cleanerId)}</select><label class="when">ab <select class="at" data-id="${esc(c.id)}" aria-label="Uhrzeit Reinigung">${timeOpts(startOf(c))}</select></label></div>` : (c.cleanStart ? `<small>Reinigung ab ${esc(c.cleanStart)}</small>` : "");
    return `${head}<div class="row" id="clean-${esc(c.id)}"><div class="t"><div>${esc(short(c.apartment))}<small>Check-out bis ${esc(coT(c))}${coT(c) !== "10:00" ? " (geändert)" : ""} · ${esc(nxt)}</small></div>${c.hint ? `<span class="hint">⚠️ Abreisende Gäste: ${esc(c.hint)}</span>` : ""}${c.nextHint ? `<span class="hint">⚠️ Neue Gäste: ${esc(c.nextHint)}</span>` : ""}${who}<button type="button" class="btn exbtn" data-ex="${esc(c.id)}">${(c.extras ?? []).length ? `Mehraufwand${exT(c).replace(" · ", " ")}` : "+ Mehraufwand"}</button></div></div>`;
  }).join("") || '<p class="empty">Keine Reinigungen in dieser Auswahl.</p>';
  renderPlanCal();
}
$("plan-filter").addEventListener("change", renderPlan);

// ---------- Reinigungsplan als Monatskalender ----------
let planMode = null, planMonth = null, planShowPast = false;
try { planMode = localStorage.getItem("kodi-planmode"); } catch {}
const aptKey = (n) => { const s = String(n || "").toLowerCase(); return s.includes("for") ? "a1" : s.includes("soleil") ? "a2" : s.includes("barr") ? "a3" : "a0"; };
const flatLabel = (n) => short(n).replace(/\s*No\.?°?\s*\d+\s*$/i, "").replace(/^(la|le|les)\s+/i, "");
const hm = (t) => String(t || "").replace(/:00$/, "");
const exT = (c) => { const t = (c.extras ?? []).reduce((a, x) => a + Number(x.amount || 0), 0); return t ? ` · +${esc(eurS(t))}` : ""; };
const startOf = (c) => c.cleanStart || (c.checkout && c.checkout !== "00:00" ? c.checkout : "10:00");
// Check-out/Check-in-Zeiten (Standard 10:00 / 16:00); geänderte Zeiten (z. B. nach bestätigter Anfrage) im Kalender hervorheben
const coT = (c) => c.checkout && c.checkout !== "00:00" ? String(c.checkout).slice(0, 5) : "10:00";
const ciT = (c) => c.nextCheckin && c.nextCheckin !== "00:00" ? String(c.nextCheckin).slice(0, 5) : "16:00";
const ttChg = (c) => [coT(c) !== "10:00" ? `Check-out ${coT(c)}` : "", c.sameDay && ciT(c) !== "16:00" ? `Check-in ${ciT(c)}` : ""].filter(Boolean);
const ttHtml = (c) => ttChg(c).length ? `<small class="tt">🕐 ${esc(ttChg(c).join(" · ")).replace(/Check-/g, "Check\u2011")}</small>` : "";
const nextTxt = (c) => c.nextArrival ? (c.sameDay ? `Neue Gäste am selben Tag, Check-in ab ${ciT(c)}` : `Nächste Anreise ${fmtS(c.nextArrival)}, Check-in ab ${ciT(c)}`) + (c.nextGuests ? ` · ${c.nextGuests} Pers.` : "") : "Danach keine Buchung";
function renderPlanCal() {
  const mode = role === "cleaner" ? "kal" : planMode || (role === "cleaning" ? "kal" : "list");
  document.querySelectorAll(".plan-mode .btn").forEach((b) => b.classList.toggle("pri", b.dataset.mode === mode));
  $("plan-cal").hidden = mode !== "kal"; $("plan").hidden = mode === "kal";
  if (mode !== "kal") return;
  const f = $("plan-filter").value, p = (data.cleaning ?? []).filter((c) => f === "" || String(c.cleanerId ?? 0) === f);
  if (!planMonth) planMonth = new Date(D0.getFullYear(), D0.getMonth(), 1);
  const y = planMonth.getFullYear(), m = planMonth.getMonth(), first = new Date(y, m, 1), lead = (first.getDay() + 6) % 7, nDays = new Date(y, m + 1, 0).getDate();
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const who = (id) => team.find((t) => t.id === id)?.name;
  // Wie die Belegung: eine Zeile pro Wohnung, Tage als Spalten, am Reinigungstag die Putzkraft mit Uhrzeit
  const num = (fl) => Number((String(fl.name).match(/(\d+)\s*$/) || [])[1] || 99);
  const flats = (data.apartments ?? []).slice().sort((a, b) => num(a) - num(b));
  const days = [...Array(nDays)].map((_, i) => new Date(y, m, i + 1));
  const B = (data.bookings ?? []).filter((b) => b.type !== "cancellation" && !b["is-blocked-booking"]);
  const pal = ["c1", "c2", "c3", "c4", "c5", "c6"], col = (id) => id ? pal[team.findIndex((t) => t.id === id) % pal.length] || "c1" : "none";
  let h = `<colgroup><col class="cn">${days.map(() => "<col>").join("")}</colgroup><tr><th class="name">Wohnung</th>${days.map((d) => `<th class="${iso(d) === iso(D0) ? "today" : ""}${d.getDay() === 0 || d.getDay() === 6 ? " we" : ""}">${esc(fmt(d, { weekday: "short" }))}<br>${d.getDate()}.</th>`).join("")}</tr>`;
  h += flats.map((fl) => `<tr><td class="name">${esc(short(fl.name))}</td>${days.map((d) => {
    const k = iso(d), occ = B.some((b) => b.apartment?.id === fl.id && b.arrival <= k && b.departure > k);
    const cs = p.filter((c) => Number(c.apartmentId ?? -1) === Number(fl.id) || (c.apartmentId == null && short(c.apartment) === short(fl.name))).filter((c) => c.date === k);
    const td = k === iso(D0);
    return `<td class="${occ ? "occ" : ""}${d < D0 ? " past" : ""}${td ? " today" : ""}">${td && occ ? '<i class="herecell" title="Gäste sind gerade da"></i>' : ""}${cs.map((c) => `<button type="button" class="cb ${col(c.cleanerId)}${c.sameDay ? " same" : ""}" data-id="${esc(c.id)}" title="${esc(short(c.apartment))}">${esc(who(c.cleanerId) || "offen")}${c.hint || c.nextHint ? " ⚠️" : ""}<small>ab ${esc(hm(startOf(c)))}${exT(c)}</small>${ttHtml(c)}</button>`).join("")}</td>`;
  }).join("")}</tr>`).join("");
  const tall = matchMedia("(max-width: 700px)").matches, curM = y === D0.getFullYear() && m === D0.getMonth();
  if (tall) {
    const startI = curM && !planShowPast ? Math.max(0, D0.getDate() - 2) : 0;
    // im laufenden Monat bis 5 Wochen ab heute weiterlaufen (auch über das Monatsende), damit man nach unten weiterscrollen kann
    const tdays = days.slice(startI);
    if (curM) for (let d = new Date(y, m + 1, 1), end = new Date(D0.getFullYear(), D0.getMonth(), D0.getDate() + 35); d <= end; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) tdays.push(d);
    const cell = (fl, d) => {
      const k = iso(d), occ = B.some((b) => b.apartment?.id === fl.id && b.arrival <= k && b.departure > k), tdy = k === iso(D0);
      const cs = p.filter((c) => (Number(c.apartmentId ?? -1) === Number(fl.id) || (c.apartmentId == null && short(c.apartment) === short(fl.name))) && c.date === k);
      return `<td class="${occ ? "occ" : ""}${d < D0 ? " past" : ""}${tdy ? " today" : ""}">${tdy && occ ? '<i class="herecell" title="Gäste sind gerade da"></i>' : ""}${cs.map((c) => `<button type="button" class="cb ${col(c.cleanerId)}${c.sameDay ? " same" : ""}" data-id="${esc(c.id)}">${esc(who(c.cleanerId) || "offen")}${c.hint || c.nextHint ? " ⚠️" : ""}<small>ab ${esc(hm(startOf(c)))}${exT(c)}</small>${ttHtml(c)}</button>`).join("")}</td>`;
    };
    h = `<colgroup><col class="dn">${flats.map(() => "<col>").join("")}</colgroup><tr><th class="dname">Tag</th>${flats.map((fl) => `<th>${esc(flatLabel(fl.name))}</th>`).join("")}</tr>` +
      (startI ? `<tr><td class="more" colspan="${flats.length + 1}"><button type="button" class="btn" data-past>Frühere Tage zeigen</button></td></tr>` : "") +
      tdays.map((d, i) => (i && d.getDate() === 1 ? `<tr class="msep"><td colspan="${flats.length + 1}">${esc(fmt(d, { month: "long", year: "numeric" }))}</td></tr>` : "") + `<tr class="${iso(d) === iso(D0) ? "trow-today" : ""}${d.getDay() === 0 || d.getDay() === 6 ? " we" : ""}"><th class="dname${iso(d) === iso(D0) ? " today" : ""}">${esc(fmt(d, { weekday: "short" }))} ${d.getDate()}.</th>${flats.map((fl) => cell(fl, d)).join("")}</tr>`).join("") +
      `<tr><td class="more" colspan="${flats.length + 1}"><button type="button" class="btn" data-pm="${(tdays.at(-1).getFullYear() - y) * 12 + tdays.at(-1).getMonth() - m + 1}">${esc(fmt(new Date(tdays.at(-1).getFullYear(), tdays.at(-1).getMonth() + 1, 1), { month: "long" }))} zeigen ›</button></td></tr>`;
  }
  const inMonth = p.filter((c) => c.date.startsWith(`${y}-${String(m + 1).padStart(2, "0")}`)), n = inMonth.length;
  const person = /^\d+$/.test(f) && f !== "0" ? who(Number(f)) : null;
  const pm = person ? team.find((t) => t.id === Number(f)) : null;
  const ph = String(pm?.phone || "").replace(/[^\d+]/g, "").replace(/^00/, "+").replace(/^0/, "+49").replace(/^\+/, "");
  const shareText = person ? `Hallo ${person}, hier ist dein Reinigungsplan für ${fmt(first, { month: "long", year: "numeric" })}:\n\n` + inMonth.map((c) => `${fmt(parse(c.date), { weekday: "short", day: "2-digit", month: "2-digit" })}  ${short(c.apartment)} ab ${startOf(c)} Uhr${c.sameDay ? ` (Check-out ${coT(c)}, neue Gäste ab ${ciT(c)})` : ""}${c.nextGuests ? `, ${c.nextGuests} Pers.` : ""}${c.hint || c.nextHint ? `\n   ⚠️ ${c.hint || c.nextHint}` : ""}`).join("\n") + (inMonth.length ? "" : "Keine Reinigungen.") : "";
  const mlist = person ? `<div class="plan-head" style="margin:16px 0 4px"><h3 style="margin:0">Plan von ${esc(person)} im ${esc(fmt(first, { month: "long" }))}</h3><a class="btn pri" target="_blank" rel="noopener" href="https://wa.me/${ph}?text=${encodeURIComponent(shareText)}">Per WhatsApp schicken</a><button type="button" class="btn" id="plan-copy">Text kopieren</button><button type="button" class="btn" data-all>Alle Reinigungen</button></div>` + (inMonth.map((c) => `<div class="row"><div class="t">${esc(fmt(parse(c.date), { weekday: "short", day: "numeric", month: "numeric" }))} · ${esc(short(c.apartment))}<small>ab ${esc(startOf(c))}${c.sameDay ? ` · neue Gäste ab ${esc(ciT(c))}` : ""}${c.nextGuests ? ` · ${esc(c.nextGuests)} Pers.` : ""}</small>${c.hint || c.nextHint ? `<span class="hint">⚠️ ${esc(c.hint || c.nextHint)}</span>` : ""}</div></div>`).join("") || '<p class="empty">Keine Reinigungen in diesem Monat.</p>') : "";
  const oldBox = $("plan-cal").querySelector(".pcal"), keepX = oldBox && oldBox.dataset.m === `${y}-${m}` ? oldBox.scrollLeft : null;
  $("plan-cal").innerHTML = `${person ? `<div class="pc-back"><button type="button" class="btn" data-all>← Zurück zu allen Reinigungen</button></div>` : ""}<div class="pc-head"><button type="button" class="btn" data-pm="-1" aria-label="Vorheriger Monat">‹</button><b>${person ? esc(person) + ": " : ""}${esc(fmt(first, { month: "long", year: "numeric" }))}</b><span class="sub">${n} ${n === 1 ? "Reinigung" : "Reinigungen"}</span><button type="button" class="btn" data-pm="1" aria-label="Nächster Monat">›</button></div>
    <div class="pc-legend"><span><i class="occ"></i>Gäste in der Wohnung</span><span><i class="none"></i>Noch niemand eingeteilt</span><span><i class="same"></i>Neue Gäste am selben Tag</span><span>🕐 Geänderte Check-out/Check-in-Zeit</span></div>
    <div class="cal pcal${tall ? " tall" : ""}" data-m="${y}-${m}"><table>${h}</table></div>
    ${mlist}
    <p class="sub">${role === "cleaner" ? "Am Reinigungstag steht, ab wann du putzt. ⚠️ = besonderer Hinweis. Antippen für Details." : "Am Reinigungstag steht, wer putzt und ab wann. ⚠️ = besonderer Hinweis. Antippen zum Einteilen von Putzkraft und Uhrzeit."}</p>`;
  // zum heutigen Tag scrollen (bzw. Position behalten)
  const box = $("plan-cal").querySelector(".pcal"), cw = box.querySelector("tr").cells[1]?.offsetWidth || 70;
  if (!tall) box.scrollLeft = keepX ?? (y === D0.getFullYear() && m === D0.getMonth() ? Math.max(0, (D0.getDate() - 3) * cw) : 0);
}
matchMedia("(max-width: 700px)").addEventListener("change", () => { if (data && !$("plan-cal").hidden) renderPlanCal(); });
document.querySelector(".plan-mode").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mode]"); if (!b) return;
  planMode = b.dataset.mode; try { localStorage.setItem("kodi-planmode", planMode); } catch {}
  renderPlanCal();
});
$("plan-cal").addEventListener("click", (e) => {
  if (e.target.closest("[data-past]")) { planShowPast = true; return renderPlanCal(); }
  const pm = e.target.closest("[data-pm]");
  if (pm) { const bottom = !!pm.closest("td.more"); planShowPast = false; planMonth = new Date(planMonth.getFullYear(), planMonth.getMonth() + Number(pm.dataset.pm), 1); renderPlanCal(); if (bottom) $("plan-cal").scrollIntoView({ block: "start" }); return; }
  if (e.target.closest("[data-all]")) { $("plan-filter").value = ""; renderPlan(); $("plan-cal").scrollIntoView({ block: "start", behavior: "smooth" }); return; }
  if (e.target.id === "plan-copy") { const a = e.target.previousElementSibling; const t = decodeURIComponent(a.href.split("text=")[1] || ""); navigator.clipboard?.writeText(t).then(() => { e.target.textContent = "Kopiert ✓"; }).catch(() => {}); return; }
  const ch = e.target.closest(".cb"); if (!ch) return;
  const cl = (data.cleaning ?? []).find((x) => String(x.id) === ch.dataset.id);
  if (cl && role === "cleaner") return showMine(cl);
  if (cl && team.length) return openAssign(cl);
  planMode = "list"; renderPlanCal();
  const row = $("clean-" + ch.dataset.id); if (!row) return;
  row.scrollIntoView({ block: "center", behavior: "smooth" }); row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 2000);
});
// Nur ansehen (einzelne Reinigungskraft): Wohnung, Tag, ab wann, Check-out und nächste Anreise
function showMine(c) {
  $("dlg-body").innerHTML = `<h2>${esc(short(c.apartment))}</h2><p class="sub">Reinigung am ${esc(fmt(parse(c.date), { weekday: "long", day: "numeric", month: "long" }))}</p>
    <p><b>Ab ${esc(startOf(c))} Uhr</b><br>Check-out der Gäste bis ${esc(coT(c))}${coT(c) !== "10:00" ? " (geändert)" : ""}<br>${esc(nextTxt(c))}</p>
    ${c.hint || c.nextHint ? `<p class="hint">⚠️ ${esc(c.hint || c.nextHint)}</p>` : ""}
    <p class="sub">Änderungen bitte über Serkan.</p>`;
  $("dlg").showModal();
}
// Reinigung direkt im Kalender einteilen (Putzkraft und Uhrzeit)
function openAssign(c) {
  const opts = `<option value="">Noch niemand</option>` + team.map((m) => `<option value="${m.id}"${m.id === c.cleanerId ? " selected" : ""}>${esc(m.name)}</option>`).join("");
  const nxt = esc(nextTxt(c));
  $("dlg-body").innerHTML = `<h2>${esc(short(c.apartment))}</h2><p class="sub">Reinigung am ${esc(fmt(parse(c.date), { weekday: "long", day: "numeric", month: "long" }))}<br>Check-out bis ${esc(coT(c))}${coT(c) !== "10:00" ? " (geändert)" : ""}<br>${nxt}</p>
    ${c.hint || c.nextHint ? `<p class="hint">⚠️ ${esc(c.hint || c.nextHint)}</p>` : ""}
    <label class="fld">Wer putzt?<select id="as-who">${opts}</select></label>
    <label class="fld">Ab wann?<select id="as-at">${timeOpts(startOf(c))}</select></label>
    <div class="dlg-act"><button type="button" class="btn pri" id="as-save">Speichern</button><button type="button" class="btn" id="as-list">In der Liste zeigen</button></div><p class="msg" id="as-msg"></p>
    <div class="ex-box"><h3>Mehraufwand</h3><div id="ex-list"></div>
      <div class="ex-add"><label class="fld">Betrag in €<input id="ex-amt" inputmode="decimal" placeholder="z. B. 10"></label><label class="fld">Grund<input id="ex-why" maxlength="200" placeholder="z. B. Küche stark verschmutzt"></label></div>
      <button type="button" class="btn" id="ex-add">Mehraufwand eintragen</button><p class="msg" id="ex-msg"></p><p class="sub">Kommt in die Reinigungs-Abrechnung des Monats.</p></div>`;
  const exList = () => { $("ex-list").innerHTML = (c.extras ?? []).map((x) => `<div class="ex-row"><b>${esc(eurS(x.amount))}</b><span>${esc(x.reason)}${x.by ? `<small>${esc(x.by)}</small>` : ""}</span><button type="button" class="btn" data-exdel="${esc(x.id)}" aria-label="Löschen">✕</button></div>`).join("") || '<p class="sub">Noch nichts eingetragen.</p>'; };
  exList();
  $("ex-list").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-exdel]"); if (!b) return;
    b.disabled = true;
    try { await api("?action=extra_delete", { method: "POST", body: JSON.stringify({ id: Number(b.dataset.exdel) }) }); c.extras = (c.extras ?? []).filter((x) => String(x.id) !== b.dataset.exdel); exList(); renderPlan(); renderPlanCal(); }
    catch (err) { b.disabled = false; $("ex-msg").textContent = "Löschen hat nicht geklappt: " + err.message; }
  });
  $("ex-add").addEventListener("click", async (e) => {
    const amount = Number($("ex-amt").value.replace(",", ".")), reason = $("ex-why").value.trim();
    if (!(amount > 0 && amount <= 1000)) { $("ex-msg").textContent = "Bitte einen Betrag eingeben."; return; }
    if (!reason) { $("ex-msg").textContent = "Bitte kurz den Grund angeben."; return; }
    e.target.disabled = true; $("ex-msg").textContent = "Speichere …";
    try {
      const r = await api("?action=extra_add", { method: "POST", body: JSON.stringify({ booking_id: c.id, date: c.date, apartment: c.apartment, amount, reason }) });
      c.extras = [...(c.extras ?? []), { id: r.id, amount: r.amount ?? amount, reason, by: r.by }];
      $("ex-amt").value = ""; $("ex-why").value = ""; $("ex-msg").textContent = "Eingetragen ✓"; exList(); renderPlan(); renderPlanCal();
    } catch (err) { $("ex-msg").textContent = "Speichern hat nicht geklappt: " + err.message; }
    finally { e.target.disabled = false; }
  });
  $("dlg").showModal();
  $("as-list").addEventListener("click", () => {
    $("dlg").close(); planMode = "list"; renderPlanCal();
    const row = $("clean-" + c.id); if (row) { row.scrollIntoView({ block: "center", behavior: "smooth" }); row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 2000); }
  });
  $("as-save").addEventListener("click", async (e) => {
    const who = $("as-who").value, at = $("as-at").value, before = [c.cleanerId ?? null, c.cleanStart ?? null];
    c.cleanerId = who ? Number(who) : null; c.cleanStart = at || null;
    e.target.disabled = true; $("as-msg").textContent = "Speichere …";
    try {
      await api("?action=assign", { method: "POST", body: JSON.stringify({ booking_id: c.id, cleaner_id: c.cleanerId, start_time: c.cleanStart, note: c.cleanNote ?? null }) });
      $("dlg").close(); renderPlan(); renderPlanCal();
    } catch (err) { [c.cleanerId, c.cleanStart] = before; e.target.disabled = false; $("as-msg").textContent = "Speichern hat nicht geklappt: " + err.message; }
  });
}
$("plan").addEventListener("change", async (e) => {
  const s = e.target.closest("select.who, select.at"); if (!s) return;
  const c = data.cleaning.find((x) => String(x.id) === s.dataset.id); if (!c) return;
  const before = [c.cleanerId ?? null, c.cleanStart ?? null];
  if (s.classList.contains("who")) { c.cleanerId = s.value ? Number(s.value) : null; s.classList.toggle("none", !s.value); }
  else c.cleanStart = s.value || null;
  s.disabled = true;
  try { await api("?action=assign", { method: "POST", body: JSON.stringify({ booking_id: c.id, cleaner_id: c.cleanerId ?? null, start_time: c.cleanStart ?? null, note: c.cleanNote ?? null }) }); }
  catch (err) { [c.cleanerId, c.cleanStart] = before; alertMsg("Speichern hat nicht geklappt: " + err.message); renderPlan(); }
  finally { s.disabled = false; }
});
$("plan").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ex]"); if (!b) return;
  const c = data.cleaning.find((x) => String(x.id) === b.dataset.ex); if (c) openAssign(c);
});
function alertMsg(t) { $("team-msg").textContent = t; }

// ---------- Team der Putzfirma ----------

async function loadTeam() {
  try { team = (await api("?action=team")).cleaners ?? []; } catch (e) { $("team").innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  const f = $("plan-filter"), keep = f.value;
  f.innerHTML = `<option value="">Alle anzeigen</option><option value="0">Noch nicht zugeteilt</option>` + team.map((m) => `<option value="${m.id}">Plan von ${esc(m.name)}</option>`).join("");
  f.value = [...f.options].some((o) => o.value === keep) ? keep : "";
  const count = (id) => (data?.cleaning ?? []).filter((c) => c.cleanerId === id).length;
  $("team").innerHTML = team.map((m) => `<div class="row trow"><div class="t">${esc(m.name)}<small>${count(m.id) === 1 ? "1 Reinigung" : count(m.id) + " Reinigungen"} zugeteilt${m.phone ? " · " + esc(m.phone) : ""}</small></div><button type="button" class="btn" data-plan="${m.id}">Monatsplan</button><button type="button" class="btn" data-cal="${m.id}">Bearbeiten</button></div>`).join("") || '<p class="empty">Noch niemand angelegt.</p>';
  renderPlan();
}
$("team-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const b = e.submitter || $("team-form").querySelector("button"); b.disabled = true;
  try { await api("?action=team_add", { method: "POST", body: JSON.stringify({ name: $("tm-name").value, phone: $("tm-phone").value }) }); $("tm-name").value = ""; $("tm-phone").value = ""; alertMsg(""); await loadTeam(); }
  catch (err) { alertMsg(err.message); } finally { b.disabled = false; }
});
$("team").addEventListener("click", (e) => {
  const b = e.target.closest("[data-cal]"); if (b) return showMember(Number(b.dataset.cal));
  const p = e.target.closest("[data-plan]"); if (!p) return;
  $("plan-filter").value = p.dataset.plan; planMode = "kal"; renderPlan();
  $("plan-cal").scrollIntoView({ block: "start", behavior: "smooth" });
});
function showMember(id) {
  const m = team.find((x) => x.id === id); if (!m) return;
  const webcal = m.ics.replace(/^https:/, "webcal:");
  const text = `Hallo ${m.name}, hier ist dein Reinigungskalender für die KoDi-Ferienwohnungen. Einmal abonnieren, dann siehst du deine Einsätze immer aktuell im Handy-Kalender:\n${m.ics}`;
  const ph = String(m.phone || "").replace(/[^\d+]/g, "").replace(/^00/, "+").replace(/^0/, "+49").replace(/^\+/, "");
  $("dlg-body").innerHTML = `<h2>${esc(m.name)}</h2>
    <form id="tm-edit" class="pf"><label>Name<input type="text" id="te-name" maxlength="60" required value="${esc(m.name)}"></label><label>Handynummer (für WhatsApp)<input type="tel" id="te-phone" maxlength="40" placeholder="z. B. 0151 12345678" value="${esc(m.phone || "")}"></label><button class="btn pri" type="submit">Speichern</button><p class="msg" id="te-msg"></p></form>
    <h3>Kalender-Link</h3><p class="sub">Persönlicher Kalender mit allen Reinigungen, die ${esc(m.name)} zugeteilt sind. Er aktualisiert sich von selbst.</p>
    <div class="dlg-act"><a class="btn pri" target="_blank" rel="noopener" href="https://wa.me/${ph}?text=${encodeURIComponent(text)}">Per WhatsApp schicken</a><button type="button" class="btn" id="cal-copy">Link kopieren</button></div>
    <p class="msg" id="cal-msg"></p>
    <h3>So abonniert ${esc(m.name)} den Kalender</h3>
    <p class="sub"><b>Android / Google Kalender:</b> Am Computer oder im Handy-Browser calendar.google.com öffnen, links bei „Weitere Kalender“ auf + tippen, „Per URL“ wählen und den Link einfügen. Danach erscheint er auch in der Kalender-App auf dem Handy (in den Einstellungen der App ggf. „Synchronisieren“ einschalten).</p>
    <p class="sub"><b>iPhone:</b> <a href="${esc(webcal)}">Diesen Link auf dem iPhone antippen</a> und „Abonnieren“ wählen.</p>
    <div class="danger"><button type="button" class="btn" id="tm-del">${esc(m.name)} entfernen</button><p class="msg" id="tm-msg"></p></div>`;
  $("dlg").showModal();
  $("tm-edit").addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = e.submitter; b.disabled = true;
    try {
      await api("?action=team_update", { method: "POST", body: JSON.stringify({ id, name: $("te-name").value, phone: $("te-phone").value }) });
      $("te-msg").textContent = "Gespeichert ✓"; await loadTeam(); renderPlan();
    } catch (err) { $("te-msg").textContent = err.message; } finally { b.disabled = false; }
  });
  $("cal-copy").addEventListener("click", async () => { try { await navigator.clipboard.writeText(m.ics); $("cal-msg").textContent = "Link kopiert."; } catch { $("cal-msg").textContent = m.ics; } });
  const del = $("tm-del"); let armed = false;
  del.addEventListener("click", async () => {
    if (!armed) { armed = true; del.textContent = "Wirklich entfernen? Nochmal tippen"; $("tm-msg").textContent = "Ihre Zuteilungen werden aufgehoben und der Kalender-Link funktioniert nicht mehr."; return; }
    del.disabled = true;
    try { await api("?action=team_remove", { method: "POST", body: JSON.stringify({ id }) }); (data.cleaning ?? []).forEach((c) => { if (c.cleanerId === id) c.cleanerId = null; }); $("dlg").close(); await loadTeam(); }
    catch (err) { $("tm-msg").textContent = err.message; del.disabled = false; }
  });
}

// ---------- Automatische Nachrichten ----------
let tplData = null;
const PH = ["Vorname", "Name", "Wohnung", "Anreise", "Abreise", "Nächte", "Personen", "Checkin", "Checkout", "Code"];
const deD = (d) => d ? String(d).slice(0, 10).split("-").reverse().join(".") : "";
// Du oder ihr: {für eine Person|für mehrere}, gewählt nach der Personenzahl der Buchung
const DUIHR_CHIP = '<button type="button" class="chip" data-ph="du|ihr">{du|ihr}</button>';
const DUIHR_HINT = "Du oder ihr: Schreib {Du kannst|Ihr könnt}. Bei einem Gast kommt der Teil vor dem Strich, bei mehreren der danach.";
function fillTpl(text, b, many = (b?.adults ?? 0) + (b?.children ?? 0) > 1) {
  text = String(text).replace(/\{([^{}|]*)\|([^{}|]*)\}/g, (_, one, more) => many ? more : one);
  if (!b) return text;
  const name = String(b["guest-name"] ?? "").trim(), first = String(b.firstname ?? "").trim() || name.split(/\s+/)[0] || "";
  const v = { Vorname: first, Name: name, Wohnung: short(b.apartment?.name), Anreise: deD(b.arrival), Abreise: deD(b.departure), "Nächte": String(Math.round((parse(b.departure) - parse(b.arrival)) / 864e5)), Personen: String((b.adults ?? 0) + (b.children ?? 0)), Checkin: b["check-in"] || "16:00", Checkout: b["check-out"] || "10:00", Code: tplData?.codes?.[String(b.apartment?.id)] ?? "" };
  return String(text).replace(/\{(Vorname|Name|Wohnung|Anreise|Abreise|Nächte|Personen|Checkin|Checkout|Code)\}/g, (_, k) => v[k] ?? "");
}
function whenTxt(t) {
  if (t.trigger === "booking") return "Sofort nach der Buchung";
  const n = Math.abs(t.day_offset || 0), ev = t.trigger === "arrival" ? "Anreise" : "Abreise";
  const d = n === 0 ? `Am ${ev}tag` : `${n} Tag${n > 1 ? "e" : ""} ${t.day_offset < 0 ? "vor" : "nach"} ${ev}`;
  return `${d} um ${t.send_hour ?? 10}:00 Uhr`;
}
const aptName = (id) => short((data?.apartments ?? []).find((a) => Number(a.id) === Number(id))?.name ?? id);
const aptsTxt = (t) => t.apartments?.length ? t.apartments.map(aptName).join(", ") : "Alle Wohnungen";
const chTxt = (t) => t.channels?.length ? t.channels.map((c) => CH[c]).join(", ") : "";
const dt = (s) => new Date(s).toLocaleString("de-DE", { weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
async function loadTpl() {
  try { tplData = await api("?action=tpl_list"); } catch (e) { $("tpls").innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  renderTpl();
}
function renderTpl() {
  const T = tplData.templates, name = (id) => T.find((t) => t.id === id)?.name ?? "Gelöschte Vorlage";
  $("tpl-note").hidden = T.some((t) => t.active);
  renderCodes();
  renderAr();
  $("tpls").innerHTML = T.map((t) => `<button type="button" class="row tpl" data-tpl="${t.id}"><div class="t">${esc(t.name)}<small>${esc(whenTxt(t))} · ${esc(aptsTxt(t))}${t.channels?.length ? " · " + esc(chTxt(t)) : ""}</small></div><span class="tag ${t.active ? "on" : "off"}">${t.active ? "Aktiv" : "Aus"}</span></button>`).join("") || '<p class="empty">Noch keine Vorlagen.</p>';
  $("tpl-plan").innerHTML = tplData.planned.map((p) => `<div class="row"><div class="t">${esc(name(p.tpl))}<small>${esc(dt(p.due))} · ${esc(p.guest ?? "")} · ${esc(short(p.apartment))}</small></div></div>`).join("") || '<p class="empty">Nichts geplant. Es werden nur eingeschaltete Vorlagen verschickt.</p>';
  $("tpl-hist").innerHTML = tplData.history.map((h) => `<div class="row"><div class="t">${esc(name(h.template_id))}<small>${esc(dt(h.sent_at))} · ${esc(h.guest ?? "Buchung " + h.booking_id)}${h.apartment ? " · " + esc(short(h.apartment)) : ""}</small></div>${h.ok ? '<span class="tag on">Gesendet</span>' : `<span class="tag same" title="${esc(h.error ?? "")}">Fehler</span>`}</div>`).join("") || '<p class="empty">Noch nichts gesendet.</p>';
}
// Schlüsselkasten-Codes je Wohnung (ersetzen {Code} in den Vorlagen)
// Inhaber: Karte auf der Vorlagen-Seite; Putzfirma: Karte oben in der Reinigung (codes-form-r)
function renderCodes(id = "codes-form", C = tplData?.codes ?? {}) {
  const flats = [...(data?.apartments ?? [])].sort((a, b) => (Number(String(a.name).match(/(\d+)\s*$/)?.[1]) || 9) - (Number(String(b.name).match(/(\d+)\s*$/)?.[1]) || 9));
  $(id).innerHTML = flats.map((f) => `<label class="fld">${esc(short(f.name))}<input name="${f.id}" value="${esc(C[f.id] ?? "")}" maxlength="20" inputmode="numeric" autocomplete="off" placeholder="z. B. 1234"></label>`).join("")
    + `<div class="tools"><button class="btn pri" type="submit">Codes speichern</button><span class="msg"></span></div>`;
}
async function loadCodesR() {
  $("codes-card-r").hidden = false;
  try { renderCodes("codes-form-r", (await api("?action=codes_get")).codes ?? {}); } catch (e) { $("codes-form-r").innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
for (const id of ["codes-form", "codes-form-r"]) $(id).addEventListener("submit", async (e) => {
  e.preventDefault();
  const codes = {}; for (const i of e.target.querySelectorAll("input")) codes[i.name] = i.value.trim();
  const m = e.target.querySelector(".msg"); m.textContent = "Speichere …";
  try { const r = await api("?action=codes_save", { method: "POST", body: JSON.stringify({ codes }) }); if (tplData) tplData.codes = r.codes; m.textContent = "Gespeichert ✓"; }
  catch (err) { m.textContent = err.message; }
});
function renderAr() {
  const R = tplData.replies ?? [], name = (id) => R.find((r) => r.id === id)?.name ?? "Gelöschte Antwort";
  $("ars").innerHTML = R.map((r) => `<button type="button" class="row tpl" data-ar="${r.id}"><div class="t">${esc(r.name)}<small>${esc(r.description)}</small></div><span class="tag ${r.active ? "on" : "off"}">${r.active ? "Aktiv" : "Aus"}</span></button>`).join("") || '<p class="empty">Noch keine automatischen Antworten.</p>';
  const H = tplData.arHist ?? [];
  $("ar-hist").innerHTML = H.length ? `<h3 style="margin:16px 0 4px">Zuletzt automatisch beantwortet</h3>` + H.map((h) => `<div class="row"><div class="t">${esc(name(h.reply_id))}<small>${esc(dt(h.sent_at))} · ${esc(h.guest ?? "Buchung " + h.booking_id)} · „${esc(String(h.guest_message ?? "").slice(0, 80))}“</small></div>${h.ok ? '<span class="tag on">Gesendet</span>' : `<span class="tag same" title="${esc(h.error ?? "")}">Fehler</span>`}</div>`).join("") : "";
}
$("ars").addEventListener("click", (e) => { const b = e.target.closest("[data-ar]"); if (b) showAr(tplData.replies.find((r) => r.id === Number(b.dataset.ar))); });
$("ar-new").addEventListener("click", () => showAr({ id: null, name: "", description: "Der Gast fragt nach …", bodies: { default: "Hey! 😊\n\n" }, active: false }));
function showAr(r) {
  if (!r) return;
  const flats = [...(data?.apartments ?? [])].sort((a, b) => (Number(String(a.name).match(/(\d+)\s*$/)?.[1]) || 9) - (Number(String(b.name).match(/(\d+)\s*$/)?.[1]) || 9));
  $("dlg-body").innerHTML = `<h2>${r.id ? "Automatische Antwort" : "Neue automatische Antwort"}</h2><p class="sub">Die KI prüft jede neue Gastnachricht. Passt sie eindeutig zur Beschreibung, geht deine Antwort sofort raus.</p>
    <form class="pf" id="ar-form">
      <label>Name<input type="text" id="a-name" value="${esc(r.name)}" maxlength="80" required></label>
      <label>Wann antworten? (Beschreibung für die KI)<input type="text" id="a-desc" value="${esc(r.description)}" maxlength="500" required></label>
      <label>Antwort für alle Wohnungen<textarea id="a-def" rows="7">${esc(r.bodies?.default ?? "")}</textarea></label>
      <details${flats.some((f) => r.bodies?.[f.id]) ? " open" : ""}><summary class="sub" style="cursor:pointer">Eigene Antwort je Wohnung (z. B. anderes WLAN-Passwort)</summary>
        ${flats.map((f) => `<label>${esc(short(f.name))} (leer = Antwort für alle)<textarea data-apt="${f.id}" rows="6">${esc(r.bodies?.[f.id] ?? "")}</textarea></label>`).join("")}</details>
      <details${["air", "bkg", "dir"].some((c) => r.bodies?.[c]) ? " open" : ""}><summary class="sub" style="cursor:pointer">Eigene Antwort je Buchungsportal (z. B. Wäsche bei Airbnb inklusive)</summary>
        ${[["air", "Airbnb"], ["bkg", "Booking.com"], ["dir", "Direktbuchung"]].map(([c, n]) => `<label>${n} (leer = Antwort für alle)<textarea data-ch="${c}" rows="6">${esc(r.bodies?.[c] ?? "")}</textarea></label>`).join("")}
        <p class="sub">Reihenfolge: Antwort der Wohnung, sonst des Portals, sonst für alle. Ist nichts passendes eingetragen, bekommst du einen Hinweis zum selbst Antworten.</p></details>
      <div class="chips">${PH.map((p) => `<button type="button" class="chip" data-ph="${p}">{${p}}</button>`).join("")}${DUIHR_CHIP}</div>
      <p class="sub">${DUIHR_HINT}</p>
      <label class="chkl act"><input type="checkbox" id="a-active"${r.active ? " checked" : ""}> Aktiv: automatisch antworten</label>
      <div class="dlg-act"><button class="btn pri" type="submit">Speichern</button><button type="button" class="btn" data-close>Abbrechen</button></div>
      ${r.id ? '<div class="danger"><button type="button" class="btn" id="a-del">Antwort löschen</button></div>' : ""}
      <p class="msg" id="a-msg"></p>
    </form>`;
  $("dlg").classList.add("wide");
  let last = $("a-def");
  $("ar-form").addEventListener("focusin", (e) => { if (e.target.tagName === "TEXTAREA") last = e.target; });
  $("dlg-body").querySelector(".chips").addEventListener("click", (e) => {
    const c = e.target.closest("[data-ph]"); if (!c) return;
    const s = last.selectionStart ?? last.value.length; last.setRangeText(`{${c.dataset.ph}}`, s, last.selectionEnd ?? s, "end"); last.focus();
  });
  $("ar-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = e.submitter; b.disabled = true; $("a-msg").textContent = "Speichere …";
    const bodies = { default: $("a-def").value }; document.querySelectorAll("[data-apt]").forEach((t) => { bodies[t.dataset.apt] = t.value; }); document.querySelectorAll("[data-ch]").forEach((t) => { bodies[t.dataset.ch] = t.value; });
    try { await api("?action=ar_save", { method: "POST", body: JSON.stringify({ id: r.id, name: $("a-name").value, description: $("a-desc").value, bodies, active: $("a-active").checked }) }); $("dlg").close(); await loadTpl(); }
    catch (err) { $("a-msg").textContent = err.message; b.disabled = false; }
  });
  const del = $("a-del"); let armed = false;
  if (del) del.addEventListener("click", async () => {
    if (!armed) { armed = true; del.textContent = "Wirklich löschen? Nochmal tippen"; return; }
    del.disabled = true;
    try { await api("?action=ar_delete", { method: "POST", body: JSON.stringify({ id: r.id }) }); $("dlg").close(); await loadTpl(); }
    catch (err) { $("a-msg").textContent = err.message; del.disabled = false; }
  });
  $("dlg").showModal();
}
$("tpls").addEventListener("click", (e) => { const b = e.target.closest("[data-tpl]"); if (b) showTpl(tplData.templates.find((t) => t.id === Number(b.dataset.tpl))); });
$("tpl-new").addEventListener("click", () => showTpl({ id: null, name: "", trigger: "arrival", day_offset: -1, send_hour: 18, apartments: null, channels: null, body: "Hallo {Vorname},\n\n", active: false }));
$("dlg").addEventListener("close", () => $("dlg").classList.remove("wide"));
function showTpl(t) {
  if (!t) return;
  const flats = [...(data?.apartments ?? [])].sort((a, b) => (Number(String(a.name).match(/(\d+)\s*$/)?.[1]) || 9) - (Number(String(b.name).match(/(\d+)\s*$/)?.[1]) || 9));
  const offs = []; for (let i = -14; i <= 14; i++) offs.push(i);
  const offTxt = (i) => i === 0 ? "am Tag selbst" : `${Math.abs(i)} Tag${Math.abs(i) > 1 ? "e" : ""} ${i < 0 ? "vorher" : "danach"}`;
  $("dlg-body").innerHTML = `<h2>${t.id ? "Vorlage bearbeiten" : "Neue Vorlage"}</h2><p class="sub">Platzhalter wie {Vorname} werden beim Versand automatisch ersetzt.</p>
    <form class="pf" id="tpl-form">
      <label>Name<input type="text" id="t-name" value="${esc(t.name)}" maxlength="80" required></label>
      <label>Zeitpunkt<select id="t-trig"><option value="booking">Sofort nach der Buchung</option><option value="arrival">Rund um die Anreise</option><option value="departure">Rund um die Abreise</option></select></label>
      <div class="two" id="t-when"><label>Tag<select id="t-off">${offs.map((i) => `<option value="${i}">${offTxt(i)}</option>`).join("")}</select></label><label>Uhrzeit<select id="t-hour">${Array.from({ length: 24 }, (_, h) => `<option value="${h}">${h}:00 Uhr</option>`).join("")}</select></label></div>
      <fieldset><legend>Wohnungen (keine Auswahl = alle)</legend>${flats.map((f) => `<label class="chkl"><input type="checkbox" name="t-apt" value="${f.id}"${t.apartments?.map(Number).includes(Number(f.id)) ? " checked" : ""}> ${esc(short(f.name))}</label>`).join("")}</fieldset>
      <fieldset><legend>Buchungsportale (keine Auswahl = alle)</legend>${["air", "bkg", "dir"].map((c) => `<label class="chkl"><input type="checkbox" name="t-ch" value="${c}"${t.channels?.includes(c) ? " checked" : ""}> ${CH[c]}</label>`).join("")}</fieldset>
      <label>Text<textarea id="t-body" rows="12" required>${esc(t.body)}</textarea></label>
      <div class="chips">${PH.map((p) => `<button type="button" class="chip" data-ph="${p}">{${p}}</button>`).join("")}${DUIHR_CHIP}</div>
      <p class="sub">${DUIHR_HINT}</p>
      <details class="prev" open><summary>Vorschau${tplData?.sample ? " mit der Buchung von " + esc(tplData.sample["guest-name"]) : ""}</summary><label class="chkl"><input type="checkbox" id="t-many"> Mehrere Gäste</label><div class="m" id="t-prev"></div></details>
      <label class="chkl act"><input type="checkbox" id="t-active"${t.active ? " checked" : ""}> Aktiv: automatisch an Gäste senden</label>
      <p class="sub" id="t-warn" hidden>Achtung: Ist dieselbe Nachricht noch in Smoobu eingeschaltet, bekommt der Gast sie doppelt. Es werden nur Nachrichten verschickt, die ab jetzt fällig werden.</p>
      <div class="dlg-act"><button class="btn pri" type="submit">Speichern</button><button type="button" class="btn" data-close>Abbrechen</button></div>
      ${t.id ? '<div class="danger"><button type="button" class="btn" id="t-del">Vorlage löschen</button></div>' : ""}
      <p class="msg" id="t-msg"></p>
    </form>`;
  $("dlg").classList.add("wide");
  $("t-trig").value = t.trigger; $("t-off").value = String(t.day_offset ?? 0); $("t-hour").value = String(t.send_hour ?? 10);
  const upd = () => { $("t-when").hidden = $("t-trig").value === "booking"; $("t-prev").textContent = fillTpl($("t-body").value, tplData?.sample, $("t-many").checked); $("t-warn").hidden = !$("t-active").checked || t.active; };
  const smp = tplData?.sample; $("t-many").checked = (smp?.adults ?? 0) + (smp?.children ?? 0) > 1;
  ["t-trig", "t-body", "t-active", "t-many"].forEach((id) => $(id).addEventListener("input", upd)); $("t-active").addEventListener("change", upd); upd();
  $("dlg-body").querySelector(".chips").addEventListener("click", (e) => {
    const c = e.target.closest("[data-ph]"); if (!c) return;
    const ta = $("t-body"), s = ta.selectionStart ?? ta.value.length, txt = `{${c.dataset.ph}}`;
    ta.setRangeText(txt, s, ta.selectionEnd ?? s, "end"); ta.focus(); upd();
  });
  $("tpl-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = e.submitter; b.disabled = true; $("t-msg").textContent = "Speichere …";
    const body = { id: t.id, name: $("t-name").value, trigger: $("t-trig").value, day_offset: Number($("t-off").value), send_hour: Number($("t-hour").value), apartments: [...document.querySelectorAll("[name=t-apt]:checked")].map((x) => Number(x.value)), channels: [...document.querySelectorAll("[name=t-ch]:checked")].map((x) => x.value), body: $("t-body").value, active: $("t-active").checked };
    try { await api("?action=tpl_save", { method: "POST", body: JSON.stringify(body) }); $("dlg").close(); await loadTpl(); }
    catch (err) { $("t-msg").textContent = err.message; b.disabled = false; }
  });
  const del = $("t-del"); let armed = false;
  if (del) del.addEventListener("click", async () => {
    if (!armed) { armed = true; del.textContent = "Wirklich löschen? Nochmal tippen"; return; }
    del.disabled = true;
    try { await api("?action=tpl_delete", { method: "POST", body: JSON.stringify({ id: t.id }) }); $("dlg").close(); await loadTpl(); }
    catch (err) { $("t-msg").textContent = err.message; del.disabled = false; }
  });
  $("dlg").showModal();
}

// ---------- Nachrichten ----------
$("inbox-f").addEventListener("click", (e) => { const b = e.target.closest("button[data-f]"); if (b) { inboxF = b.dataset.f; render(); } });
$("threads").addEventListener("click", (e) => {
  const b = e.target.closest(".th"); if (!b) return;
  const id = Number(b.dataset.id), t = data.threads.threads.find((x) => x.booking?.id === id);
  openConv(id, t?.booking?.guest_name, t?.apartment?.name);
});
// Daniel 24.12.2026: am Handy ist der offene Chat ein eigener Schritt im Verlauf,
// damit Zurückwischen zur Liste im Posteingang führt und nicht zur Startseite
const phone = matchMedia("(max-width:860px)");
let listY = 0; // Scrollposition der Liste vor dem Öffnen
function closeConv() {
  const box = document.querySelector(".inbox"); if (!box.classList.contains("open")) return;
  box.classList.remove("open");
  if ($("dlg").open) $("dlg").close();
  if (phone.matches) scrollTo(0, listY);
}
addEventListener("popstate", () => {
  const c = history.state?.chat; // nicht e.state: location.hash löst ebenfalls popstate aus
  if (!c) { closeConv(); return; }
  const box = document.querySelector(".inbox"); if (box.classList.contains("open") && cur === c.id) return;
  if (cur === c.id) { box.classList.add("open"); scrollTo(0, 0); } else openConv(c.id, c.name, c.apt);
});
// Nach dem Neuladen ist kein Chat offen, der alte Eintrag im Verlauf zählt dann als Liste
if (history.state?.chat) history.replaceState(null, "");
async function openConv(id, name, apt) {
  // Vor dem Umbau der Seite: das iPhone zeigt beim Wischen ein Bild vom Stand vor diesem Schritt
  if (phone.matches) {
    const st = { chat: { id, name: String(name || ""), apt: String(apt || "") } };
    if (history.state?.chat) history.replaceState(st, "");
    else { listY = $("v-posteingang").classList.contains("on") ? scrollY : 0; history.pushState(st, ""); }
  }
  cur = id;
  if ((data.unread ?? []).includes(id)) { data.unread = data.unread.filter((x) => x !== id); render(); }
  document.querySelectorAll(".th").forEach((x) => x.classList.toggle("on", Number(x.dataset.id) === id));
  document.querySelector(".inbox").classList.add("open"); scrollTo(0, 0);
  // Daniel 22.12.2026: im Chat sofort sehen, welche Wohnung und welcher Zeitraum; Name öffnet die Buchungsdetails
  // Daniel 23.12.2026: Aufbau wie der Chat bei Airbnb (Kopf mittig, Gruppen mit Uhrzeit, Eingabe unten)
  const bk = (data.bookings ?? []).find((x) => x.id === id);
  const aptName = short(bk?.apartment?.name || apt), str = street(bk?.apartment?.name || apt);
  const where = esc(aptName) + (str && str !== aptName ? ` · ${esc(str)}` : "");
  let stay = "";
  if (bk) {
    const a = diff(bk.arrival), d = diff(bk.departure), n = nights(bk), g = (bk.adults || 0) + (bk.children || 0);
    const st = d < 0 ? "abgereist" : a > 0 ? (a === 1 ? "reist morgen an" : `reist in ${a} Tagen an`) : a === 0 ? "reist heute an" : d === 0 ? "reist heute ab" : "ist gerade da";
    stay = `<span class="ln">${n} ${n === 1 ? "Nacht" : "Nächte"}${g ? ` · ${g} ${g === 1 ? "Gast" : "Gäste"}` : ""} · <span class="st${d < 0 || a > 0 ? "" : " now"}">${esc(st)}</span></span>`;
  }
  const who = `<span class="av" aria-hidden="true">${esc(initials(name))}</span><span class="nm">${bk ? `<span class="chb ${chan(bk)}">${{ air: "Airbnb", bkg: "Booking", dir: "Direkt", blk: "Sperre" }[chan(bk)]}</span>` : ""}${esc(name)}</span><span class="ln">${bk ? esc(fmtStay(bk.arrival, bk.departure)) + " • " : ""}${where}</span>${stay}`;
  $("conv").innerHTML = `<header><button type="button" class="back" id="back" aria-label="Alle Unterhaltungen"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H4M11 5l-7 7 7 7"/></svg></button>
  ${bk ? `<button type="button" class="who" data-details title="Buchungsdetails öffnen">${who}</button><button type="button" class="det" data-details>Details</button>` : `<div class="who">${who}</div>`}</header>
  <div class="msgs" id="msgs"><p class="empty">Lade Nachrichten …</p></div>
  <div class="ai"><p class="msg" id="send-msg" role="status"></p><button type="button" class="ki" id="suggest" aria-label="KI-Vorschlag einfügen" title="KI-Vorschlag einfügen"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 5l1.8 5.2L17 12l-5.2 1.8L10 19l-1.8-5.2L3 12l5.2-1.8zM18.5 3v4M16.5 5h4"/></svg>KI</button><textarea id="reply" rows="1" aria-label="Antwort schreiben" placeholder="Schreibe eine Nachricht …"></textarea><button type="button" class="go" id="send" aria-label="Senden" title="Senden" disabled><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button></div>`;
  convName = String(name || "");
  try {
    const m = await api("?action=messages&onlyRelatedToGuest=false&booking=" + id);
    if (cur !== id) return; // inzwischen anderer Chat geöffnet
    convList = (m.messages ?? []).slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    drawMsgs();
  } catch (err) { if (cur === id) $("msgs").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}
let convList = [], convName = "";
const initials = (n) => { const w = String(n || "").trim().split(/\s+/).filter(Boolean); return ((w[0]?.[0] || "?") + (w.length > 1 ? w[w.length - 1][0] : "")).toUpperCase(); };
const fmtStay = (a, d) => { const x = parse(a), y = parse(d), o = { day: "numeric", month: "short" }; return x.getMonth() === y.getMonth() && x.getFullYear() === y.getFullYear() ? `${x.getDate()}.–${fmt(y, o)}` : `${fmt(x, o)} – ${fmt(y, o)}`; };
// Nachrichten nach Tag und Absender bündeln: Uhrzeit nur einmal je Gruppe, Kürzel des Gastes an der letzten Blase
function drawMsgs() {
  const mins = (s) => Number(s.slice(11, 13)) * 60 + Number(s.slice(14, 16));
  const groups = [];
  convList.forEach((x) => {
    const at = String(x.createdAt || ""), me = x.type === 2, g = groups[groups.length - 1];
    if (g && g.me === me && g.day === at.slice(0, 10) && mins(at) - g.last <= 10) { g.items.push(x); g.last = mins(at); }
    else groups.push({ me, day: at.slice(0, 10), time: at.slice(11, 16), last: mins(at), items: [x] });
  });
  let prev = "";
  $("msgs").innerHTML = groups.map((g) => {
    const n = g.day ? diff(g.day) : 0;
    const sep = g.day && g.day !== prev ? `<div class="day">${n === 0 ? "Heute" : n === -1 ? "Gestern" : esc(fmt(parse(g.day), { weekday: "long", day: "numeric", month: "long" }))}</div>` : "";
    prev = g.day;
    return `${sep}<div class="mg${g.me ? " me" : ""}"><div class="by">${g.me ? '<span class="vh">Du </span>' : `<b>${esc(convName.trim().split(/\s+/)[0] || "Gast")}</b> `}${esc(g.time)}</div>${g.items.map((x) => `<div class="m">${esc(String(x.message ?? "").trim().replace(/\n\s*\n\s*\n+/g, "\n\n"))}</div>`).join("")}${g.me ? "" : `<span class="av" aria-hidden="true">${esc(initials(convName))}</span>`}</div>`;
  }).join("") || '<p class="empty">Noch keine Nachrichten.</p>';
  $("msgs").scrollTop = 1e9;
}
// Eingabefeld wächst mit dem Text, der Pfeil wird erst mit Text aktiv
function fitReply() {
  const r = $("reply"); r.style.height = "auto"; r.style.height = r.scrollHeight + "px";
  $("send").disabled = !r.value.trim();
}
$("conv").addEventListener("input", (e) => { if (e.target.id === "reply") fitReply(); });
// Handy: Chat füllt den sichtbaren Bereich, auch wenn die Tastatur offen ist (iPhone verkleinert die Seite dabei nicht)
if (window.visualViewport) {
  const vv = window.visualViewport, fit = () => {
    const st = document.documentElement.style, box = $("msgs"), end = box && box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    st.setProperty("--vvh", vv.height + "px"); st.setProperty("--vvt", vv.offsetTop + "px");
    document.body.classList.toggle("kb", innerHeight - vv.height > 120);
    if (end) box.scrollTop = 1e9;
  };
  vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit); fit();
}
$("conv").addEventListener("click", async (e) => {
  const btn = e.target.closest("button"); if (!btn) return;
  if (btn.id === "back") { if (history.state?.chat) history.back(); else closeConv(); return; }
  if (btn.hasAttribute("data-details")) { showBooking(cur); return; }
  const id = cur, here = () => cur === id && btn.isConnected;
  if (btn.id === "suggest") {
    btn.disabled = true; $("send-msg").textContent = "KI schreibt einen Vorschlag …";
    try {
      const r = await api("?action=suggest", { method: "POST", body: JSON.stringify({ booking: id }) });
      if (!here()) return;
      $("reply").value = r.reply || ""; fitReply(); $("send-msg").textContent = "Vorschlag eingefügt. Bitte prüfen und dann senden.";
    } catch (err) { if (here()) $("send-msg").textContent = err.message; }
    btn.disabled = false; return;
  }
  if (btn.id !== "send") return;
  const text = $("reply").value.trim(); if (!text) return;
  btn.disabled = true; $("reply").readOnly = true; $("send-msg").textContent = "Sende …";
  try {
    await api("?action=send", { method: "POST", body: JSON.stringify({ booking: id, text }) });
    if (!here()) return;
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    convList.push({ type: 2, message: text, createdAt: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}` });
    drawMsgs(); $("msgs").insertAdjacentHTML("beforeend", '<div class="sent">Gesendet</div>'); $("msgs").scrollTop = 1e9;
    $("reply").value = ""; $("send-msg").textContent = "";
  } catch (err) { if (here()) $("send-msg").textContent = "Nicht gesendet: " + err.message; }
  if (here()) { $("reply").readOnly = false; fitReply(); }
});

// ---------- Anfragen und Meldungen ----------
const KIND = { new: ["new", "Neue Buchung"], cancel: ["cx", "Storniert"], update: ["new", "Buchung geändert"], time_request: ["req", "Zeit-Anfrage"] };
async function loadEvents() {
  try {
    const r = await api("?action=events");
    // Daniel 25.12.2026: keine Stornos, Buchungen nur wenn die Anreise beim Eingang höchstens 3 Tage entfernt war (wie der Push in smoobu-webhook)
    const lead = (x) => { const c = new Date(x.created_at); c.setHours(0, 0, 0, 0); return Math.round((parse(x.arrival) - c) / 864e5); };
    const ev = (r.events ?? []).filter((x) => x.kind === "time_request" || (x.kind !== "cancel" && x.arrival && lead(x) <= 3 && diff(x.departure) >= -1));
    $("events").innerHTML = ev.map((x) => {
      const [k, label] = KIND[x.kind] || ["new", x.kind];
      const when = new Date(x.created_at).toLocaleString("de-DE", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
      const stay = x.arrival ? `${fmtS(x.arrival)} bis ${fmtS(x.departure)} · ${x.guests ?? "?"} Pers.` : "";
      let body = "";
      if (x.kind === "time_request") {
        const what = x.time_type === "checkout" ? "Check-out" : "Check-in";
        body = `<div class="q">${esc(x.guest_message)}${x.requested_time ? `<br><small>Gewünscht: ${esc(what)} ${esc(x.requested_time)} Uhr</small>` : ""}</div>`;
        if (x.status === "open") body += `<div class="act" data-id="${esc(x.id)}"><label>${esc(what)} um <input type="time" value="${esc((x.requested_time || "").padStart(5, "0"))}"></label><button class="btn pri" type="button" data-ok="1">Passt</button><input type="text" placeholder="Notiz (optional), z. B. erst ab 13 Uhr"><button class="btn" type="button" data-ok="0">Passt nicht</button><small class="sub" style="flex-basis:100%">Der Gast bekommt 10 Minuten danach automatisch eine Antwort.</small></div>`;
        else body += `<div><span class="tag ${x.status === "accepted" ? "ok" : "no"}">${x.status === "accepted" ? `Bestätigt: ${esc(what)} ${esc(x.requested_time)} Uhr, in Smoobu eingetragen` : x.status === "done" ? "Erledigt" : "Abgelehnt"}</span>${x.answer_note ? ` <small>${esc(x.answer_note)}</small>` : ""}</div>`;
      }
      // Daniel 22.12.2026: Inhaber kommt per Klick in den Chat, in dem der Gast gefragt hat
      const chat = role === "owner" && x.booking_id ? `<button type="button" class="btn ev-chat" data-chat="${esc(x.booking_id)}">Chat ansehen</button>` : "";
      return `<div class="ev"><div class="h"><span class="tag ${k}">${esc(label)}</span><b>${esc(short(x.apartment))}</b><small>${esc(stay)}</small><small style="margin-left:auto">${esc(when)}</small></div>${body}${chat}</div>`;
    }).join("") || '<p class="empty">Keine Anfragen oder kurzfristigen Buchungen in den letzten drei Wochen.</p>';
  } catch (e) { $("events").innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
$("events").addEventListener("click", async (e) => {
  const c = e.target.closest("button[data-chat]");
  if (c) { const id = Number(c.dataset.chat), bk = (data?.bookings ?? []).find((x) => Number(x.id) === id); location.hash = "posteingang"; openConv(id, bk?.["guest-name"] ?? "Gast", bk?.apartment?.name ?? ""); return; }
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

// ---------- Neue Version automatisch laden (wichtig für die App auf dem Home-Bildschirm) ----------
const MY_V = (document.querySelector('script[src*="app.js"]')?.src.match(/v=(\d+)/) || [])[1];
async function checkUpdate() {
  try {
    const t = await (await fetch("index.html?check=" + Date.now(), { cache: "no-store" })).text();
    const v = (t.match(/app\.js\?v=(\d+)/) || [])[1];
    if (v && MY_V && v !== MY_V && !document.querySelector("dialog[open]")) location.replace(location.pathname + "?v=" + v + location.hash);
  } catch {}
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { newDay(); checkUpdate(); } });
setInterval(() => { newDay(); checkUpdate(); }, 10 * 60 * 1000);
checkUpdate();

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
