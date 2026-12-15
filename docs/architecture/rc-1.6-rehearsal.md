# Lokalna próba Reserve 1.6.0-rc.1

15 grudnia 2026 r. w oddzielnej kopii źródeł przeprowadzono cykl Changesets
od 1.5.0 do 1.6.0-rc.1. Wersje w głównym katalogu roboczym pozostały
bez zmian. Próba nie utworzyła tagu Git ani wydania w npm.

## Publiczny zakres

- Opcjonalne [okno potwierdzenia](../../packages/integration.md#limit-the-time-to-confirm-a-booking)
  obejmuje rezerwacje oczekujące na potwierdzenie.
- [Transakcyjna akceptacja oferty](../../packages/waitlist/README.md#accept-an-offer-in-the-host-transaction)
  dodaje do pakietu list oczekujących eksport `waitlistOwnerInTransaction`.
- Zestaw 11 pakietów, ścieżki eksportów i schematy PostgreSQL pozostają
  bez zmian. [Eksperyment finansowy](./payment-experiment.md) jest poza paczkami.

## Porównanie z 1.5.0

Dla wszystkich 11 lokalnych archiwów bazowych sprawdzono SHA-256 z pliku
sum oraz SHA-512 z metadanych npm. W dwóch osobnych instalacjach z archiwów
użyto lokalnych zależności środowiska testowego, w tym Payload i pg.

| Próba | Wynik |
| --- | --- |
| [Aktualizacja](../../packages/contract/upgrade.js) na PostgreSQL 16.16 | 27 punktów wejścia, zachowano 105 eksportów i ich rodzaje |
| Nazwy operacji, ścieżki i kody sukcesu | 13 podstawowych, 8 dla serii i 5 dla list oczekujących |
| Porównanie planera | 480 zgodnych wyników, w tym 272 niepuste |
| Historia poleceń i outbox | 8 ponowień, ponowienie po powrocie do 1.5.0 i 9 dostaw |
| [SDK 1.5.0 i nowe handlery](../../packages/contract/upgrade-http.js) na SQLite | 13 wywołań HTTP, 8 ponowień między klientami i odpowiedź 404 |

Włączenie reguły nie zmieniło starszej rezerwacji. Po powrocie do 1.5.0
rezerwacja utworzona przez RC blokowała miejsce milisekundę przed terminem.
Na granicy starszy adapter odtworzył oryginalny wynik komendy, odczytał
status wygasły, odrzucił potwierdzenie i udostępnił termin.
[Instrukcja aktualizacji](../../packages/integration.md#moving-to-the-16-preview)
opisuje ograniczenia starszych procesów przy przenoszeniu rezerwacji.

## Archiwa i testy

Na Node 24.22.3 i 26.14.0 z npm 12.2.3 każdy przebieg zakończony na osobnej
bazie zaliczył 351 testów. Wcześniejsza próba ponownego użycia bazy po
testach Payload zakończyła się konfliktem pola `identity` podczas wstawiania
tych samych danych. Do kolejnych przebiegów należy użyć świeżej bazy.

W obu środowiskach `npm run pack:local` sprawdził kompilację konsumentów
TypeScript i 32 testy z archiwów. SHA-256 wszystkich 11 paczek były
identyczne między wersjami Node. Dodatkowy przebieg z instalacji RC objął
70 testów okna potwierdzenia, serii i kolejki. Zestawy częściowo się pokrywają.

W porównaniu z 1.5.0 nie zmieniła się lista plików. Poza manifestami zmiany
objęły trzy pliki JavaScript, pięć deklaracji i README list oczekujących.
Próba `npm run stage:rc -- --dry-run` objęła 11 paczek dla kanału `next`.
Przed publikacją pozostają przygotowanie właściwego commitu wydania oraz
[sprawdzenie jego archiwów i CI](../../packages/RELEASING.md#start-a-new-candidate-cycle).
