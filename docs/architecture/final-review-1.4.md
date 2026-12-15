# Weryfikacja Reserve 1.4.0 przed publikacją

15 grudnia 2026 r. porównano dziesięć archiwów 1.4.0 z 1.4.0-rc.3.
[Kontrola archiwów](../../packages/contract/compare-rc.js) potwierdziła identyczność
77 plików JavaScript i 64 deklaracji TypeScript. Różnice dopuszczono wyłącznie
w README i numerach wersji w manifestach, w tym w opcjonalnej zależności
adaptera Payload od pakietu serii. Kompilację wykonano na Node 24.22.3 i npm 12.2.3.

## Zgodność i odtwarzanie

[Próba aktualizacji](../../packages/contract/upgrade.js) na PostgreSQL 16.16
objęła osobno 1.3.0 i 1.4.0-rc.3. Dla każdej wersji porównano 480 decyzji
planera, ponowiono osiem operacji i zweryfikowano powrót do starszego kodu
po nowym zapisie. Obaj klienci SDK wykonali 13 operacji HTTP i osiem ponowień
na nowych handlerach Payload z SQLite.

[Próba odtworzenia](./recurrence-1.4.md#odtwarzanie-serii-z-kopii-postgresql)
potwierdziła historię serii, wyjątki, zajętość, potwierdzenia, kolejność dostaw
i obsługę wizyt w klinice po przywróceniu kopii. Należy używać narzędzi
z wersji serwera. Lokalny klient 19 wysyłał do PostgreSQL 16 nieobsługiwane
ustawienie `transaction_timeout`. Próba z narzędziami z kontenera 16.16
na świeżej bazie zakończyła się powodzeniem.

## Serie po 100 wizyt

[Pomiary](../../packages/benchmarks.md#recurring-bookings-on-postgresql)
wykonano na RC3, Node 26.14.0 i PostgreSQL 16.16 w Dockerze. Każda próba
obejmowała 21 rund po rozgrzewce. Oczekiwanie drugiej sesji na blokadę
zmierzono w oddzielnym przebiegu.

| Operacja | p50 (ms) | p95 (ms) | Mediana wywołań sterownika | p95 oczekiwania (ms) |
| --- | ---: | ---: | ---: | ---: |
| Podgląd | 29,60 | 63,91 | 105 | — |
| Utworzenie | 156,53 | 285,07 | 608 | 350,50 |
| Odczyt | 3,12 | 6,14 | 7 | — |
| Przeniesienie | 262,57 | 444,15 | 711 | 564,30 |
| Anulowanie | 211,61 | 250,90 | 610 | 282,12 |

Przed wdrożeniem warto zmierzyć czas oczekiwania na współdzielone zasoby
przy docelowej liczbie klientów. Próba lokalna pomija opóźnienie sieci HTTP
i zewnętrznych kalendarzy. Testy na rzeczywistych kontach Google i Outlook
oraz odtworzenie całej aplikacji hosta pozostają odrębnymi zadaniami.
