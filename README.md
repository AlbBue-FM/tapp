# TAPP

Passend | Präzise | Praktisch

Schlichte Aufgaben-App für den Arbeitsalltag. Statische Web-App (index.html, app.css, app.js), ohne Framework und ohne Build-Schritt, als App installierbar (PWA).

**Keine Daten im Code.** Die Aufgaben liegen im Browser und, wenn verbunden, als `tasks.json` in einem privaten Daten-Repository. Repository und Token trägt man je Gerät unter «Einstellungen» ein; sie bleiben im Browser.

**Token:** fein abgestimmt, nur das Daten-Repository, Berechtigung «Contents: Read and write».

**Abgleich:** pro Aufgabe zusammengeführt, die jüngere Fassung gewinnt; Gelöschtes bleibt 90 Tage als Grabstein. Abgleich beim Öffnen, beim Zurückkehren, 1,5 Sekunden nach jeder Änderung und alle 2 Minuten; bei Konflikt (409) neu holen, mischen, noch einmal schreiben.

**Neue Version:** bei jeder Änderung an CSS oder JS die Nummer hinter `?v=` in `index.html` erhöhen.
