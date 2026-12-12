# Plan wdrożenia i migracji

[Projekt architektury](./README.md) · [Pomiary i reprodukcja](./baseline.md)

Zobacz [stan wdrożenia i pomiary](./README.md). Poniższe szacunki pochodzą z pierwotnego planu. Etapy 0–2 dotyczą wspólnych reguł i odczytów bez zmiany formatu danych. Część zmian transakcyjnych i etap integracji z zewnętrznym UI trafiły na gałąź wcześniej.

Wprowadzono część etapów 3 i 4. Powtórzenia utworzenia rezerwacji obsługuje `POST /reserve/v2/book`. Włączenie `bookingCommands` wymaga migracji prywatnej kolekcji i jej unikalnego indeksu. Włączenie `slotHolds.includeRequiredResources` wymaga migracji pozycji holdu. Przed przełączeniem wszystkich procesów należy wstrzymać nowe blokady i poczekać na wygaśnięcie starych.

[Planer rezerwacji](./quality.md) obejmuje teraz wiele etapów i wymagane pule każdej usługi. Pozycje nadal korzystają z `items`. Przed aktualizacją trzeba dodać `services.bookingLock` i [indeksy rezerwacji](./hardening.md). Przed przełączeniem trzeba sprawdzić, czy adaptery odczytują godziny pozycji i przesyłają [właściwy zestaw danych przy edycji](../booking-features.md#updating-reservations). Wielookienny hold wymaga `slotHolds.multiStage` i migracji pozycji holdu.

[Procedura wdrożenia](../reliability.md#rollout) obejmuje także migrację prywatnej kolejki zdarzeń, przejście klientów na `If-Match` i uruchomienie procesu wysyłającego. [Pilotaż Effect](../../examples/effect-worker/README.md) jest osobnym projektem dla procesu hosta.

## Pierwotne kryteria odbioru

| PR | Zakres | Warunek odbioru |
| --- | --- | --- |
| 1. Wyjątki i grafiki | Wyodrębnić `resolveResourceDay` z [AvailabilityService](../../src/services/AvailabilityService.ts), [scheduleUtils](../../src/utilities/scheduleUtils.ts) i [scheduleWindow](../../src/utilities/scheduleWindow.ts). Zastosować w ofercie, holdzie i zapisie. Wczytywać wszystkie istotne grafiki, bez cichego obcięcia do 100. | Dwa aktywne grafiki i wyjątek w jednym zamykają cały dzień. Sprawdzić również nieaktywny grafik, sąsiednie okna, wyjątek zakresowy, wyjątek poza pierwszą stroną, zasób bez grafików i uprawniony zapis personelu. |
| 2. Bufory holdów | Ujednolicić szerokie pobranie kandydatów i dokładne przycinanie dla holdów i rezerwacji. Limit 1439 minut z [Services](../../src/collections/Services.ts) musi być spójny z zakresem zapytania i fallbackiem konfiguracji. | Hold 10:00–11:00 z 30 min po blokuje start o 11:00 i pozwala o 11:30 przy zerowym buforze nowej usługi. Sprawdzić kierunek odwrotny, przejście przez północ, zwolnienie, TTL i sumę buforów. |
| 3. Semantyka całego dnia | Generowanie oferty, hold i zapis wywołują ten sam kalkulator końca i zajętości. W 4.x utrzymać dotychczasowe znaczenie zapisu, skorygować ofertę i opisać zmianę w informacji o wydaniu. | Dla grafiku 09:00–17:00 podać klientowi rzeczywisty koniec. Zajętość o 18:00 wyklucza kolidującą ofertę. Testować różne strefy, zmiany czasu i kilka zmian pracy. |
| 4. Wspólne testy kontraktu | Oprzeć testy na [próbach diagnostycznych](./baseline.md) i istniejących `dev/*.int.spec.ts`. Włączyć CI przy PR, z odrębnymi zadaniami dla adapterów. Dopilnować, by konfiguracja testu faktycznie korzystała z wybranego adaptera. | Każdy z PR 1–3 zawiera własny test regresji. Wspólna macierz obejmuje też `/slots`, edycję, Local API i zwykły REST. Raport osobno pokazuje przypadki pominięte i znane ograniczenia. |

Testy najpierw powinny pokazać błąd na obecnym kodzie. Próby z załącznika opisują stan historyczny. Po poprawkach asercje muszą sprawdzać oczekiwane zachowanie produktu.

## Etapy i zależności

Nakład jest orientacyjny, w osobotygodniach inżynierskich łącznie z testami i przeglądem. Zakłada pracę w obecnym repozytorium i dostępność instalacji testowych. Nie obejmuje indywidualnych migracji klientów, certyfikacji dostawców płatności ani wdrożenia wszystkich branż.

| Etap | Nakład | Rezultat | Warunek przejścia dalej |
| --- | ---: | --- | --- |
| 0. Zgodność obecnego API | 1–2 | Cztery PR powyżej, utrwalone wyniki bazowe i test opublikowanej struktury paczki. | Brak trzech odtworzonych rozbieżności dla wszystkich adapterów. |
| 1. Czyste reguły | 2–3 | Wydzielić czas, grafiki, statusy, wymagania zasobów i obliczanie szczytu zajętości. Dodać `Plan` oraz konwerter starego dokumentu. Obecne eksporty funkcji delegują do nowych. | Operacje domenowe działają bez Payload i zegara systemowego. Porównanie z dotychczasowymi przypadkami daje wyłącznie zaakceptowane różnice. |
| 2. Wspólne odczyty | 2–3 | `ListOffers` obsługuje oba endpointy, `GetOccupancy` obsługuje panel. Wspólny dekoder wejścia, pobieranie partiami, strefa zakresu, rejestrowanie źródeł opóźnień. | Mniej wywołań Local API przy zachowaniu odpowiedzi 4.x. Porównanie starej i nowej decyzji działa bez drugiego zapisu ani ponownego wykonania zewnętrznych callbacków. |
| 3. Komendy i transakcje | 3–5 | Wspólny kontekst dostępu, wersjonowanie dokumentów, adapter transakcji, blokady, jawne błędy i idempotencja komend. Nowe hooki delegują do aplikacji. | Próby awarii po każdym kroku nie zostawiają częściowych zapisów. Zmiana przez panel, kolekcję, GraphQL i API komend respektuje te same ograniczenia. |
| 4. Wielozasobowe holdy i migracja | 3–5 | Utrwalony plan, opcjonalny indeks alokacji, konwersja całego pakietu, porównanie danych i przełączenie. | Konwersja, wygaśnięcie, przeniesienie i anulowanie pod obciążeniem przechodzą testy. Odtworzenie danych z kopii przećwiczone. |
| 5. Integracje | 2–3 | Trwała kolejka zdarzeń w bazie hosta, deduplikacja, uzgadnianie płatności, kontrakt świeżości kalendarza. | Brak wysyłki po wycofaniu transakcji. Symulacja utraty potwierdzenia nie powoduje drugiego skutku biznesowego przy odbiorcy obsługującym deduplikację. |
| 6. Integracja UI i wydanie | Zmiana zakresu | Usunięto komponenty i konfigurację prezentacji. Host podłącza adapter przez `@wojtowicz-artur/reservation-engine/api`. | Test HTTP przechodzi pełny zakup. Test paczki sprawdza eksporty i brak wbudowanych komponentów. |

**Punkt decyzyjny po 5–8 osobotygodniach** obejmuje etapy 0–2. Wtedy można ocenić koszt zapytań i zgodność modelu przed zatwierdzeniem migracji. Etap 5 może rozpocząć się po 3, etap 6 po 2, testy wydania wymagają zakończenia pozostałych etapów. Pilotaż Effect ograniczyć do 3–5 dni pracy w ramach etapu 5. Wykonać ten sam scenariusz Promise i Effect dla sukcesu, timeoutu, błędu trwałego, przerwania i restartu. Sprawdzić liczbę prób, utrzymanie dzierżawy, klasyfikację błędów, ślady, czas startu i wielkość bundla.

Po ustabilizowaniu podstawy uruchomić **jeden pilotaż branżowy naraz**. Domyślna kolejność to zajęcia z limitem miejsc, najem ilościowy, pobyty na noce, a później dobór kombinacji zasobów. Dla każdej branży najpierw zebrać rzeczywiste reguły od wdrażającego, przykładowy katalog, 10–20 przypadków akceptacyjnych oraz zasady odwołania. Potwierdzić, że dodanie modelu nie wymaga zmian w blokadach, obsłudze błędów ani adapterach UI innych branż.

## Zgodność z hostem

| Dzisiejszy kontrakt | Sposób przejścia |
| --- | --- |
| Publiczne `payloadReserve()`, helpery, slugi i trasy | Zachowano serwerowe funkcje i trasy. Wtyczka ma nowy punkt wejścia `/api` dla zewnętrznych adapterów. Usunięcie `/client` i `/rsc` wymaga wydania major. |
| Pola `resource`, `service`, `items[]`, `guestCount`, `startTime`, `endTime` | Jeden konwerter odczytu i zapisu. Utrzymać pochodzenie pozycji dodanych automatycznie. Kiedy nowego modelu nie można wiernie przedstawić, stary klient może go tylko bezpiecznie odczytać albo otrzymuje jawny błąd wersji. |
| `idempotencyKey` z unikalnością globalną | 4.x zachowuje błąd dla powtórzenia. Nowa komenda korzysta z osobnego rejestru. Nie kopiować klucza v2 do globalnie unikalnego pola. Zachować identyfikatory wcześniejszych rezerwacji. |
| Hooki hosta i `collectionOverrides` | Zidentyfikować mutacje wykonywane po sprawdzeniu planu. Transformacje przenieść przed decyzję. Oddzielić walidatory synchroniczne od powiadomień. Przełączać każdy odbiornik pojedynczo, z wyłączeniem starej wysyłki w tym samym momencie. |
| Własny automat statusów i role | Utrzymać jawne `blockingStatuses`, `confirmStatus`, `cancelStatus`, przejścia, stany końcowe i politykę anulowania. Testować samodzielnych klientów, `userCollection`, właścicieli, gości oraz użytkownika należącego do kilku tenantów. |
| SQLite i instalacje bez transakcji | SQLite z `transactionOptions` pozostawić do pracy lokalnej i niskiej współbieżności z udokumentowanym ograniczeniem. Przed aktualizacją sprawdzić [migrację adaptera](../../migrations/README.md). Przy braku transakcji zapis rezerwacji, holdów i grafików jest blokowany, a odczyty pozostają dostępne. |

## Zmiana danych i powrót do poprzedniego silnika

1. **Inwentaryzacja.** Dla każdego hosta zebrać wersje adapterów, reguły personelu, slugi, strefy, dozwolone rozszerzenia i użycie `skipReservationHooks`. Wykonać kopię i odtworzyć ją w izolacji. Raportować brakujące zasoby, błędne przedziały, niezgodność zakresów i przekroczoną pojemność. Nie naprawiać niejednoznacznych dokumentów automatycznie.
2. **Rozszerzenie schematu.** Dodać wyłącznie opcjonalne pola i wewnętrzne kolekcje, indeksy i wersję formatu. Dostarczyć migrację SQL oraz procedurę tworzenia i weryfikacji indeksów MongoDB. Produkcja nie korzysta z deweloperskiego `push: true`. Wszystkie procesy zapisujące muszą rozumieć nowy schemat przed włączeniem zapisu nowej reprezentacji.
3. **Zapis równoległy w jednej transakcji.** Stary silnik pozostaje źródłem decyzji. Zapisywać równocześnie wersjonowany plan i ewentualne alokacje. Nową reprezentację wyliczać z tego samego zatwierdzanego dokumentu. Awaria drugiego zapisu wymaga wycofania całości. Nie wykonywać efektów zewnętrznych podczas migracji.
4. **Uzupełnienie historii.** Przetwarzać partiami, ze znacznikiem postępu i warunkiem zgodności wersji. Pominąć i ponownie odczytać wiersz zmieniony w trakcie pracy. Odtworzyć zajętość według semantyki starego silnika na dzień migracji. Gdy brak historycznych buforów lub stref, oznaczyć źródło przybliżenia, wyświetlić różnicę i wymagać rozstrzygnięcia przed przełączeniem. Aktywne stare holdy obsłużyć do wygaśnięcia, wstrzymując wystawianie nowych holdów starego typu na czas przełączenia.
5. **Porównanie.** Na tym samym zbiorze danych porównywać decyzję, przyczynę, zakres, przedziały i jednostki. Porównanie nie wywołuje dodatkowych hooków ani zewnętrznych API. Uruchomić sprawdzanie zgodności dokumentów z indeksem, także po edycji i usunięciu. W przypadku braku alokacji zatrzymać zapisy z tego indeksu.
6. **Przełączenie.** Najpierw wewnętrzna instalacja, potem pojedynczy niezależny zestaw zasobów, później kolejne wdrożenia. Wszyscy korzystający z tego samego zasobu muszą używać tej samej wersji reguł i synchronizacji. Opróżnić trwające zapisy przy zmianie wersji. Nie losować silnika dla pojedynczych żądań.
7. **Wycofanie.** Dopóki oba formaty są równoważne, zatrzymać nowe zapisy, zweryfikować zgodność i przełączyć cały zakres na poprzednią ścieżkę. Zachować rejestr operacji i dostarczonych zdarzeń. Po pojawieniu się pierwszego planu niewyrażalnego w 4.x wyłączyć możliwość prostego powrotu. W razie awarii wstrzymać zapisy w danym zakresie, uzgodnić dane i naprawić wersję do przodu. Przywracanie kopii wymaga uzgodnienia późniejszych rezerwacji i płatności. Stare pola usunąć dopiero w osobnym wydaniu po okresie zgodności.

## Co mierzyć przed wydaniem

Poniższe progi są propozycją do zatwierdzenia po pierwszym pomiarze na danych reprezentatywnych dla hosta.

- **Poprawność.** Zero przekroczeń pojemności, częściowych pakietów, nieautoryzowanych odczytów i skutków z wycofanych transakcji. Brak niewyjaśnionych różnic przez pełny cykl tygodniowy oraz w syntetycznych scenariuszach DST. Każde naruszenie zatrzymuje przełączenie.
- **Testy właściwości.** Porównać silnik z prostym modelem referencyjnym na losowych przedziałach i sekwencjach komend. Sprawdzić kolejność pozycji, sąsiedztwo, bufory, pule, zmiany godziny w `Europe/Warsaw`, strefy UTC+13 i przesunięcia o pół godziny. Po każdej komendzie odtworzyć sumę jednostek.
- **Współbieżność.** MongoDB replica set i PostgreSQL na każdym PR zmieniającym zapis. Uruchomić 1/8/40 klientów także w dwóch procesach. Mierzyć oddzielnie przekroczenie pojemności, niewykorzystane miejsca, błędy HTTP i liczbę prób. Oczekiwać 3 z 3 przy referencyjnym wyścigu 8 klientów o 3 miejsca oraz braku 500 przy rozpoznanych konfliktach. Osobno sprawdzić zamianę zasobów A↔B, jednoczesne potwierdzenie i anulowanie, edycję grafiku oraz hold kontra rezerwacja.
- **Adaptery.** Powtarzać te same testy w CI na trzech bazach. Trzy pierwotne błędy współbieżności SQLite mają przechodzące testy przy jednej instancji. Osobno raportować test wymagający MongoDB.
- **Odporność.** Symulować błąd przed zatwierdzeniem i utratę odpowiedzi po nim, niedostępny kalendarz, utratę połączenia, ponowne dostarczenie płatności oraz zatrzymanie procesu po wysyłce przed zapisem potwierdzenia. Przetestować zarówno awarię krytyczną, jak i skonfigurowaną degradację.
- **Koszt.** Dla tej samej próby z 10 zasobami obniżyć sumę wywołań odczytu o co najmniej 50% (53 → ≤26, 97 → ≤48). Zmierzyć też rzeczywiste zapytania, wiersze, bajty, pamięć, p50/p95/p99, czas trzymania blokady i opóźnienie zdarzeń. Porównać zimny i rozgrzany proces, zakres 1/7/30 dni oraz rzadkie i gęste obłożenie. Nie akceptować pogorszenia p95 o ponad 10% bez wyjaśnienia i decyzji.
- **Utrzymanie.** Alarmować o utracie transakcyjności, niespójnej zajętości, błędach synchronizacji i rosnącym wieku najstarszego zdarzenia. W logach używać identyfikatora operacji, adaptera, etapu, czasu i kodu przyczyny. Bez tokenów, danych kontaktowych, treści rezerwacji oraz identyfikatorów klientów jako etykiet metryk.
