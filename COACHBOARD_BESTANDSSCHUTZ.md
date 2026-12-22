# CoachBoard – Bestandsschutz für neun Auth-Konten

Stand 22. Dezember 2026 auf `test/email-bestaetigung` · Firebase-Projekt `coachboarddb`

**9 Konten geprüft, 9 Ergänzungen vorgesehen, 0 produktive Änderungen ausgeführt.** Die Freigabe zur Ausführung steht aus. Dieser Bericht ersetzt die frühere, profilabhängige Migrationsanleitung.

## Prüfgrundlage und Grenze der Zusage

Der lesende Abgleich über die vorhandene Firebase-CLI-Anmeldung ergab neun aktive Auth-Konten mit Passwortanmeldung. Alle neun haben `emailVerified=false`. Bei keinem war `legacy_verified` gesetzt. Alle neun Identitäten stimmen mit dem zuvor erhobenen Bestand überein. Verglichen wurden die Auth-UID, die von Firebase gelieferte Erstellungszeit und die E-Mail-Adresse. Die Zuordnung zu einem Profil war kein Aufnahmekriterium.

| Fälle im privaten Plan | Anzahl | Vorhandene Berechtigung und Auswirkung |
| --- | ---: | --- |
| B01 | 1 | Bestehender Admin-Claim bleibt unverändert. |
| B02, B03, B04, B07 | 4 | Kein passendes UID-Profil. Der Bestandsschutz gilt auch hier. Die Anwendung benötigt für die Bibliothek weiterhin ein zugeordnetes Profil. |
| B05, B06 | 2 | Die Profilfelder nennen Trainer bzw. Admin. Ohne entsprechenden Rollen-Claim gelten weiterhin Spielerrechte. |
| B08, B09 | 2 | Bestehende Spielerprofile ohne Rollen-Claim bleiben unverändert. |

Die Fallnummer ist die Position in der festen Liste, beginnend mit B01. Auf produktive Anmeldungen, das Öffnen produktiver Bestätigungslinks oder Passwort-Resets wurde verzichtet. Es gab keine Registrierung und keinen Mailversand in Produktion.

**Keiner der neun Benutzer muss wegen der E-Mail-Umstellung sein Passwort wechseln, sich neu registrieren oder einen Link öffnen.** Das gilt nach erfolgreicher Migration und Verwendung eines frischen ID-Tokens. Die Benutzeroberfläche verlangt weiterhin die reguläre manuelle Anmeldung. In der Simulation passierten alle neun die E-Mail-Prüfung. Bei vier Konten verhindert anschließend die bereits fehlende Profilzuordnung die Nutzung der Bibliothek. Für diese vier Konten gibt es keinen Nachweis eines bislang funktionierenden Bibliothekszugangs. Die Migration ändert daran nichts.

Für diese vier Fälle wurden keine passenden UID- oder E-Mail-Verknüpfungen gefunden. Die zehn alten Profile ohne UID enthalten keine E-Mail-Adresse. Zehn der 46 Trainings verweisen auf zwei fehlende Profildokumente. Ein Name oder ein Rollenfeld beim Training belegt keine Identität. Etwaige Korrekturen von Profilen, Rollen oder Eigentümern sind eine getrennte Entscheidung des Vereins. Der Bestandsschutz setzt solche Änderungen nicht voraus.

## Festgeschriebener Plan

- Die private UID-Liste liegt im Arbeitsordner unter `.firebase/coachboard-bestand-v3.json`. Sie ist von Git ausgeschlossen, schreibgeschützt und über die Windows-Dateirechte auf das Benutzerkonto des Eigentümers beschränkt. Keine Kopie in Git, Tickets oder öffentliche Verzeichnisse stellen.
- Als exklusive Grenze wurde der im Vorab-Audit verwendete Zeitpunkt `2026-12-21T00:00:00.000Z` übernommen. Er umfasst alle neun vorgefundenen Konten. Zusätzlich ist der konkrete Bestand festgeschrieben. Ein späterer Stichtag, ein Ersatzkonto, ein weiterer Eintrag oder eine andere Reihenfolge werden abgewiesen.
- Der SHA-256-Prüfwert des kompakten JSON-Objekts im Schema 3 lautet `4fca1ac8e645464274a976ae3b903971073bab2a6624d84c22ec98b946f8f18c`. Der Wert bezieht sich auf das eingelesene Planobjekt ohne Einrückung. Er ist im serverseitigen Migrationsmodul hinterlegt. Die Datei enthält die neun UIDs und Prüfwerte, keine Klartext-E-Mail-Adressen, Passwörter oder Zugriffstoken.
- Beim Prüfen und Anwenden werden nur die neun gespeicherten UIDs einzeln gelesen. Jede muss zum ursprünglichen Konto passen. Abweichungen bei Identität, Kontostatus, bisherigen Claims oder Claim-Größe stoppen die Ausführung. Ein zwischenzeitlich eingetragenes boolesches `legacy_verified: true` wird als bereits erledigt gewertet.
- Der einzige Schreibaufruf ist `setCustomUserClaims`. Er übernimmt die vollständigen bisherigen Claims einschließlich `role`, `profile_id` und zusätzlicher verschachtelter Werte und ergänzt `legacy_verified: true`. Firebase ersetzt bei diesem Aufruf das gesamte Claim-Objekt. Deshalb werden die bisherigen Werte vor und nach jedem einzelnen Schreiben verglichen. [Firebase-Dokumentation zu Custom Claims](https://firebase.google.com/docs/auth/admin/custom-claims)
- Das Migrationsmodul hat keine Firestore-Abhängigkeit, legt keine Profile an und setzt `emailVerified` nicht. Es enthält keine Funktionen zum Ändern von Passwörtern, E-Mail-Adressen oder Rollen und löscht keine Konten. Die bestehenden Zielregeln und der Anmeldecode wurden für diesen Auftrag unverändert gelassen.

## Vorgehen für den autorisierten Betreiber

### 1. Zugang und Prüfstand vorbereiten

Die Befehle gelten für PowerShell im Projektordner. Die private Plandatei muss unter dem angegebenen Pfad verfügbar sein. Keine Emulatorvariablen in der Produktionssitzung verwenden. Vorher den geprüften Code, die Projektkennung und den Planprüfwert unabhängig vergleichen.

Der aktuelle administrative Prüfbefehl wurde ohne Änderungen gestoppt, weil dem Firebase Admin SDK gültige Google Application Default Credentials fehlen. Die angemeldete Firebase CLI ermöglichte den lesenden Datenabgleich. Für die spätere Ausführung wird eine freigegebene Google-Identität mit Auth-Lesezugriff, Berechtigung zur Claim-Änderung und prüfbarer Betreiber-E-Mail benötigt. Bei lokalen Nutzerzugangsdaten die [besonderen Firebase-Anforderungen an den OAuth-Client](https://firebase.google.com/docs/admin/setup) beachten. Keine Schlüssel oder Token im Repository speichern.

### 2. Ausschließlich lesend prüfen

```powershell
node functions/legacyVerificationCli.cjs check --project coachboarddb --confirm-read-only-audit coachboarddb --plan .firebase/coachboard-bestand-v3.json
```

Vor der Erstausführung werden 9 geprüfte Konten, 9 geplante Änderungen, 0 bereits geschützte Konten und 0 Schreibvorgänge erwartet. Bei einer Abweichung zuerst die Ursache klären. Der Befehl erzeugt keinen neuen Plan. Die optionale Funktion `plan` kann ausschließlich denselben festgeschriebenen Bestand rekonstruieren und überschreibt keine bestehende Datei.

### 3. Gesonderte ausdrückliche Freigabe einholen

Dem Verantwortlichen das Prüfergebnis, Projekt, Anzahl, Prüfwert und die einzige vorgesehene Änderung vorlegen. Die Durchführung ist erst nach ausdrücklicher Freigabe zulässig. Keine parallelen Änderungen an Konten oder Claims während der Migration zulassen. Firebase Auth bietet keine Transaktion über alle neun Benutzer.

### 4. Erst nach Freigabe interaktiv ausführen

Den Platzhalter für die E-Mail durch die freigegebene Betreiberidentität ersetzen.

```powershell
node functions/legacyVerificationCli.cjs apply --project coachboarddb --confirm-project coachboarddb --operator-email "<freigegebene Betreiber-E-Mail>" --plan .firebase/coachboard-bestand-v3.json
```

Das CLI prüft den Betreiber und zeigt die aktuell betroffene Anzahl. Es verlangt die vollständige Bestätigungszeile in einem interaktiven Terminal. Bei fehlender oder falscher Eingabe erfolgen keine Änderungen. Nach der Eingabe prüft es zuerst nochmals alle neun Konten. Jede Änderung wird einzeln nachgelesen. Ein Fehler während des Schreibens kann einen Teilstand hinterlassen. In diesem Fall den lesenden Prüfbefehl wiederholen und nur die noch fehlenden Ergänzungen nach erneuter Freigabe mit demselben Plan ausführen. Sobald alle neun geschützt sind, entfallen weitere Schreibvorgänge.

### 5. Nachweis vor der Regelumstellung

Den Befehl aus Schritt 2 wiederholen. Erforderliches Ergebnis sind 9 geprüft, 9 geschützt und 0 ausstehend. Die Anwendung liest bei manueller Anmeldung ein frisches ID-Token. [Firebase beschreibt die Aktualisierung der Claims bei Anmeldung und Token-Erneuerung.](https://firebase.google.com/docs/auth/admin/custom-claims)

Erst nach dieser Kontrolle die Veröffentlichung separat freigeben. Die Reihenfolge ist Bestandsschutz, Firestore-Zielregeln, geprüfter Merge nach `main`, Vercel-Produktionsdeployment und Produktionstest. Regelwechsel und Website-Veröffentlichung koordinieren, da die alte Website vor der Bestätigung ein Profil anlegen möchte. Vorab die vier fehlenden Profile als bestehende Zugangseinschränkung klären, wenn vollständiger Bibliothekszugang für alle neun verlangt wird. Vor einem echten Neuanmeldungstest die Mailkonfiguration und die gewünschte Rückleitung zur Vereinsdomain prüfen. Diese Schritte wurden nicht ausgeführt.

## Regression

| Prüfung | Ergebnis |
| --- | --- |
| Vollständige Testsuite | 171 von 171 bestanden, keine übersprungen |
| Darin Chromium | 16 von 16 bestanden |
| Zusätzlich separat ausgeführte Regelvarianten | 8 von 8 Übergangsregeln und 33 von 33 Zielregeln |
| Produktions-Build | Vite erfolgreich, Ausgabe im Speicher |

Die Tests liefen in einer getrennten temporären Kopie mit abweichenden lokalen Emulatorports und dem Demoprojekt `demo-coachboard-auth`. Die fünf für diesen Auftrag betroffenen Code- und Testdateien waren bytegleich mit dem Arbeitsstand. Es wurden ausschließlich synthetische Konten und Trainings für die Tests verwendet.

- Alle neun synthetischen Konten konnten sich mit unveränderten Passwörtern bei Firebase anmelden. `emailVerified` blieb jeweils falsch. Kein Bestätigungsversand. Alle neun konnten mit frischem Token die Trainings und Übungen unter den Zielregeln lesen.
- In Chromium waren mit der vorgefundenen Profilverteilung fünf Bibliothekszugänge möglich. Vier Zugänge scheiterten eindeutig am Profil. In einem zweiten Test mit neun bereits vorhandenen passenden Profilen öffneten alle neun die Anwendung ohne weiteren Schritt.
- Ein abweichender `profile_id`-Claim, Rollen, zusätzliche verschachtelte Claims, 15 Profildokumente und 46 Trainings einschließlich Eigentümerreferenzen blieben erhalten. Ein Trainer- oder Adminfeld im Spielerprofil verlieh keine Schreibrechte.
- Fehlende oder falsche Freigabe, fehlende UID, geänderte Identität, Konflikte bei Claims und manipulierte Pläne wurden abgewiesen. Beim simulierten Abbruch nach vier Schreibvorgängen ergänzte die Wiederaufnahme exakt fünf weitere Claims. Ein dritter Lauf schrieb nichts.
- Neue Konten blieben bis zur einmaligen E-Mail-Bestätigung gesperrt. Wiederholte Anmeldungen, Token-Erneuerung, Sitzungsprüfung und freiwilliger Passwort-Reset wurden mit Emulatoren geprüft.

## Geänderte Dateien in diesem Auftrag

- `functions/legacyVerificationMigration.cjs` enthält den festen Prüfwert, die Auth-Prüfungen und die wiederholbare Migration.
- `functions/legacyVerificationCli.cjs` enthält die Befehle für den Betreiber und die interaktive Freigabe.
- `tests/firebase/legacyVerificationMigration.test.js`, `tests/firebase/fixtures/legacyCohort.js` und `tests/firebase/browserAuth.test.js` prüfen den Bestand und die Benutzerabläufe.
- `COACHBOARD_BESTANDSSCHUTZ.md` ist dieser Bericht. `COACHBOARD_AUTH_TESTBERICHT.md` verweist auf die aktuelle Vorgehensweise.
- `.firebase/coachboard-bestand-v3.json` ist der private lokale Ausführungsplan außerhalb der Versionsverwaltung.

Keine produktiven Claims, Profile, Konten, Regeln, Passwörter oder Trainings wurden geändert. Es gab keinen Commit, Push, Merge oder Deployment.
