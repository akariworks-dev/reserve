# Reserve 2.0.0-rc.3 · czy zmienić bazę danych?

**Zachowałbym PostgreSQL.** Największy powtarzalny zysk dla zapisów dała zmiana zakresu blokady dostępna już w RC3. Gdy osiem osób rezerwowało jeden zasób na różne dni, przepustowość wzrosła z 217 do 550 żądań/s. Nazwane zapytania przygotowane w połączeniu z tą opcją osiągnęły 718 żądań/s. Migracja do MySQL wymagałaby dodatkowo odtworzenia kilku gwarancji poza samym zapisem rezerwacji.

**[Druga część badania](continuation.md)** obejmuje pełny cykl rezerwacji i dostaw, optymalizacje Payload bez wyłączania historii oraz SQLite na dysku po przerwaniu procesu.

| Sytuacja w aplikacji | Co wybrać jako pierwsze | Powód |
| --- | --- | --- |
| Jeden popularny zasób lub sala, różne dni | Natywny PostgreSQL z `locking: 'resource-day'` dla kwalifikujących się zapisów | Krótsze oczekiwanie. P95 spadło z 48 do 22 ms |
| Głównie różne zasoby lub ten sam dzień | Pozostawić `locking: 'resource'` | Dodatkowe blokady dni mają koszt. Przy różnych zasobach wynik pogorszył się z 600 do 482 żądań/s |
| Liczne ponowienia albo złożone zapisy z odbiorcami | Przetestować nazwane zapytania pg na dedykowanej puli | Mniej pracy nad zapytaniami, bez zmiany modelu. Plan ogólny może zaszkodzić przy nierównych rozmiarach zakresów |
| Długie kalendarze i częste odczyty w środku zakresu | Sprawdzić ograniczony skan z osobnym indeksem dla długich alokacji | Mniej przeglądanych rekordów. Zachowuje wizyty wielodniowe |
| Wspólna transakcja z CMS | Payload z PostgreSQL, pomiar wywołań SQL i kosztu hooków | Oddzielny magazyn wymaga zmiany gwarancji atomowości |
| Wymóg infrastrukturalny MySQL | Osobny adapter i program zgodności | Możliwy technicznie. W pomiarach zapisu brak przewagi uzasadniającej koszt przejścia |

[Architektura, funkcje i plan migracji](architecture.md) · [Odtworzenie eksperymentu](reproduce.md) · [Wyniki główne CSV](results/summary.csv) · [Blokady CSV](results/locks.csv)

## Porównanie na tym samym silniku rezerwacji

Kod RC3 z commitu `e197828434e13c89dda476854ad4aa68818ed3ca`. Node 26.13.1, PostgreSQL 17.12, MySQL 8.4.13 InnoDB, pg 8.20.0 i mysql2 3.27.0. Obie bazy działały lokalnie w Dockerze. PostgreSQL miał włączone fsync i synchronous_commit. MySQL miał włączony binlog oraz ustawienia innodb_flush_log_at_trx_commit i sync_binlog równe 1. Nie osłabiałem trwałości zapisu.

Każda komórka podaje **żądania/s oraz p95 w ms**. P95 to czas, w którym zakończyło się 95% prób. Mediany z trzech rund, osiem jednoczesnych żądań, nowy zakres z małym katalogiem i bez historii na starcie każdej próby. Każda runda obejmuje 24 operacje rozgrzewki i 160 mierzonych wywołań na wariant. [Surowe wyniki](results/native.jsonl) pokazują rozrzut.

| Operacja | PostgreSQL RC3 | PostgreSQL z nazwanymi zapytaniami | MySQL, prototyp |
| --- | ---: | ---: | ---: |
| Dostępność dnia | 1677 / 6,0 | 1611 / 7,6 | 1509 / 8,0 |
| Wyszukanie 10 planów równoległych | 926 / 11,7 | 1200 / 12,9 | 1174 / 9,4 |
| Niezależne rezerwacje | 600 / 17,4 | 645 / 17,8 | 402 / 25,3 |
| Jeden zasób, różne dni | 217 / 48,0 | 246 / 40,5 | 162 / 56,1 |
| Jeden zasób, ten sam termin | 509 / 18,3 | 592 / 15,9 | 393 / 21,5 |
| Wspólna pula, limit właściciela, dwie dostawy | 162 / 53,9 | 181 / 44,7 | 102 / 78,6 |
| Ponowienie tego samego polecenia | 885 / 11,4 | 1545 / 6,0 | 753 / 13,3 |

W wyścigu o ten sam termin dokładnie jedna z ośmiu prób kończyła się zapisem. Pozostałe zwracały `slot_taken`. 509 prób/s oznacza wtedy około 64 nowych rezerwacji/s. Ponowienia nie tworzyły kolejnych zapisów. Skrypt sprawdzał liczbę stanów, alokacji, poleceń, zdarzeń i dostaw po każdej serii natywnej.

**Gdzie MySQL wypadł dobrze?** Przy jednym kliencie dostępność dnia osiągnęła 915 wobec 745 żądań/s w PostgreSQL. Przy ośmiu klientach MySQL miał dobrą medianę dla planowania, ale poszczególne rundy dały od 470 do 1319 żądań/s. Nie traktowałbym tej różnicy jako trwałej przewagi. Przy jednym kliencie prosty zapis dał odpowiednio 188 i 237 żądań/s, a złożony 97 i 122. Prototyp porównujemy z dopracowanym adapterem, więc liczby opisują te implementacje, bez wnioskowania o maksymalnej wydajności silników.

## Blokady i koszt równoległego zapisu

W drugiej, niezależnej próbie rozszerzyłem również MySQL o blokady dni. Poniżej mediana żądań/s z trzech rund po 256 prób. Dla tej samej maszyny i konfiguracji wyniki różnią się między próbami, dlatego najważniejszy jest kierunek zmian i zakres wyników w [CSV](results/locks.csv).

| Obciążenie jednego zasobu | PG zasób | PG dzień | PG dzień i nazwane SQL | MySQL zasób | MySQL dzień |
| --- | ---: | ---: | ---: | ---: | ---: |
| Osiem różnych dni | 229 | 740 | 907 | 160 | 401 |
| Kolejne godziny tego samego dnia | 248 | 203 | 294 | 157 | 154 |
| Walka o ostatnie miejsce | 510 | 625 | 500 | 365 | 395 |

Dla różnych dni najwolniejsza runda PG z blokadami dni osiągnęła 417 żądań/s, a najszybsza z blokadą zasobu 304. Dla kolejnych godzin zakresy nakładają się. Jeden dzień UTC nadal jest wspólną sekcją krytyczną. Globalne włączenie tej opcji bez pomiarów konkretnego ruchu jest ryzykowne.

**Dostępna dziś opcja RC3** w natywnym adapterze wygląda tak.

```js
const reserve = createReserve({
  storage: scope => createPostgresStorage(pool, { scope, locking: 'resource-day' }),
})
```

[Implementacja](../../postgres/src/locking.ts) blokuje dni UTC zajęte po uwzględnieniu buforów i zasobów wymaganych. Dotyczy samodzielnych `bookings.create` i `holds.create` ze stałym przydziałem. Automatyczny wybór, edycje, dołączone transakcje, serie i lista oczekujących zachowują pełną blokadę. Powyżej 64 kluczy działa mechanizm powrotu do pełnej blokady. Rozszerzenie tego trybu na dowolną sekwencję poleceń może [spowodować zakleszczenie](../lock-days/README.md).

**MySQL ma koszt dodatkowy.** W teście dwóch sesji przy REPEATABLE READ wcześniejszy zwykły odczyt dziennika utrwalił migawkę. Po zatwierdzeniu alokacji przez drugą sesję i uzyskaniu blokady katalogu kolejny zwykły odczyt pokazał 0 zajętych miejsc zamiast 1. Przy READ COMMITTED wynik był prawidłowy. To dowód na nieaktualny odczyt w tym protokole. Prototyp używa dedykowanej puli z READ COMMITTED i kolejnych blokad wierszy w stałej kolejności. Po 280 prostych zapisach zachował 280 wierszy synchronizacji, a w trybie różnych dni 560. W wariancie z dwiema dostawami po 184 rezerwacjach i ośmiu właścicielach zostało 560 wierszy. Dopiero dodatkowy mechanizm retencji lub inny protokół ograniczyłby wzrost tej tabeli.

## Ile kosztuje warstwa Payload

| Operacja | Natywny PG | Payload + PG | Payload + SQLite w pamięci |
| --- | ---: | ---: | ---: |
| Dostępność dnia | 1677 / 6,0 | 668 / 26,7 | 1318 / 11,5 |
| Niezależne rezerwacje | 600 / 17,4 | 68 / 174,2 | 87 / 96,5 |
| Złożony zapis z dwiema dostawami | 162 / 53,9 | 15 / 583,5 | 45 / 182,2 |
| Ponowienie polecenia | 885 / 11,4 | 373 / 23,5 | 1006 / 8,0 |

Payload 4.0.0-beta.15, układ indexed, trzy rundy po 80 operacji po rozgrzewce. Kolumny pokazują żądania/s oraz p95 w ms. Wariant SQLite w pamięci ma pojedynczy serializowany zapis i nie mierzy trwałości dyskowej. To kontrola kosztu integracji. [Osobna próba](continuation.md) obejmuje także SQLite na dysku. Nie można z niej wyprowadzić rekomendacji dla wielu instancji aplikacji.

[Osobny pomiar wywołań sterownika](results/calls.jsonl) tłumaczy część różnicy. Prosta rezerwacja wymagała 9 wywołań na natywnym PG, 12 na MySQL i 25 przez Payload na PG. Przy bardziej złożonej operacji było ich odpowiednio 14, 21 i 47. Dla odczytu dnia wszystkie trzy wykonały po 3 wywołania. Liczba wywołań uwzględnia rozpoczęcie i zatwierdzenie transakcji. Nie mierzy liczby pakietów sieciowych ani udziału czasu spędzonego w hookach.

## Dostępność na dużym kalendarzu

Obecny indeks B-tree ma kolejność `(scope, resource, high, low)`. Warunek `high > from AND low < to` dobrze działa, jeśli za początkiem wyszukiwanego okna pozostało niewiele wizyt. Na początku zakresu baza może obejrzeć znaczną część późniejszych rezerwacji, żeby zwrócić ten sam jeden dzień.

### Próba sześciu indeksów PostgreSQL

[Milion alokacji, 100 pracowników](results/indexes.jsonl). Jeden dzień zwracał 24 wiersze. Czasy odczytu to mediany siedmiu ciepłych wykonań EXPLAIN ANALYZE w ms. Wstawienie to mediana pięciu paczek po 1000 wierszy w tabeli tymczasowej, bez trwałego zatwierdzenia, WAL i kluczy obcych. Rozmiary obejmują tylko badane indeksy. Przy budowie ostatniego indeksu krótko pracowały też testy zgodności.

| Indeks | Początek 1% | Środek 50% | Koniec 99% | Wstawienie 1000 | MiB | Ocena |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| B-tree od końca wizyty, RC3 | 1,216 | 0,710 | 0,063 | 19,4 | 47 | Dobry dla najnowszych terminów, drogi początek |
| B-tree od początku wizyty | 0,051 | 0,438 | 0,882 | 9,6 | 47 | Odwraca problem na końcu zakresu |
| B-tree z dodatkowymi kolumnami | 1,507 | 0,754 | 0,051 | 10,7 | 74 | Większy indeks, mały zysk na końcu |
| Dwa B-tree według wygaśnięcia | 1,162 | 0,695 | 0,067 | 10,1 | 47 | Bez istotnej przewagi odczytu |
| GiST na przedziale | 0,420 | 0,321 | 0,302 | 24,5 | 79 | Wyszukiwanie 30 dni w środku trwało 9,12 ms wobec 0,80 ms w RC3 |
| GiST z zakresem klienta i zasobem | 0,158 | 0,218 | 0,178 | 135,0 | 130 | Równy odczyt, większy koszt zapisu, rozszerzenie btree_gist i predykat `&&` |

### Prototyp ograniczonego skanu

W [wariancie PostgreSQL](bounded.mjs) zachowuję wszystkie filtry RC3 i dzielę wyniki na dwie rozłączne części w jednym zapytaniu `UNION ALL`. Pierwsza ma `high < to + 86400000`. Druga obejmuje pozostałe końce oraz warunek `high - low > 86400000` i korzysta z dodatkowego indeksu częściowego dla długich alokacji. Skoro `low < to`, każdy pasujący wiersz z drugiej części musi być dłuższy niż doba. Równość na granicy trafia do drugiej części, a duplikaty pozostają osobnymi jednostkami zajętości. **Doba jest parametrem podziału, bez limitu długości wizyty.** Przy dużym udziale długich rezerwacji trzeba dobrać próg ponownie.

W [wariancie MySQL](windows.mjs) kolumna generowana wskazuje, czy alokacja jest dłuższa niż doba. Indeks ma postać `(scope, resource, extended, high, low)`. Dla krótkich wizyt dodaję górną granicę końca. Długie są sprawdzane osobno w tym samym predykacie. Ta próba dotyczy tylko SQL i nie jest włączona w prototyp zapisu.

| Odczyt SQL z klientem, p50 w ms | Początek 1% | Środek 50% | Koniec 99% | 30 dni w środku |
| --- | ---: | ---: | ---: | ---: |
| PG zwykły | 3,760 | 2,076 | 0,595 | 3,347 |
| PG ograniczony | 0,771 | 0,668 | 0,648 | 1,670 |
| MySQL zwykły | 13,830 | 5,885 | 0,622 | 7,742 |
| MySQL ograniczony | 0,619 | 0,625 | 0,506 | 2,013 |

[Próba 400 tys. alokacji](results/windows.jsonl) obejmowała 16 pracowników, 5 rozgrzewek i 40 pomiarów na okno w jednej sesji. Zestawy wyników porównano z niezależnym wyliczeniem w JavaScript. MySQL korzystał z `execute`, PG ze zwykłego parametryzowanego zapytania. Warto porównywać zmianę w każdym silniku osobno. Nie mierzono tu kosztu utrzymania nowego indeksu na trwałej tabeli pod obciążeniem zapisem.

### Sprawdzenie przez API Reserve

[Osobna próba](results/dense.jsonl) objęła 400 tys. alokacji w jednym zakresie w PostgreSQL, 16 pracowników, cztery równoległe żądania, 12 fal rozgrzewki i 100 mierzonych fal. Każdy odczyt porównano z wynikiem zwykłego adaptera. W tabeli **p95 w ms**, po 400 próbek na komórkę. W tabelach bazy pozostał także odrębny zakres 400 tys. rekordów z próby kalibracyjnej. Ustawiono zegar testowy przed najwcześniejszą datą, aby silnik nie odrzucał zapytań dotyczących przeszłości.

| Operacja | PG RC3 | Nazwane SQL | Ograniczony skan | Obie zmiany |
| --- | ---: | ---: | ---: | ---: |
| Dzień blisko początku | 13,56 | 15,78 | 7,41 | 4,87 |
| Dzień w środku | 8,33 | 8,17 | 6,19 | 4,73 |
| Dzień blisko końca | 3,65 | 4,03 | 4,52 | 3,84 |
| Plany równoległe w środku | 12,78 | 11,30 | 9,55 | 7,19 |

Wniosek zależy od położenia szukanego dnia względem pozostałych alokacji. W systemie z wieloletnią historią i krótkim horyzontem przyszłych wizyt zwykły indeks może być najlepszy. Jeżeli dominują daty otoczone wieloma późniejszymi wizytami, najpierw sprawdziłbym ograniczony skan. Dla sprzętu produkcyjnego trzeba doliczyć koszt indeksu, wdrożenia i gorsze przypadki planu ogólnego. Nazwane zapytania wymagają też zgodnej konfiguracji pośrednika połączeń oraz zarządzania nazwami i zmianami schematu.

## Co zweryfikowałem

- Kompilacja i kontrola typów `npm run check` przeszły. Zestaw `contract` bez zmiennej połączenia zakończył się wynikiem 463 zaliczone, 5 pominiętych testów PostgreSQL. Osobno zaliczono 150/150 testów PostgreSQL oraz 71/71 testów Payload z PostgreSQL. Powtórzenie pakietu 150 testów z eksperymentalnym ograniczeniem skanu i nazwanymi zapytaniami również przeszło. [Podsumowania](results/contracts.txt) dotyczą częściowo wspólnych scenariuszy.
- [62/62 testy porównawcze](results/check.txt) obejmują sześć konfiguracji i dodatkowe próby. Sprawdzają m.in. wycofanie w trakcie zapisu, konflikt rewizji, utratę ważności sesji, limit właściciela, ponowienie po anulowaniu, dostawy, przejęcie dzierżawy, wykluczenia w odczycie serii, 24 równoczesne żądania, bufory o północy oraz długie i powielone alokacje. Test REPEATABLE READ celowo potwierdza wystąpienie nieaktualnego odczytu.
- MySQL przeszedł sprawdzony zakres funkcji adaptera. Nie zaimplementowałem w nim wspólnej transakcji hosta, trwałego dziennika serii, listy oczekujących, magazynu kalendarzy ani adaptera Payload. Nie sprawdzałem odtworzenia całej instalacji po awarii. Pełnej równoważności z RC3 nie można zadeklarować.
- Testy są lokalne i syntetyczne. Nie obejmują ruchu użytkowników, dużej odległości sieciowej, wysokiej dostępności, kosztu operacyjnego, opóźnień dostaw zewnętrznych ani wielogodzinnej stabilności. Zmienność między rundami jest duża. Prototypy pozostają w katalogu eksperymentu, bez zmian opublikowanego API, zależności pakietów lub produkcyjnego schematu.

## Proponowana kolejność wdrażania

1. **Ustalić rzeczywiste wąskie gardło.** Zmierzyć p50, p95 i p99 według operacji i wyniku, oczekiwanie na połączenie i blokadę, czas SQL i COMMIT, odsetek ponowień, udział zapisów równoległych na ten sam zasób w różnych dniach, wielkość kolejek i położenie okna w danych. Wykorzystać obserwatora Reserve, statystyki puli, `pg_stat_statements`, `pg_stat_activity` i plany na reprezentatywnej kopii.
2. **Jeżeli dominuje oczekiwanie na zasób**, przetestować istniejące `resource-day` na wybranym zakresie. Nie rozszerzać stosowania na transakcje hosta. Obserwować konflikty, zakleszczenia, WAL i MultiXact. Powrót do `resource` nie wymaga migracji.
3. **Jeżeli dominują odczyty**, porównać obie ścieżki na tych samych wejściach z zamrożonym czasem i dużymi zakresami. Wymagać identycznych alokacji i planów. Osobno zmierzyć zapis po dodaniu indeksu częściowego. Wdrożyć za opcją konfiguracyjną. Przy regresji przywrócić stary predykat przed usunięciem dodatkowego indeksu.
4. **Jeżeli dominuje Payload**, profilować dodatkowe zapytania i hooki. Optymalizować grupowanie operacji z zachowaniem hooków, wersji i transakcji CMS. Dla niezależnego serwera korzystać z adaptera natywnego. Nie dzielić zapisów jednego kalendarza między dwa magazyny.
5. **Kryterium decyzji** to zerowe rozbieżności funkcjonalne i poprawa p95 przy docelowym ruchu bez nieakceptowalnej regresji p99, kosztu zapisu lub kolejki. MySQL rozważyć ponownie po pojawieniu się konkretnego wymogu operacyjnego albo powtarzalnej przewagi w rzeczywistym profilu. [Plan dojścia do zgodności](architecture.md) opisuje zakres prac i bezpieczny powrót.
