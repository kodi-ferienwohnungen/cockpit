// Service Worker: zeigt Push-Benachrichtigungen und öffnet beim Antippen das Cockpit.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
// Putzfirma kennt die Wohnungen unter den Straßennamen
const STREET = [[/(la\s+)?for[eêè]t(\s*No\.?°?\s*\d)?/gi, "Jürgenohl"], [/(le\s+)?soleil(\s*No\.?°?\s*\d)?/gi, "Marktstraße"], [/(la\s+)?barr[eèé]t(\s*No\.?°?\s*\d)?/gi, "Schilderstraße"]];
async function myRole() { try { const r = await (await caches.open("kodi-meta")).match("role"); return r ? await r.text() : ""; } catch { return ""; } }
self.addEventListener("push", (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(myRole().then((role) => {
    let title = d.title || "KoDi Cockpit", body = d.body || "";
    if (role === "cleaning" || role === "cleaner") for (const [r, s] of STREET) { title = title.replace(r, s); body = body.replace(r, s); }
    return self.registration.showNotification(title, { body, icon: "icon-192.png", badge: "icon-192.png", data: { url: d.url || "./" } });
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "./", self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    for (const c of cs) if (c.url.startsWith(self.registration.scope)) { c.navigate(url); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
