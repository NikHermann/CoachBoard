# CoachBoard – Anmeldung und Registrierung

Stand am 22. Dezember 2026 auf `test/email-bestaetigung`

**Lokal getestet. Die Online-Freigabe steht aus.** Die vorgesehene Vercel-Preview und die Vereinswebsite teilen sich `coachboarddb`. Eine echte Registrierung auf der Preview erzeugt ein produktives Auth-Konto. Die erste bestätigte Anmeldung erzeugt dessen Spielerprofil. Es gab keinen Online-Registrierungstest, keinen Zugriff auf produktive Benutzer- oder Trainingsdatensätze, keine Änderung von Claims oder produktiven Regeln, kein Deployment, keinen Push und keinen Merge.

## Selbst im Browser testen

Die [Testwebsite](http://127.0.0.1:5173/?authMode=emulator) läuft mit der [Emulator-Oberfläche](http://127.0.0.1:4000/auth). Alle folgenden Zugangsdaten sind ausschließlich für `demo-coachboard-auth` bestimmt.

| Zweck | E-Mail-Adresse | Testpasswort | Ausgangslage |
| --- | --- | --- | --- |
| Admin | `admin@coachboard.test` | `Admin!Test2026` | Bestandsschutz bei unbestätigter E-Mail |
| Trainer | `trainer@coachboard.test` | `Trainer!Test2026` | E-Mail bestätigt |
| Spieler | `spieler@coachboard.test` | `Spieler!Test2026` | E-Mail bestätigt |
| Selbst registrieren | `thierry@coachboard.test` | `Thierry!Test2026` | Freie Adresse, vorgeschlagenes Testpasswort |

1. „Registrieren“ wählen, etwa `Thierry   Henry` eingeben, die freie Adresse und zweimal das Testpasswort verwenden. Zur Anmeldung zurückkehren. Die erste Anmeldung vor der Bestätigung muss gesperrt bleiben.
2. [Lokale Mailaktionen](http://127.0.0.1:9099/emulator/v1/projects/demo-coachboard-auth/oobCodes) öffnen und bei Bedarf neu laden. Unter `oobCodes` den neuesten Eintrag mit der passenden E-Mail-Adresse und `requestType` gleich `VERIFY_EMAIL` suchen. Den vollständigen Wert von `oobLink` ohne Anführungszeichen in einem neuen Tab öffnen. Nur Links auf `127.0.0.1:9099` verwenden. Der [Auth-Emulator simuliert den Versand](https://firebase.google.com/docs/emulator-suite/connect_auth).
3. Zur Testseite zurückkehren, anmelden und den Namen „Thierry Henry“ prüfen. Im [lokalen Firestore](http://127.0.0.1:4000/firestore) muss das neue Dokument unter `users/<Auth-UID>` die Rolle `spieler` haben. Abmelden und erneut anmelden. Es darf keine weitere Bestätigung nötig sein. Ein Neuladen verlangt wieder eine manuelle Anmeldung.
4. Zum erneuten Versand eine zweite freie Testadresse verwenden. Vor der Bestätigung unter „Anmelden“ E-Mail und Passwort eingeben und „Bestätigungs-E-Mail erneut senden“ wählen. Nach einer angenommenen Anforderung gilt eine Minute Wartezeit. Einen abgelaufenen oder verbrauchten Link durch den neuesten ersetzen. „Passwort vergessen?“ erzeugt eine eigene Aktion des Typs `PASSWORD_RESET`.
5. Als Spieler die Bibliothek, Übung, Detailansicht, Filter und Zurück-Navigation ausprobieren. Im Profil Namen, Bild und Passwort ändern. Als Trainer unter „Meine Trainings“ ein eigenes Training mit Übung erstellen, bearbeiten und löschen. Als Admin Mustertrainings und den Hinweis zur geschützten Benutzerverwaltung prüfen. Für diesen lokalen Durchlauf wurde zusätzlich ein synthetisches Training „Passspiel im Dreieck“ mit „Doppelpass mit Positionswechsel“ angelegt.

Der bereits im Arbeitsordner vorhandene Startbefehl `node tests/local-test/startCoachBoard.cjs` prüft beide lokalen Emulatoren vor Vite. Ein Neustart setzt die Testdaten zurück. Das zusätzliche Beispieltraining aus diesem Durchlauf ist flüchtig. Die manuelle Website und die automatischen Tests belegen dieselben Ports. Vor einem neuen automatischen Lauf die lokale Testinstanz beenden.

## Ursachen und Korrekturen

- Die Domain-Erkennung enthielt den exakten Preview-Host bereits. Eine zusätzliche Bedingung verbarg „Registrieren“ und blockierte das Absenden. Beide Formulare laufen jetzt im selben sicheren Modus. Nur die beiden Vereinsdomains und die konkret freigegebene HTTPS-Preview auf dem Standardport verwenden die produktive Konfiguration. Unbekannte Browser-Hosts werden vor der Firebase-Initialisierung blockiert.
- Die alte Registrierung griff vor der Bestätigung auf Firestore zu. Bei einer bestehenden Adresse versuchte sie sogar eine Anmeldung. Jetzt wird nur ein frisch erstelltes Auth-Konto benannt und ein Versand bei Firebase angefordert. Eine doppelte Adresse löst keine Profiländerung oder weitere Mail aus. Die alten Firestore-Passwort-, Trainerregistrierungs- und Rollenänderungspfade im Browser wurden entfernt. Die geschützte Vereinsadministration bleibt erhalten.
- Erst nach manueller Anmeldung und Prüfung des ID-Tokens wird das zugeordnete Profil gelesen. Nur ein bestätigtes Passwortkonto ohne Rollen-, Profil- oder Bestandsclaim darf ein fehlendes eigenes UID-Profil als Spieler vervollständigen. Eine Transaktion schützt vor paralleler Anlage. Bestehende Dokumente werden dabei nicht überschrieben. Fehlt nach einem Abbruch der Name, kann er bei der ersten bestätigten Anmeldung ergänzt werden.
- Ein unterbrochener Versand lässt sich mit den Zugangsdaten fortsetzen. Der erneute Versand läuft in einer getrennten Auth-Instanz ohne Zugriff auf die Bibliothek. Der Browser verhindert parallele Aktionen und begrenzt Wiederholungen pro UID. Das ist eine Bedienhilfe. Serverseitig gelten die [Firebase-Limits](https://firebase.google.com/docs/auth/limits). Die Oberfläche bestätigt nur die Anforderung. Die tatsächliche Zustellung muss im Postfach überprüft werden.
- Sitzungen werden im Arbeitsspeicher gehalten. Tokenwechsel während einer aktiven Sitzung öffnen die Bibliothek nicht erneut. Die letzte gültige `profile_id` bleibt innerhalb der Sitzung erhalten, beim Abmelden wird sie verworfen. Ungültige Zuordnungen werden abgewiesen. Die Kopfzeile aktualisiert sich nach einer Namensänderung sofort.

## Durchgeführte Prüfungen

| Prüfung | Ergebnis |
| --- | --- |
| `npm.cmd test` | 163 von 163 bestanden, 0 übersprungen, darin 14 Chromium-Tests |
| `npm.cmd run test:firebase:rule-variants` | Zusätzlich separat wiederholt, 8 von 8 für die Übergangsregeln und 33 von 33 für die Zielregeln |
| `npm.cmd run build -- --outDir ../.firebase/coachboard-check-2212-r1` | Produktions-Build mit Vite erfolgreich, vorhandenes `dist` unverändert gelassen |
| Laufende Vite-Seite | Alle drei Testrollen angemeldet und abgemeldet, Training mit Übung erstellt, Bibliothek und Übung aufgerufen |
| Netzwerk der laufenden Testwebsite | Nur `127.0.0.1:5173`, `127.0.0.1:9099` und `127.0.0.1:8080`. Gemessene Datenbank `projects/demo-coachboard-auth/databases/(default)`. Auth und Firestore meldeten beide das Demoprojekt. |
| Manuelle Testinstanz | Website, Emulator UI, Auth-Mailaktionen und Firestore-Regelabdeckung antworteten mit HTTP 200 |

Chromium hat den unveränderten Build unter den lokalen, Preview- und Vereinsadressen aus dem Speicher geladen. Seitenanfragen zu diesen Adressen wurden lokal beantwortet. Externe Netzwerkzugriffe waren gesperrt. Die Formulare waren sichtbar und bedienbar, ein fremder Host wurde blockiert. Bei 375 Pixel Breite gab es keinen horizontalen Überlauf. Für den vollständigen interaktiven Preview-Durchlauf tauschte ausschließlich der Test-Build die Firebase-Verbindung gegen beide Emulatoren aus. Im Produkt gibt es dafür keinen Schalter auf der Preview.

Die Browserprüfungen deckten Leerzeichen, doppelte E-Mail, falsches Passwort, ungültige Formulare, unterbrochene Namensspeicherung und Mailanforderung, erneuten Versand, den tatsächlichen lokalen Bestätigungslink, wiederholte Anmeldung, Neuladen und Passwort-Reset ab. Der Reset wurde in der Oberfläche beantragt und mit dem Emulatorcode per Firebase-SDK abgeschlossen. Vor der Verifikation gab es bei der Neuregistrierung und dem gesperrten Login keine Firestore-Anfragen. Nachher entstanden auch bei zwei parallelen Anmeldungen genau ein Spielerprofil und keine zusätzlichen Rechte. Ein fremdes Profil blieb unangetastet.

Weitere Browserprüfungen umfassten alle drei Rollen mit `legacy_verified: true`, eine abweichende `profile_id`, Sitzungserneuerung, Navigation, Trainingsverwaltung, Übungen, Benutzername mit Umlaut, Profilbild speichern und entfernen sowie Passwortwechsel und Neuanmeldung. Die Regeltests prüften daneben direkte verbotene Lese- und Schreibzugriffe. Ungültige und verbrauchte Bestätigungscodes wurden per SDK gegen den Emulator getestet.

Die lokalen Bildschirmnachweise liegen im Git-ignorierten Ordner `.firebase/coachboard-nachweis/`. Dort gibt es [Preview-Anmeldung](.firebase/coachboard-nachweis/preview-anmeldung.png), [Preview-Registrierung](.firebase/coachboard-nachweis/preview-registrierung.png), [lokale Anmeldung](.firebase/coachboard-nachweis/lokal-anmeldung.png), [lokale Registrierung](.firebase/coachboard-nachweis/lokal-registrierung.png) sowie beide Ansichten der Vereinsdomain. Für die automatischen Tests werden die Abhängigkeiten im Projekt und in `functions`, Java und ein passendes Playwright-Chromium benötigt. Bei einer frischen Installation lässt es sich über `npx.cmd playwright install chromium` installieren.

## Produktionsstand und sichere Reihenfolge

**Die aktive Datenbank erzwingt die neue E-Mail-Prüfung derzeit nicht.** Die getrennte, rein lesende Konfigurationsprüfung ergab Folgendes.

- Die registrierte Firebase-Web-App stimmt in Projektkennung, App-ID, Auth-Domain, API-Schlüssel, Storage-Bucket und Sender-ID mit der Konfiguration von `coachboarddb` überein. Die [Vercel-Preview](https://tsv-trainingsplatz-git-tes-7682b6-tsv-trainingsplatz-s-projects.vercel.app/) leitete mit HTTP 302 zu Vercel um. Der dort aktuell ausgelieferte JavaScript-Stand hinter der Zugangskontrolle konnte deshalb nicht unabhängig geprüft werden.
- Der gelesene Firestore-Release vom 17.11.2026 um 11:22 UTC erlaubt bereits die Abfrage eines fehlenden eigenen Profils und die Anlage mit passender UID, Token-E-Mail, Benutzername, Verein und Rolle `spieler`. Für Trainings und Übungen genügt derzeit eine Anmeldung. Auch die Rollenprüfung verlangt noch keine bestätigte E-Mail. Die lokalen Zielregeln verlangen für geschützte Zugriffe `email_verified == true` oder den booleschen serverseitigen Claim `legacy_verified == true`. Die erstmalige Profilanlage und der Abruf eines noch fehlenden Profils verlangen die bestätigte E-Mail und ein eigenes Konto ohne Rollen-, Profil- oder Bestandsclaim.
- E-Mail und Passwort sind aktiviert. Beide Mailvorlagen enthalten einen Betreff und `%LINK%`. Die Projektvorgabe für die Sprache ist Englisch. Der Client fordert Deutsch an. Die von Firebase verwaltete Aktionsseite ist `https://coachboarddb.firebaseapp.com/__/auth/action`. Autorisiert waren `localhost`, `coachboarddb.firebaseapp.com` und `coachboarddb.web.app`. Der aktuelle Ablauf nutzt die [gehostete Firebase-Aktionsseite](https://firebase.google.com/docs/auth/custom-email-handler) und die manuelle Rückkehr zum Login. Für eine spätere explizite [Weiterleitungs-URL](https://firebase.google.com/docs/auth/web/passing-state-in-email-actions) zuerst die konkret benötigten Vereins- und Preview-Hosts in Firebase autorisieren und die Rückleitung separat testen.

### Aktualisierung zum Bestandsschutz

Die frühere Profilprüfung und das Planschema 2 sind für diese einmalige Migration abgelöst. Maßgeblich ist der [Bestandsplan für neun Auth-Konten](COACHBOARD_BESTANDSSCHUTZ.md). Er berücksichtigt auch Konten ohne Firestore-Profil. Der oben beschriebene Teststand dokumentiert die frühere Prüfung der Anwendung. Der anschließende lesende Bestandsabgleich und die neue Regression stehen im aktualisierten Bericht.

## Geänderte Dateien

| Bereich | Dateien |
| --- | --- |
| Oberfläche und Navigation | `Backend/index.html`, `Backend/app.css`, `Backend/main.js` |
| Firebase-Verbindung und Hosts | `Backend/firebase.js`, `Backend/productionAuthMode.js` |
| Authentifizierung und Profile | `Backend/authService.js`, `Backend/secureAuthAdapter.js`, `Backend/secureAuthFlow.js`, `Backend/usersService.js` |
| Lokaler Regelentwurf und Migration | `firestore.target.rules`, `functions/legacyVerificationCli.cjs`, `functions/legacyVerificationMigration.cjs` |
| Testabhängigkeiten | `package.json`, `package-lock.json` |
| Tests | `tests/firebase/adminCli.test.js`, `tests/firebase/browserAuth.test.js` (neu), `tests/firebase/emailVerification.test.js`, `tests/firebase/firestoreTargetRules.test.js`, `tests/firebase/legacyVerificationMigration.test.js`, `tests/firebase/previewSecurity.test.js`, `tests/firebase/productionAuthMode.test.js`, `tests/firebase/secureAuthFlow.test.js` |
| Bericht | `COACHBOARD_AUTH_TESTBERICHT.md` (neu) |

Die vorgefundenen Änderungen unter `dist`, die Datei `FIREBASE_FINALE_IMPLEMENTIERUNG.md`, `firebase.coachboard-local.json` und die Skripte unter `tests/local-test/` blieben unangetastet. Die lokalen Startdateien waren bereits unversioniert im Arbeitsordner vorhanden.
