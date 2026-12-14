# Reserve 1.2.0 — weryfikacja wydania stabilnego

Wszystkie osiem pakietów `@akariworks` ma wersję 1.2.0. Zakończono cykl Changesets w katalogu `packages/`. Wtyczka Payload 3 z katalogu głównego zachowuje wersję 5.0.0-rc.1 i odrębny cykl wydawniczy. Integracja z Payload 4 pozostaje eksperymentalna.

## Co się zmienia przy aktualizacji

- **Z [RC4](https://github.com/akariworks-dev/reserve/commit/a72ccff9d98a3840170d32656f90debf938cd46c)** — wymienić używane pakiety razem i odświeżyć plik blokady zależności. Schemat natywnego PostgreSQL i format potwierdzeń pozostają bez zmian. Istniejące oferty zachowują swoje wersje.
- **Z 1.1.0** — uwzględnić [zmianę nazw pakietów](../../packages/integration.md#install-the-reserve-packages). Wdrożyć obsługę nowych pól na serwerze przed włączeniem ich w aplikacji klienckiej. Przy ponowieniu wysyłać ten sam klucz i pierwotne żądanie.
- **Dla nowych ofert** — planer może zwracać po jednym pełnym planie dla każdego czasu rozpoczęcia. Oferta określa strategię przydziału. Pominięcie `autoAssign` zachowuje wskazaną osobę. Automatyczny wybór obejmuje cały skonfigurowany zespół. [Pomiary RC4](../../packages/benchmarks.md#rc4-comparison) pokazują koszt współdzielenia dużych pul.

## Zamrożony kontrakt

[Wzorzec API](../../packages/contract/public-api.txt) zachowano bez zmian względem RC4. Obejmuje 11 ścieżek importu, 56 eksportów JavaScript i 220 nazw widocznych w TypeScript, wraz z ponownymi eksportami. [Test protokołu](../../packages/contract/protocol.test.js) sprawdza osobno 13 operacji HTTP. Zmiany kontraktu podlegają [przeglądowi zgodności](../../packages/README.md#review-a-public-api-change).

[Porównanie archiwów](../../packages/contract/compare-rc.js) potwierdziło identyczność wszystkich 54 plików JavaScript i 51 plików deklaracji TypeScript z RC4. Sprawdzono sumy SHA-256, listy plików, licencje i manifesty. Różnice ograniczają się do README, wersji pakietów oraz powiązań między nimi. W osobnych kopiach test wykrył błędną sumę kontrolną oraz zmiany kodu, deklaracji i eksportów.

## Wyniki lokalne

Próby wykonano z Node 24.22.3, npm 12.2.3 do wersjonowania i pakowania, TypeScript 5.9.3 i PostgreSQL 17.12. Próba wyjścia z trybu RC w oddzielnej kopii dała identyczne manifesty i plik blokady jak właściwa aktualizacja.

| Kontrola | Wynik |
| --- | --- |
| Testy podstawowe | 171 zaliczonych, próbę natywnego PostgreSQL uruchomiono w zestawie bazodanowym |
| PostgreSQL i Payload | 41/41 |
| Odtworzenie kopii | 6 tabel, 2 ponowione komendy, kontrola pojemności i kolejności dostarczania zdarzeń |
| [Scenariusze przydziału](../../packages/contract/assignment-benchmark.js) | 120/120 wyników identycznych z RC4, w tym rozkład pracy |
| Strona | 11/11 testów, 1255 odnośników na 34 stronach dokumentacji |

[Próby aktualizacji PostgreSQL](../../packages/contract/upgrade.js) i [testy SDK przez HTTP](../../packages/contract/upgrade-http.js) objęły 12 zestawów pakietów od 0.17.0 do 1.2.0-rc.4. Wszystkie 5760 porównań planera dało identyczne wyniki w badanych scenariuszach. Każdy zestaw przeszedł 8 ponowień natywnych, powrót do poprzedniego kodu po nowym zapisie, 9 dostarczeń zdarzeń, 13 operacji HTTP i 8 ponowień między klientami.

Dodatkowo sprawdzono przydział automatyczny na archiwach RC2, RC3, RC4 i 1.2.0. W 11 przypadkach obejmujących obsługiwane strategie potwierdzono poprawne odtworzenie rezerwacji i blokady, konwersję, zachowanie wybranej osoby i odmowę po wyczerpaniu dostępności.

## Zakres wydania

[Procedura wydania](../../packages/RELEASING.md) obejmuje przygotowanie kodu i lokalnych archiwów. Polecenie `stage:rc` w trybie próbnym prawidłowo odrzuciło 1.2.0. Wydanie źródłowe nie uruchamia publikacji npm, tworzenia tagu Git ani wdrożenia. [Instalacja lokalna](../../packages/integration.md#build-from-source) korzysta z archiwów wskazanych w pliku `SHA256SUMS`.

## Aktualizacja po publikacji · 14 grudnia 2026

Wszystkie osiem pakietów jest dostępnych w npm w wersji 1.2.0 na kanale `latest`. [Instrukcja instalacji](../../packages/integration.md#install-from-npm) opisuje osobno serwer PostgreSQL i klienta HTTP. Kod źródłowy silnika oznaczono tagiem [reserve-v1.2.0](https://github.com/akariworks-dev/reserve/tree/reserve-v1.2.0). Tag `v1.2.0` należy do starszej wtyczki.
