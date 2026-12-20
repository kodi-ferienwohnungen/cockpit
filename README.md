# KoDi Cockpit

Eigene Oberfläche für die Ferienwohnungen auf Basis von Smoobu. Airbnb und Booking.com laufen weiter über Smoobu.

- Oberfläche: statische Seite (GitHub Pages), Login über Supabase Auth (E-Mail-Link)
- Daten: Supabase Edge Function `cockpit` ruft die Smoobu-API signiert (HMAC) auf. Der Smoobu-Schlüssel liegt nur als Secret in Supabase.
- Rollen (`app_metadata.role`): `owner` sieht alles, `cleaning` nur den Reinigungsplan ohne Gästedaten.
