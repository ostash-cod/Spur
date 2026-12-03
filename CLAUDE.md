# Spur – Hinweise für Claude

Spur ist die Zeiterfassung von Wladi (Ostash: Fliesen, Trockenbau, Renovierungen, Pöcking).
Mitarbeiter: Mykhaylo (Mischa) und Serhii (Sergii).

## So mit Wladi sprechen
- Deutsch in kurzen, einfachen Sätzen. Fachwörter nur mit Erklärung.
- Fragen sammeln und in einer Nachricht stellen.

## Wo das Wissen liegt (nur bei Bedarf lesen, nicht alles auf einmal)
- **Zentrale:** Google Drive `Zentrale/PROJEKTE.md` – alle Projekte, Wiedervorlage, Lexware-Stand.
- **Wer, was, wohin:** Google Drive `Zentrale/Ich und Firma/` – `WLADI.md` (Person, Sprache, Diktierfehler), `FIRMA.md` (Team, Preise), `ZIELE.md`, `TECHNIK.md` (wo liegt was).
- **Wer ist Wladi, Firma, Ziele, Technik:** Google Drive `Zentrale/Ich und Firma/` (WLADI.md, FIRMA.md, ZIELE.md, TECHNIK.md).
- **Aufträge und Briefe zwischen Chats:** Google Drive `Spur App/` (z. B. `an-spur-chat.md`, `an-werkstatt.md`, `auftrag-*.md`).
- **Agenten** (Info, Akquise, Bau, Beleg): laufen in Claude Code am PC, Ordner `Agentenwerkstatt` mit eigener `CLAUDE.md`. Von hier aus nicht erreichbar.
- Älterer Auftrag im Repo: `claude/`.

## Aufbau
- `server/` – Node.js 22, SQLite. Tests: `cd server && npm install && npm test`
- `desktop/` – Browser-Oberfläche (vom Server ausgeliefert)
- `android/` – Handy-App (Kotlin, Jetpack Compose)
- `e2e/` – Playwright-Tests
- Lexware: Kunden haben `lexware_id`, Import der Kundenliste (neue Kunden „ruhend“).
- Agenten-Zugang nur lesend: `/api/agent/*` mit widerrufbarem Schlüssel (`server/src/agent.js`).

## Regeln
- Keine Passwörter, API-Schlüssel oder Signaturschlüssel ins Repo.
- GPS-Rohpunkte bleiben auf dem Handy; der Chef sieht nur abgegebene Tage.
