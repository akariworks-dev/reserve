# Ochrona zapisu i pomiary PostgreSQL

[Architektura](./README.md) · [Kolejność wdrożenia](../reliability.md#rollout) · [Przykłady dla adapterów](../adapters.md#stay-rental-and-group-series)

## Co się zmieniło

[Scenariusze integracyjne](../../dev/hardening.int.spec.ts) przechodzą przez endpointy oraz Local API. Sprawdzają wynik zapisu i skutki uboczne w bazie.

| Sytuacja | Zachowanie |
| --- | --- |
| Host zmienia termin po wstępnej walidacji | `beforeChange` hosta działa przed sprawdzeniem zajętości. Przy nadpisaniu pól rezerwacji dodatkowa kontrola odczytuje zapisany plan przed wywołaniem callbacków. Późna zmiana terminu przez hook pola wycofuje rezerwację i zdarzenie. |
| Usługa zaczyna wymagać dodatkowego zasobu podczas zakładania holdu lub rezerwacji | Po blokadzie zasobów następuje blokada usług i porównanie reguł z danymi planera. Nieaktualna operacja kończy się konfliktem lub jest ponawiana w nowej transakcji. Zmiana grafiku blokuje jego zasób, także przy przenosinach. |
| W przeszłości albo przy niedopasowanej usłudze można było znaleźć publiczny termin | `slots` i `availability` pomijają przeszłe początki oraz sprawdzają przypisanie usługi zgodnie z konfiguracją. Uprawnieni pracownicy zachowują dostęp do historii. |
| Hold o elastycznym czasie nie dawał się zamienić na rezerwację | Obie operacje wymagają czasu zakończenia. Dla zalogowanego użytkownika strefa czasowa wybranego najemcy jest odczytywana z kontrolą dostępu. Gość korzysta z globalnej strefy. |
| Odpowiedź PATCH pomija status | Callback otrzymuje rzeczywistą zmianę statusu. Odpowiedź nadal zawiera tylko wybrane pola. |
| Wolne źródło kalendarza zużywa czas klienta | Wspólny limit oczekiwania obejmuje odczyty zewnętrzne w ramach jednej próby. Ważność nowego holdu HTTP liczy się po sprawdzeniu dostępności. |

Przy badaniu równoległej zmiany katalogu MongoDB i PostgreSQL korzystają z niezależnego zapisu. SQLite szereguje zapisy, więc test symuluje zmianę danych w tej samej transakcji. W próbie ośmiu jednoczesnych zapisów na trzy miejsca MongoDB raz wykorzystało tylko dwa. Po zwiększeniu limitu prób dla adaptera Mongoose do ośmiu scenariusz przeszedł osiem kolejnych razy. Nadal trzeba obsłużyć wyczerpanie prób i konflikt HTTP 409.

## Granice systemu

- [Warstwa aplikacji](../../src/application/ports.ts) definiuje kontrakty odczytu katalogu i zajętości, tworzenia rezerwacji, transakcji, komend i kolejki. [Oddzielna kompilacja](../../tsconfig.application.json) sprawdza brak zależności od Payload. Powiązanie operacji z cyklem hooków pozostaje po stronie integracji z CMS.
- [Plany](../../src/domain/bookingModels.ts) zamieniają czas lokalny pobytu, czas trwania najmu i serię zajęć na istniejący format. Seria ma jeden cykl anulowania. Liczbę miejsc rozlicza `per-guest`. Wybór pierwszego dostępnego zasobu w kliencie sprawdza kolejne kandydatury przez hold. Wynik niejednoznaczny przerywa próby.
- [Telemetria](../reliability.md#opentelemetry-and-worker-health) wykorzystuje miernik i tracer hosta. Proces obsługi kolejki raportuje również liczbę dostarczeń, ponowień, utraconych dzierżaw i zdarzeń wymagających interwencji. Pilotaż Effect pozostaje niezależny od pakietu wtyczki.

## Wdrożenie

1. Wygenerować migrację dla konfiguracji hosta i sprawdzić [szablon adaptera](../../migrations/README.md). Dodać ukryte opcjonalne pole tekstowe `services.bookingLock` i indeksy rezerwacji na `resource`, `startTime`, `endTime` oraz `items.resource`. Zachować blokadę zasobów. Sprawdzić utworzenie indeksów na istniejącej bazie. Uzupełnianie historycznych wartości blokady jest zbędne.
2. Włączyć transakcje. Przy braku transakcji zapis rezerwacji, holdu lub grafiku zwraca błąd 503. Przenieść zmiany planu z hooków pól do hooka kolekcji. Sprawdzić integracje korzystające z dotychczasowej kolejności `beforeChange`.
3. Zaktualizować wszystkie procesy zapisujące. Bezpośrednie zapisy do bazy pomijają protokół blokad. Zmiany reguł po zatwierdzeniu holdu mogą uniemożliwić późniejszą konwersję. Przy wycofaniu wersji zostawić rozszerzony schemat do czasu zatrzymania wszystkich nowych procesów.

[Test migracji](../../dev/migrations.int.spec.ts) odtwarza poprzedni schemat blokad i indeksów. Tworzy rezerwację, dwukrotnie uruchamia migrację i ponownie otwiera tę samą bazę z nową konfiguracją. Sprawdza zachowanie rekordu, zapis blokady, wszystkie cztery indeksy oraz odmowę zapisu po wyłączeniu transakcji.

## Pomiar PostgreSQL

[Skrypt](../../scripts/benchmark.mjs) wymaga osobnego klastra testowego oraz uprawnienia `CREATEDB`. Każde uruchomienie tworzy nową bazę `reserve_bench_<losowy identyfikator>` i pozostawia ją do inspekcji. Do obu wariantów użyć tej samej wersji kodu i konfiguracji klastra.

```sh
pnpm build
export RESERVE_BENCH_URL='postgresql://localhost:5432/postgres'
RESERVE_BENCH_BASELINE=1 pnpm benchmark
pnpm benchmark
```

PostgreSQL 18.7, 32 zasoby, jedna usługa, czterech równoległych klientów i po 32 próbki dla każdego endpointu na każdym poziomie obciążenia. Każdy etap dodaje kolejne dane historyczne do tej samej bazy i odświeża statystyki. Pomiar obejmuje wykonanie handlera Payload i odczyt JSON w jednym procesie. Porównanie wymusza wyłączenie wszystkich czterech indeksów w wariancie bazowym. Przy standardowej migracji SQL dwa indeksy relacji zwykle już istnieją. Wynik nie mierzy wtedy przyspieszenia względem konkretnej instalacji hosta. Oba warianty sprawdzają, czy odczyt zwrócił terminy, a zapis zakończył się HTTP 201.

| Historia | Cztery indeksy | Terminy p50 / p95 (ms) | Rezerwacja p50 / p95 (ms) |
| ---: | :---: | ---: | ---: |
| 10 000 | nie | 15,77 / 22,25 | 42,51 / 67,84 |
| 10 000 | tak | 15,49 / 27,04 | 45,32 / 161,06 |
| 100 000 | nie | 28,22 / 41,59 | 75,43 / 309,43 |
| 100 000 | tak | 17,50 / 25,63 | 41,36 / 65,22 |
| 1 000 000 | nie | 164,60 / 202,86 | 192,94 / 299,81 |
| 1 000 000 | tak | 19,70 / 28,03 | 48,18 / 80,93 |

Przy 10 tys. rekordów p95 wzrosło dla obu operacji. Przy 100 tys. i milionie rekordów spadło. To pojedyncza próba syntetyczna z małą liczbą próbek, więc przyczynę i powtarzalność różnic na małej bazie trzeba sprawdzić oddzielnie. Duża historia ze stosunkowo pustym aktywnym oknem sprzyja indeksom czasowym. Dla wdrożenia trzeba osobno ocenić liczbę bieżących alokacji, blokowanie popularnej usługi, koszt sieci i rzeczywistych integracji kalendarzowych. Blokada usługi może ograniczać przepustowość także dla niezależnych zasobów.
