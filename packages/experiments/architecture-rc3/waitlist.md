# Kolejka oczekujących w Reserve 2.0.0-rc.3

Porównałem działanie natywnego adaptera na lokalnym PostgreSQL 17 przed zmianą kolejki i po niej. [Skrypt](waitlist.mjs) · [Pomiary przed zmianą](waitlist-before.jsonl) · [Pomiary po zmianie](waitlist-after.jsonl)

## Koszt całego wywołania

Każda kolejka obejmuje dwa zgłoszenia na ten sam termin. Pierwszy przebieg składa ofertę, drugi zastaje zajęty termin. Osobne wywołanie `expire` przesuwa zegar za ostatnią wizytę i wygasza partię o podanym rozmiarze. Licznik rejestruje wszystkie wywołania `client.query` od wejścia do powrotu z metody, w tym sterowanie transakcjami. Nie obejmuje przygotowania danych.

| Operacja | Rozmiar | Przed | Po | Spadek liczby poleceń |
| --- | ---: | ---: | ---: | ---: |
| Wolne terminy | 25 | 356 | 281 | 21,1% |
| Zajęte terminy | 25 | 256 | 206 | 19,5% |
| Wygaszenie wpisów | 25 | 31 | 7 | 77,4% |
| Wolne terminy | 100 | 1406 | 1106 | 21,3% |
| Zajęte terminy | 100 | 1006 | 806 | 19,9% |
| Wygaszenie wpisów | 100 | 106 | 7 | 93,4% |

Dotychczas każde sprawdzenie kolejki w `poll` zakładało blokadę dla losowego klucza i szukało wcześniejszego wyniku. Udana oferta zapisywała też wynik pod tym kluczem. Nikt nie mógł go odzyskać, bo klucz istniał tylko w trakcie wywołania. Usunąłem te operacje z automatycznego skanowania. Bezpośrednie wywołania `match` nadal można ponowić z tym samym kluczem. Zapisy blokady terminu i powiadomienia o ofercie pozostają transakcyjne.

Wygaszanie nadal wybiera zgłoszenia według terminu i identyfikatora oraz pomija zablokowane wpisy. PostgreSQL w jednym poleceniu zapisuje wszystkie wybrane zmiany i zdarzenia. W razie konfliktu jednego zdarzenia wycofuje całą partię. Zaletą jest stała liczba poleceń, kosztem większego parametru JSON oraz dodatkowej gałęzi SQL w adapterze. Limit wynosi 100 wpisów. Payload i zewnętrzne adaptery zachowują zapis pojedynczych wpisów.

## Koszt odczytu jednej strony

Dla 25 tys. syntetycznych zgłoszeń zmierzyłem osobno trzy zapytania pobierające pierwsze 25 kluczy. Poniżej mediana czasu wykonania po stronie serwera z dziewięciu prób w końcowym przebiegu, po rozgrzaniu pamięci podręcznej. Pomiary wykorzystują `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)`. Wykluczają planowanie, transport, późniejsze blokady i wystawianie ofert.

| Liczba osób w kolejce | DISTINCT ON z dokumentem | DISTINCT kluczy | Przejścia po indeksie |
| ---: | ---: | ---: | ---: |
| 1 | 0,033 ms | 0,035 ms | 0,529 ms |
| 10 | 0,180 ms | 0,170 ms | 0,600 ms |
| 1000 | 16,777 ms | 15,988 ms | 0,666 ms |

- Poprzednie zapytanie z `DISTINCT ON` jest proste i szybkie dla krótkich kolejek. Pobiera jednak dokument, który może już być nieaktualny w chwili wystawiania oferty.
- Samo `DISTINCT` ogranicza przesyłane dane. Nadal przechodzi przez powtarzające się klucze.
- Wybrany wariant przechodzi do następnego większego klucza po istniejącym indeksie `waiting_order`. Kosztuje około 0,5 ms więcej na stronie najkrótszych kolejek. Przy tysiącu osób na kolejkę skraca odczyt strony około 25 razy. Ten wynik dotyczy wyłącznie omawianego zapytania. Niewygaszone w bazie zaległe wpisy nadal mogą wydłużyć wyszukiwanie.

Po pobraniu strony każda próba ustala aktualne pierwszeństwo i waliduje wpis pod blokadą. Zablokowany lider wstrzymuje tylko swoją kolejkę. Każda oferta ma własną transakcję, więc awaria jednej kolejki nie cofa wcześniejszych ofert. Koszt całej strony wciąż rośnie z liczbą różnych terminów.

## Odtworzenie

W katalogu `packages` z zainstalowanymi zależnościami ustaw `RESERVE_TEST_PG` na jednorazową lokalną bazę `reserve_contract` pod adresem `127.0.0.1`. Skrypt zakłada schematy, wykonuje ANALYZE i zapisuje testowe rezerwacje. Do porównania wersji użyj tego samego skryptu i osobnej bazy dla każdego przebiegu.

```sh
npm run check
node experiments/architecture-rc3/waitlist.mjs
npm run test:postgres
```
