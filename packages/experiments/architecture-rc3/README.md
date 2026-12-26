# Reserve 2.0.0-rc.3 · przegląd architektury

**Zachowałbym silnik rezerwacji i PostgreSQL. Najwięcej problemów da się usunąć, ustalając, który moduł odpowiada za daną regułę i kiedy ją stosuje.** Dziś planista odkrywa część ograniczeń dopiero po wygenerowaniu terminów. Serie odtwarzają fragmenty reguł pojedynczej wizyty, a ich adapter sam obsługuje fragmenty protokołu PostgreSQL. Utrudnia to optymalizację i sprzyja rozbieżnościom.

Punktem odniesienia dla przeglądu jest commit `e197828` sprzed poprawek. [Osobna weryfikacja zmian adaptera Payload](payload.md) obejmuje również pomiar dla 100 wizyt. [Analiza kolejki oczekujących](waitlist.md) porównuje trzy zapytania dla 25 tys. wpisów oraz koszty skanowania i wygaszania. [Metoda i instrukcja odtworzenia](reproduce.md) · [Wyniki testów](tests.txt)

| Kolejność | Moduły | Co zmienić | Jak poznać, że działa |
| --- | --- | --- | --- |
| 1 | contracts, recurrence | Jedna walidacja reguły i wspólne wyliczanie terminu wygaśnięcia | Literówka daje tę samą odpowiedź. Przekroczenie czasu ma właściwy powód i indeks |
| 2 | engine, planner, search | Uwzględnić znane granice czasu przed generowaniem terminów | Ta sama oferta przy mniejszej liczbie ocen. Brak utraty wyników na granicach dat |
| 3 | recurrence, postgres | Jeden odczyt aktywności właściciela na serię i wspólny zapis kolejki | Liczba odczytów limitu nie rośnie z liczbą nowych wizyt. Wycofanie, ponowienie i kolejność zdarzeń zachowane |
| 4 | metrics, adaptery transakcji | Rozdzielić wyniki wywołań i zatwierdzeń | Wycofanie całej serii nie zwiększa liczby zatwierdzonych wizyt |
| 5 | Payload, waitlist | Grupowy odczyt strony kolejek | Maleje liczba odczytów przy zachowaniu priorytetu i kolejności |
| Przed wydaniem | kompilacja, pakowanie | Pakować tylko wynik bieżącej kompilacji | Usunięty moduł znika z archiwum także po ponownym lokalnym buildzie |

## 1. Serie mają kilka definicji poprawnego żądania

**Odtworzyłem rozbieżność bez współbieżności.** W regule trzech wizyt podałem `exlude` zamiast `exclude`. Funkcja `previewAvailability` zwróciła trzy wizyty. Walidator trasy podglądu i tworzenie serii przez `executeSeries` odrzuciły to samo pole jako `unknown_field`. To istotne przy integracjach JavaScript i obiektach z formularzy. [Wyniki](paths.jsonl).

Lista pól jest w [kontrakcie serii](../../contracts/series.ts) i [tworzeniu serii](../../recurrence/src/operations.ts#L34). [Lokalny podgląd](../../recurrence/src/recurrence-availability.ts#L24) przekazuje regułę do generatora dat. Proponuję jeden parser struktury reguły i wartości domyślnych używany przez obie drogi. Oddzieliłbym go od rozwijania dat w strefie czasowej. Przy ponowieniu trzeba najpierw sprawdzić klucz i znormalizowaną intencję, aby zmiana danych o strefach nie unieważniła zapisanego wyniku. Zachowałbym udokumentowaną kolejność błędów dla niepoprawnego klucza.

**Druga rozbieżność dotyczy czasu.** Przy `pendingMs = 1000` przesunąłem zegar o 1001 ms między pierwszą i drugą wizytą, obie były jeszcze daleko w przyszłości. Podgląd uznał serię za dostępną. Zapis zwrócił `past` przy indeksie 0 i poprawnie wycofał całość. [Podgląd](../../recurrence/src/recurrence-availability.ts#L107) wpisuje do propozycji `expiresAt: null`. [Zapis](../../recurrence/src/operations.ts#L81) używa rzeczywistego terminu i łączy upływ czasu potwierdzenia z rozpoczęciem wizyty. [Próby z zegarem](scenarios.jsonl).

Podgląd jest doradczy. Problemem jest zgubienie informacji, **dlaczego** seria przestała być wykonalna. Wyprowadziłbym obie propozycje z tej samej [funkcji stanu](../../engine/src/lifecycle.ts#L92) i wspólnej końcowej oceny terminów. Rozdzieliłbym wewnętrznie `pending_expired` i `past`. Publiczne kody mają już odbiorców i testy, więc ich zmianę trzeba wersjonować. Zachować ponowną ocenę po oczekiwaniu na blokadę i przed zakończeniem partii.

## 2. Planista za późno poznaje minimalne wyprzedzenie

Użyłem wbudowanej [reguły okna rezerwacji](../../engine/src/domain/bookingWindow.ts#L26), 20 pracowników, siatki jednominutowej i siedmiu dni po osiem godzin. Usługa trwała godzinę. Minimalne wyprzedzenie wykluczało pierwsze sześć dni. Reguła pozostała włączona w obu próbach.

| Publiczne API | Tylko reguła | Ta sama reguła i odpowiadające jej notBefore |
| --- | --- | --- |
| search, pierwszy wynik | 50 521 pełnych ocen | 1 ocena, identyczny wynik |
| findPlans, limit 1 | 33 300 ocen, przerwanie z narrow_range | 20 kandydatów, 1 pełna ocena i poprawny plan |

To liczby wykonanych ocen, bez przeliczenia na przyspieszenie w czasie. [Kod próby](paths.mjs) · [Pomiary](paths.jsonl) · [378 porównań zgodności](window.json).

[Wspólna funkcja rangeCutoff](../../engine/src/ranges.ts#L61) uwzględnia zegar, ustawienie wygasania i `notBefore`. Dodałbym do niej najwcześniejszy dopuszczalny start znany z wbudowanej reguły. Obliczenie powinno używać chwili decyzji tej samej operacji. Wziąć maksimum z istniejących ograniczeń. Zachować pełną kontrolę polityk dla każdego zwracanego planu i ponowną weryfikację przy zapisie. Własne funkcje aplikacji pozostawić bez zmian. Nie wolno rozpoznawać semantyki polityki po samym napisie `code`.

W [próbie porównawczej](window.mjs) pełne odpowiedzi były identyczne dla siedmiu projekcji, trzech typów usługi, UTC i obu zmian czasu w Warszawie. To test dostępnego parametru API przy stałym zegarze. Wewnętrzne przekazywanie ograniczeń pozostaje do wdrożenia. Dodać jeszcze testy wielu etapów, granicy maksymalnego wyprzedzenia i zegara zmieniającego się w trakcie odczytu.

**Drugi krok** to wspólne mierzenie kosztu generowania. [Planista](../../engine/src/queryWork.ts#L39) ma budżet 100 000 jednostek. [Search](../../engine/src/search.ts#L204) ma m.in. limit 50 000 zwracanych ofert, a przy samych odrzuceniach wynik może pozostać pusty po 58 940 ocenach. Najpierw zbierać rozkład pracy i odsetek przerwań. Nowy sztywny limit bez pomiarów mógłby usunąć działające dziś wyszukiwania.

## 3. Operacja na serii nie powinna odczytywać wszystkich poprzednich wizyt po każdej zmianie

[Adapter partii](../../recurrence/src/postgres-batch.ts#L52) przekazuje `ownerClaims`, ale nie przekazuje [węższego ownerActivity](../../postgres/src/reader.ts#L43). Przy włączonym limicie [silnik](../../engine/src/quota.ts) wraca do pełnych dokumentów. Dla N tworzonych wizyt oraz H wcześniejszych aktywnych wizyt tego właściciela w badanym przypadku odczytuje łącznie **N × H + N × (N − 1) / 2** wierszy. Każdy z nich może zawierać cały plan i alokacje.

Porównałem RC3, przekazanie samego odczytu `ownerActivity` i [prototyp](quota-trial.mjs), który po blokadzie właściciela odczytuje aktywność raz i dopisuje nowe wizyty po udanym zapisie. Dla 100 nowych wizyt, dwóch odbiorców i włączonego limitu uzyskałem poniższe mediany z 12 rund na wariant. Liczę wyłącznie wiersze z kontroli limitu i osobno wszystkie wywołania SQL.

| Poprzednie wizyty | Wariant | Odczyty limitu | Wiersze limitu | SQL ogółem | Mediana, ms | Zakres, ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 0 | RC3 | 100 | 4950 | 610 | 857 | 373–1757 |
| 0 | Węższy odczyt | 100 | 4950 | 610 | 565 | 300–1080 |
| 0 | Stan w transakcji | 1 | 0 | 511 | 508 | 229–855 |
| 50 | RC3 | 100 | 9950 | 610 | 599 | 511–1011 |
| 50 | Węższy odczyt | 100 | 9950 | 610 | 696 | 404–1253 |
| 50 | Stan w transakcji | 1 | 50 | 511 | 372 | 299–1078 |

[Wyniki czasowe](timing.csv) · [Surowe rundy](timing.jsonl) · [Osobna próba rozmiaru danych dla 10, 50 i 100 wizyt](quota.csv)

Stan w transakcji był szybszy od RC3 w 11 z 12 rund bez historii i 10 z 12 z historią. Węższy odczyt z historią wypadł gorzej od RC3 w medianie. Rozrzut na maszynie był duży, a scenariusze z historią i bez niej były wykonywane osobno. Najbardziej wiarygodny efekt to usunięcie powtarzanych odczytów. Wstępne sześć rund bez historii dało 535 i 329 ms z dodatkową serializacją wyników. Główna tabela pomija tę instrumentację.

**Warunki poprawności.** Stan dotyczy wyłącznie tworzenia jednej serii w jednej transakcji, po zajęciu blokady tego samego właściciela. Wszystkie zapisy wpływające na limit muszą respektować ten protokół. Zachować ponowną ocenę wygaśnięcia i końca wizyty, oddzielnie od bufora zajętości. Prototyp nadal przegląda rosnącą tablicę w pamięci, więc koszt obliczeń może pozostawać kwadratowy. Nie przenosić tej optymalizacji wprost na edycje, odczyty ogólne lub niestandardowe adaptery.

Sprawdziłem równoczesne utworzenie dwóch serii po trzy wizyty z limitem pięciu. Jedna została zapisana, druga w całości wycofana. Osobno sprawdziłem wygaśnięcie starszej blokady podczas partii, ponowienie i zgodność zapisanych obiektów. Prototyp przeszedł 47 testów serii PostgreSQL. [Scenariusze](scenarios.mjs).

## 4. Granice odpowiedzialności modułów

| Obszar | Konkretna obserwacja | Zalecenie |
| --- | --- | --- |
| Kolejka rezerwacji | [PostgreSQL](../../postgres/src/outbox.ts#L75) i [serie](../../recurrence/src/postgres-batch.ts#L105) utrzymują ten sam sposób kodowania blokady i wyszukiwania pierwszej niedostarczonej rewizji | Przenieść operację grupowego dopisywania do adaptera PostgreSQL. Seria przekazuje kolejność i identyfikatory wizyt. Po oczekiwaniu na blokadę musi pozostać osobny odczyt w READ COMMITTED |
| Lista oczekujących w Payload | [Pętla strony](../../payload/src/waitlist-journal.ts#L76) wykonała 25 i 100 wywołań listowania dla 25 i 100 kolejek. [Blokada](../../payload/src/storage.ts#L57) obejmuje zakres. To test atrapy odczytu, bez pomiaru czasu bazy | Dla standardowych kolekcji pobrać stronę unikalnych kluczy grupowo. Zachować zgodność z hookami, priorytet, kursor i sprawdzenie pierwszej osoby pod blokadą. Sam LIMIT na wpisach jest niewystarczający |
| Obserwowalność | Przy limicie 2 dla 3 wizyt obserwator zgłosił dwa sukcesy z joined=true i konflikt. W bazie pozostało 0 wizyt. [Licznik operacji](../../engine/src/metrics.ts#L32) pomija joined | Zachować licznik wywołań. Dodać etykietę joined oraz osobną metrykę wyniku transakcji u jej właściciela. Wyniku nieznanego nie zaliczać do wycofań. Zatwierdzone rezerwacje liczyć po trwałych zdarzeniach z deduplikacją |
| API dla serii | [Moduł pomocniczy](../../engine/src/series-support.ts) eksportuje 19 funkcji. Kod serii importuje 14. Część pozostałych ma innych odbiorców, np. demo | Ustalić stabilne typy i granice między pakietami. Ograniczyć zależność od wywnioskowanych typów wnętrza silnika. Przed usuwaniem eksportów sprawdzić użytkowników i zgodność publicznego API |
| Kompilacja | [Sześć pakietów](surface.json) generuje pliki do katalogu głównego. Prebuild czyści dist. [Pakowacz](../../pack-local.js#L43) kopiuje także pliki JS i deklaracje z katalogu głównego | Ujednolicić katalog wyjściowy lub pakować z manifestu bieżącej kompilacji. Zachować ręczne deklaracje context.d.ts i options.d.ts oraz publiczne ścieżki importów |

W prywatnej kopii umieściłem dwa pliki symulujące pozostałość po usuniętym module SDK. Po kompilacji oba znalazły się w archiwum SDK. Kontrolny plik w `engine/dist` zniknął. [Dowód](packaging.txt) · [Reprodukcja](packaging.sh). Ryzyko dotyczy ponownego budowania w tym samym katalogu. Nie wykazałem obecności tych plików w opublikowanej paczce. Czyste środowisko wydawnicze ogranicza ryzyko.

## 5. Co nazwałbym „AI slop”

Używam tego określenia dla kodu, w którym kolejne kopie reguły lub warstwy pośrednie zwiększają koszt zmian bez wyraźnej korzyści. Nie da się na tej podstawie ustalić autorstwa.

- **Najwyraźniejszy przypadek to kopiowanie walidacji serii.** Mamy już rejestr kontraktów, a kolejne punkty wejścia w różny sposób sprawdzają te same pola. Literówka pokazała skutki.
- **Powielenie klasyfikacji błędów dostawy** w [silniku](../../engine/src/retry.ts#L11) i [liście oczekujących](../../waitlist/src/delivery.ts#L10) obejmuje nawet ten sam globalny znacznik błędu i sposób obsługi wyjątku przy odczycie właściwości. Udostępnić jeden predykat przy klasie błędu. Zachować odrębne zasady ponowień, pomijania wygasłych ofert i wznowień.
- **Formatowanie daty w celu ponownego parsowania** w [preferencjach listy](../../waitlist/src/preference.ts#L41) wiąże logikę biznesową z formatem prezentacji `sv-SE`. Użyć jednej funkcji daty lokalnej i dodawania dnia kalendarzowego na podstawie Temporal. Przed zmianą porównać granice północy, zmian czasu i pominiętych dat. To ryzyko utrzymania, bez potwierdzonej złej rezerwacji.
- **Własne eksperymenty też wymagają dyscypliny.** Ładowanie przekształconego JS w locie jest przydatne do porównania tej konkretnej rewizji. Nie przenosić tego do biblioteki ani do stałego procesu wdrożenia.

**Co bym zachował.** Oddzielne etapy odczytu przed i po blokadzie, kontrolę czasu życia sesji, dziennik ponowień, niezależne alokacje, rozróżnienie stanu zapisanego i wygaśnięcia oraz testy porównujące wyniki szybkich ścieżek z pełną oceną. Podobnie wyglądające gałęzie Drizzle w [Payload](../../payload/src/claims.ts#L28) mają uzasadnienie w różnych typach sterowników. Uproszczenie ich przez usunięcie kontroli typów byłoby stratą. W tej rewizji nie widzę uzasadnienia dla przebudowy całego silnika, wydzielania kolejnych usług ani osobnej infrastruktury cache.

## Zakres weryfikacji

Kompilacja i kontrola typów przeszły. Po ponowieniu z dostępem do lokalnych procesów zestaw ogólny dał 463 zaliczone testy, 5 pominiętych i 0 błędów. Osobne zestawy oryginalnego RC3 dały 150/150 dla PostgreSQL oraz 71/71 dla Payload 4. Wynik 47/47 dotyczy ponownego uruchomienia testów serii na prototypie. Zestawy częściowo się pokrywają. Nie sumuję ich. To audyt najważniejszych ścieżek, bez danych produkcyjnych, wielogodzinnej próby obciążenia i pełnej weryfikacji niestandardowych wtyczek.
