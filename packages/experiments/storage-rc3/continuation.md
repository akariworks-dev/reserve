# Pełny cykl rezerwacji, Payload i trwały SQLite

**Zostałbym przy PostgreSQL.** W integracji z Payload zacząłbym od grupowania pracy kolejki przy wielu odbiorcach oraz od węższych blokad przy rezerwacjach jednego zasobu na różne dni. Oba prototypy zachowały historię CMS w sprawdzonych scenariuszach. Dla natywnego adaptera kolejnym kandydatem są nazwane zapytania przygotowane.

[Porównanie adapterów i indeksów](README.md) · [Architektura i ryzyka migracji](architecture.md) · [Jak odtworzyć próby](reproduce.md)

## Co dzieje się po utworzeniu rezerwacji

[Scenariusz](journey.mjs) obejmuje osiem kolejnych wywołań klienta. Klient sprawdza dostępność, zakłada tymczasową blokadę terminu, zamienia ją w rezerwację, przesuwa wizytę z 10 na 12, potwierdza ją, odczytuje i anuluje. Na końcu powtarza pierwsze utworzenie z tym samym kluczem. Powinien otrzymać pierwotny wynik mimo zmienionego stanu. Osiem osób ma własnych pracowników i wspólną pulę o pojemności 8. Limit jednej aktywnej rezerwacji na osobę sprawdza też, czy po anulowaniu można zająć następny termin.

| Adapter natywny | Cykle/s | Zakres rund | p50 cyklu w ms | p95 cyklu w ms | Dostawy/s w osobnej fazie |
| --- | ---: | ---: | ---: | ---: | ---: |
| PostgreSQL RC3 | 29,4 | 13,0–38,2 | 252,1 | 334,1 | 241,7 |
| PostgreSQL z nazwanymi zapytaniami | 34,4 | 24,7–49,9 | 227,7 | 270,4 | 326,4 |
| MySQL 8.4, prototyp | 16,3 | 12,8–26,4 | 451,6 | 579,1 | 165,5 |

[Podsumowanie CSV](results/journey.csv) · [Dwanaście rund](results/repeat.jsonl) · [Wstępne trzy rundy](results/journey.jsonl)

Mediany z 12 rund, każda po 40 pełnych cykli na adapter. Każda z sześciu kolejności adapterów wystąpiła dwukrotnie. Klienci pracowali niezależnie, bez przerwy między cyklami. Razem w tej serii 1440 cykli i 14 400 dostaw. PostgreSQL 17.12 i MySQL 8.4.13 działały lokalnie z ustawieniami trwałości opisanymi w pierwszej części. Wszystkie trzy warianty stosowały blokadę całego zasobu.

**Nazwane zapytania dały o 17% wyższą medianę przepustowości i o 19% niższe p95 cyklu niż RC3.** Wygrały z RC3 w 10 z 12 rund pod względem przepustowości oraz w 10 z 12 pod względem p95. MySQL wyprzedził RC3 przepustowością w jednej rundzie, w żadnej nie miał niższego p95. [Prototyp klienta pg](db.mjs) przypisuje nazwę każdemu powtarzalnemu tekstowi parametryzowanego SQL Reserve na dedykowanej puli. Przed wdrożeniem warto ograniczyć liczbę różnych nazw, sprawdzić plany dla małych i dużych zakresów oraz współpracę z używanym mechanizmem współdzielenia połączeń.

Wstępne trzy rundy dały odpowiednio 33,8, 43,9 i 22,7 cyklu/s w kolejności z tabeli. Dłuższy pomiar podtrzymał kolejność, ale zmniejszył przewagę nazwanych zapytań. Rozrzut jest duży. Wyniki opisują lokalne implementacje na syntetycznych danych. Nie pozwalają prognozować pojemności serwera produkcyjnego.

Dwa równoległe zadania w jednym procesie Node opróżniały kolejkę po zakończeniu pomiaru interakcji. Każdy z dwóch odbiorców musiał dostać rewizje 1–5 każdej wizyty w odpowiedniej kolejności. Skrypt sprawdzał brak duplikatów identyfikatorów dostaw, pustą kolejkę na końcu i zwolnienie zajętości. Test obejmuje lokalną obsługę dostaw. Nie uwzględnia czasu zewnętrznego API, awarii po wysłaniu wiadomości ani pracy kolejki podczas zapisów.

**Jak oszacować zaległości.** Jeden pełny cykl generuje tu 10 dostaw. Przy 30 cyklach/s potrzeba co najmniej 300 dostaw/s, zanim uwzględnimy ponowienia i zapas. Warto mierzyć wiek najstarszej oczekującej dostawy, także gdy samo API ma dobre czasy odpowiedzi. Wyników z obu faz nie można sumować ani użyć do wyznaczenia wydajności przy jednoczesnej pracy.

## Jak obniżyć koszt Payload, zachowując historię

Próba obejmuje Payload 4.0.0-beta.15, PostgreSQL 17.12 i układ `indexed`. W tym środowisku limit wynosił 100 wersji na dokument. **Prosta rezerwacja to 4 nowe dokumenty, złożona to 7.** W drugim przypadku są to stan rezerwacji, dwie alokacje, zapis polecenia, zdarzenie i dwie dostawy. Dla każdego dokumentu zaobserwowałem utworzenie, ponowny odczyt, zapis wersji i sprawdzenie limitu wersji. Z 47 wywołań SQL aż 14 należało do dwóch ostatnich kategorii. To liczba wywołań sterownika. Nie określa udziału w całym czasie.

<!-- CMSCHART -->

| Scenariusz i wariant | Próby/s | Zakres rund | p95 w ms | SQL na próbę | Nowe wersje CMS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Różne dni, RC3 | 42,4 | 26,5–43,6 | 202,05 | 25 | 4 |
| Różne dni, blokady dni | 65,4 | 51,4–105,2 | 137,73 | 26 | 4 |
| Różne dni, blokady dni i szybsze odczyty | 72,3 | 58,3–93,3 | 127,29 | 26 | 4 |
| 2 odbiorców, RC3 | 18,6 | 12,9–20,3 | 450,31 | 47 | 7 |
| 2 odbiorców, grupowanie | 21,9 | 17,9–22,7 | 371,05 | 43 | 7 |
| 2 odbiorców, grupowanie i dni | 18,8 | 14,6–23,0 | 480,42 | 44 | 7 |
| 6 odbiorców, RC3 | 10,6 | 7,5–12,0 | 790,46 | 79 | 11 |
| 6 odbiorców, grupowanie | 13,7 | 11,3–17,4 | 586,11 | 63 | 11 |
| Ponowienie, RC3 | 380,7 | 351,9–495,8 | 22,04 | 5 | 0 |
| Ponowienie, odczyt samego wyniku polecenia | 482,0 | 429,6–598,6 | 18,89 | 5 | 0 |

[Wszystkie warianty CSV](results/cms.csv) · [72 serie pomiarowe](results/cms.jsonl) · [Skrypt obciążenia](cms-load.mjs)

Łącznie 4608 mierzonych wywołań. Osiem klientów wysyła żądania falami, po 16 operacjach rozgrzewki mierzymy 64. Mediany z trzech rund z rotacją wariantów. Wyniki porównuję z kontrolą RC3 w tej samej próbie. W pierwszej części badania użyłem innej liczby operacji i osobnego uruchomienia. Nowe zakresy zaczynały z pustą historią. W wielu wierszach zakresy wyników się pokrywają. Dla różnych dni nawet najsłabsza runda z węższymi blokadami wyprzedziła najlepszą rundę RC3.

### Rozwiązania i ich koszty

1. **Blokady dni** (`days`). Przeniosłem pomysł z adaptera natywnego do samodzielnych utworzeń ze stałym przydziałem w Payload. Współdzielona blokada katalogu wciąż koliduje z pełną blokadą starszego zapisu. Dodatkowe klucze chronią zasób i zajęte dni UTC wraz z buforami. Powyżej 64 kluczy lub przy wykrytych niestandardowych hookach prototyp wraca do pełnej blokady. Transakcje dołączone do CMS pozostają na poprzedniej ścieżce blokowania. Koszt to dodatkowe wywołanie SQL. Przy wspólnej puli na ten sam dzień p95 po dołożeniu tej opcji do grupowania wzrosło z 371 do 480 ms.
2. **Grupowanie i krótsze odczyty** (`batch`). Dla standardowych kolekcji pobieram tylko wynik polecenia. Przy wielu odbiorcach zajmuję uporządkowane blokady jednym zapytaniem i dopiero w następnym odczytuję pierwsze pozycje wszystkich kolejek przez `DISTINCT ON`. Oddzielny odczyt w READ COMMITTED uwzględnia pracę zatwierdzoną podczas oczekiwania na blokadę. Każda zmiana nadal przechodzi przez Local API w tej samej transakcji. Przy sześciu odbiorcach p95 spadło o 26%. Ryzykiem są własne pola i hooki aplikacji. Wymagają kontroli konfiguracji i powrotu do ścieżki RC3. Wariant `both` łączy tę zmianę z blokadami dni. Dla prostego zapisu bez dostaw wykorzystuje tylko szybszy odczyt polecenia i blokadę dni.
3. **Zmiana retencji** (`retain`). Ustawienie `maxPerDoc: 0` dla poleceń, zdarzeń i alokacji wyłącza limit wersji tych kolekcji. W RC3 tworzy się te dokumenty lub usuwa, bez regularnych aktualizacji. Dla prostych niezależnych rezerwacji pozostały 4 wpisy historii, liczba wywołań SQL spadła z 25 do 22, a mediana wzrosła z 54,8 do 73,2 prób/s. Zewnętrzny zapis do tych kolekcji mógłby pozostawić nieograniczoną historię. Potrzebna jest decyzja o retencji i test rzeczywistych modyfikacji. Wariant `all` łączy tę zmianę z `both`.
4. **Wyłączenie wersji** (`noVersions`). Dla prostego zapisu osiągnąłem 99,0 prób/s, a dla dwóch odbiorców 29,5. Znika historia dokumentów Payload. Dziennik poleceń i rewizje Reserve pełnią inne funkcje. Odrzucam ten wariant przy wymaganiu zachowania funkcjonalności.

### Co sprawdziłem

- [71 z 71 testów istniejącego zestawu Payload](results/cms-contract.txt) z włączonym wariantem `both` w ścieżkach PostgreSQL spełniających warunki.
- [23 z 23 dodatkowych testów](results/cms-check.txt) obejmują m.in. zachowanie historii przy potwierdzeniu, anulowaniu i ponowieniu, wycofanie całej operacji po błędzie drugiej dostawy, hook odczytu polecenia, bufor na granicy doby, równoległe użycie RC3 oraz zmianę kolejki przez pracownika kończącego transakcję zatwierdzeniem lub wycofaniem. [Kod testów](cms-check.mjs).
- Po każdej serii sprawdziłem liczby dokumentów oraz, gdy wersjonowanie działało, liczbę wersji i ich różnych dokumentów nadrzędnych. W wyścigu o termin wygrywała dokładnie jedna z ośmiu prób.

[Prototyp](cms-options.mjs) i [moduł testowy](cms-preload.mjs) służą tylko do badania. Wydanie wymagałoby zmian w TypeScript, m.in. rozszerzenia typów [odczytów kolekcji](../../payload/src/sql.ts) oraz testów dodatkowych wtyczek, zagnieżdżonych pól, wbudowanych pól użytkownika i transakcji inicjowanych przez hooki. Nie ma gwarancji zgodności z dowolną konfiguracją CMS. Wdrożyłbym każdą opcję oddzielnie, z możliwością wyłączenia jej bez migracji danych.

## SQLite na dysku i odzyskiwanie po przerwaniu procesu

| Operacja przez Payload | DELETE, próby/s | WAL, próby/s | DELETE, p95 ms | WAL, p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Dostępność dnia | 1051,2 | 1097,0 | 10,7 | 9,6 |
| Wyszukanie planów | 839,8 | 839,8 | 14,2 | 13,3 |
| Różne zasoby | 43,8 | 42,6 | 188,8 | 216,3 |
| Jeden zasób, różne dni | 40,3 | 45,1 | 216,0 | 214,1 |
| Jeden termin, 1 sukces na 8 | 115,0 | 121,7 | 83,7 | 74,6 |
| Wspólna pula, limit i 2 odbiorców | 23,8 | 27,7 | 351,0 | 300,0 |
| Ponowienie | 239,2 | 155,2 | 36,1 | 49,2 |

[Zakresy i percentyle CSV](results/disk.csv) · [DELETE](results/delete.jsonl) · [WAL](results/wal.jsonl) · [Konfiguracja](sqlite-disk.mjs)

SQLite 3.45.1 przez adapter Payload i libSQL. Potwierdziłem tryb dziennika oraz `synchronous=FULL` w trzech kolejnych transakcjach kontrolnych. Osiem klientów, pojedynczy proces z serializacją zapisu, po 24 operacjach rozgrzewki 80 mierzonych prób, po trzy rundy. Łącznie 3360 wywołań. Tryby uruchamiałem osobno. Pod koniec próby DELETE wystartował też kontener MySQL. Przy ponowieniach rozrzut WAL sięgał 154–449 prób/s.

**WAL pomógł przy złożonym zapisie, za to przy niezależnych rezerwacjach oba tryby były blisko siebie.** W pamięci te dwie operacje osiągały odpowiednio 44,5 i 87,1 prób/s. W małej instalacji SQLite na dysku może wystarczyć i upraszcza obsługę serwera. Wymaga koordynacji wszystkich zapisów, również zadań w tle. Sam WAL nie zapewnia wielu równoległych piszących. Przy wielu instancjach aplikacji wybrałbym PostgreSQL.

**Oba tryby przeszły [próbę restartu](results/restart.jsonl).** Po jednej zatwierdzonej rezerwacji [skrypt](sqlite-restart.mjs) zakończył proces z drugą widoczną wewnątrz otwartej transakcji. Nowy proces na tym samym pliku odtworzył wynik pierwszej, nie znalazł drugiej, obsłużył dokładnie dwie dostawy i przyjął ponowioną drugą operację. Kontrola integralności, kluczy obcych, sześć kontroli magazynu i odzyskiwanie kolejki przeszły pomyślnie. Próba dotyczy zakończenia procesu Node. Utrata zasilania, awaria nośnika, odtworzenie kopii i niezależni piszący na kilku hostach pozostają poza zakresem.

## Decyzja dla projektu

Przy wymaganiu zachowania wszystkich obecnych integracji **nie widzę uzasadnienia dla wymiany silnika**. MySQL obsłużył pełny badany cykl jednej rezerwacji. Nadal wymaga osobnego wdrożenia transakcji hosta, trwałych serii, listy oczekujących, kalendarzy i integracji z Payload. [Plan migracji](architecture.md) opisuje te zależności.

Pierwszy eksperyment na kopii rzeczywistej instalacji wybrałbym na podstawie profilu ruchu. Przy wielu odbiorcach zacząłbym od `batch`. Przy popularnym zasobie rezerwowanym na różne dni od blokad dni. W niezależnej usłudze PostgreSQL sprawdziłbym nazwane zapytania z używanym pośrednikiem połączeń i wielkościami zakresów. Warunkiem wdrożenia są identyczne odpowiedzi, historia, zajętość i kolejność dostaw oraz korzystne p95 bez regresji p99 i wzrostu zaległości. Nie zmieniałem kodu produkcyjnego ani konfiguracji aplikacji.
