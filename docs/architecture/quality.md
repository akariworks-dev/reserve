# Przegląd jakości silnika rezerwacji

Punktem odniesienia jest `b2bc77c`, poprzedni stan gałęzi headless. Przegląd dotyczy zapisu przez Payload, powiązania usług z zasobami, spójności odczytu i granic modułów. [Pierwsza analiza](./README.md#założenia-pierwotnego-projektu) dotyczy wcześniejszego `main`.

## Główny problem

Rezerwacja łączy dwa różne pojęcia czasu. Wyszukiwarka potrzebuje przedziału całego zamówienia. Kontrola dostępności potrzebuje godzin zajęcia każdego zasobu. Jeśli zajęcia trwają od 10:00 do 11:00, a zwrot sprzętu zaplanowano na 14:00, salę można wynająć kolejnej grupie już o 11:00.

W poprzedniej wersji osobne hooki ustalały wymagane zasoby i wyliczały czas. Kolejność obliczeń zależała od liczby pozycji. Błędne dane mogły trafić nawet do prawidłowo zablokowanej transakcji. Poniższe pięć testów przed zmianą zakończyło się niepowodzeniem na SQLite.

| Próba | Poprzednie zachowanie | Reguła po zmianie |
| --- | --- | --- |
| Przeniesienie usługi o stałym czasie z 10:00 na 13:00 | Walidacja odrzucała ruch z powodu starego końca o 11:00. | Najpierw oblicz nowy koniec i przesuń wymagane zasoby. Konflikt zachowuje poprzednią rezerwację. |
| Usunięcie obowiązkowego fotela z pozycji | Kolejna rezerwacja mogła zająć ten fotel w tym samym czasie. | Przy edycji planu ponownie wyznacz wymagania usługi. |
| Fotel do 11:00 przy usłudze elastycznej do 12:00 | Wystarczał wspólny początek. Można było przyjąć kolidującą rezerwację o 11:00. | Jawna pozycja zastępuje wymaganą tylko przy zgodnej usłudze, całym przedziale i liczbie osób. |
| Druga usługa dziedziczy godzinę 10:00, trzecia zaczyna się o 14:00 | Początek całej rezerwacji przesuwał się na 14:00. | Rozwiąż wartości dziedziczone, policz każdą usługę z jej pulami, dopiero potem ustal zakres zamówienia. |
| Zmiana usługi na taką, która nie wymaga fotela | Stare pozycje wciąż zajmowały fotel i wskazywały poprzednią usługę. | Dla jednej usługi z równoczesnymi pulami odtwórz zestaw pozycji z nowego katalogu. |

[Testy integracyjne](../../dev/reservationPlan.int.spec.ts) dodatkowo sprawdzają limity osób, zachowanie identyfikatorów wierszy, zmianę katalogu i edycję pakietów. [Testy domeny](../../dev/reservationPlan.spec.ts) obejmują równoważne zapisy stref czasowych, różne reprezentacje ID, kolejność i ponowne przeliczenie pozycji, do 12 oddzielnych okien oraz zmianę czasu w Warszawie.

## Podział odpowiedzialności po zmianie

1. [Hook Payload](../../src/hooks/reservations/planReservation.ts) scala częściową aktualizację z dokumentem i zbiorczo odczytuje usługi w transakcji żądania. Dla niezależnych etapów wymaga jawnego zestawu zmienionych pozycji przy przenoszeniu.
2. [Planer](../../src/domain/reservationPlan.ts) oblicza przedziały, rozwija pule i wykrywa sprzeczne żądania. Dane katalogu i politykę czasu otrzymuje jako argumenty. Równoczesne pozycje tej samej usługi o tym samym końcu i liczbie osób współdzielą wymagane pule.
3. [Walidacja](../../src/hooks/reservations/bookingPolicy.ts) używa tego samego odczytu usług dla rezerwacji gościa, aktywności, dopasowania i grafików. Błąd pobierania katalogu przerywa operację. Zniknęło przechwytywanie dowolnego wyjątku jako braku ograniczeń dla gościa.
4. [Blokady](../../src/hooks/reservations/acquireBookingLock.ts) i [kontrola pojemności](../../src/application/checkPlan.ts) chronią docelowe zasoby. Po założeniu blokad silnik ponownie odczytuje dane potrzebne do rozliczenia buforów i zajętości. Limit odczytów w [teście](../../dev/offerParity.int.spec.ts) dotyczy jednego wspólnego przedziału. Rozłączne przedziały wymagają osobnych odczytów.

`pnpm typecheck` kompiluje [domenę](../../tsconfig.domain.json) z biblioteką ES2022 oraz [klienta HTTP](../../tsconfig.api.json) z dodatkowymi typami DOM. Obydwa projekty mają zamknięte listy źródeł. Próbne importy `payload`, `node:fs` i modułu serwerowego w obu konfiguracjach dały błąd kompilacji. Warstwa `application` nadal korzysta bezpośrednio z adaptera Payload.

## Decyzje przed wdrożeniem

- Format bazy rezerwacji pozostaje zgodny. Nowe złożone rezerwacje zapisują główny zasób w `items`. Adapter UI powinien czytać godziny z poszczególnych pozycji i nie dodawać drugi raz głównego zasobu. [Instrukcja edycji](../booking-features.md#updating-reservations) opisuje obsługę zmian.
- Przed przełączeniem instancji warto sprawdzić istniejące aktywne rezerwacje pod kątem brakujących pul i niespójnych przedziałów. Kod nie poprawia historii automatycznie. Po zmianie katalogu dawną pulę trudno odróżnić od ręcznie dodanej pozycji. Próba automatycznego przesunięcia niejednoznacznego pakietu zwraca błąd pola `items`.
- Wyszukiwanie i blokada zakupu obejmują jedno okno usługi. Zapis etapów o różnych godzinach nie daje gwarancji wcześniejszego zablokowania wszystkich tych godzin. Wtyczka nadal wymaga transakcyjnej bazy do konwersji blokad.

## Kolejne ryzyka według priorytetu

| Priorytet | Ryzyko i miejsce w kodzie | Proponowany test odbioru |
| --- | --- | --- |
| 1 | [Hooki integracji](../hooks-api.md) mogą wysłać wiadomość przed zatwierdzeniem zapisu. | Zapisać zdarzenie w tej samej transakcji co rezerwację. Po rollbacku brak komunikatu. Po restarcie i ponownym dostarczeniu odbiorca rozpoznaje ten sam identyfikator. |
| 2 | [Błąd zewnętrznego kalendarza](../../src/adapters/payload/occupancy.ts) skutkuje pominięciem niedostępności. Oczekiwanie na integrację może wydłużyć trzymanie blokad. | Sprawdzić timeout, nieaktualny odczyt i przerwanie dla oferty, holdu i zapisu. Host wybiera, czy awaria ma wstrzymać sprzedaż. |
| 3 | [Kontrola bieżącego dokumentu](../../src/adapters/payload/assertCurrentReservation.ts) wykrywa wyścig podczas zapisu. Formularz otwarty przed cudzą edycją może nadal nadpisać nowszy stan. Zmiany katalogu nie mają wspólnej wersji z planem. | Dwie sesje edytują tę samą wersję. Drugi zapis zwraca konflikt. Równoległa zmiana wymagań usługi wymusza ponowne planowanie lub konflikt. |
| 4 | Rozszerzenia hosta mogą modyfikować dokument po walidacji. [Wczytywanie zajętości](../../src/adapters/payload/occupancy.ts) nadal zależy od szerokiego zakresu wyszukiwania. | Porównać plan ze stanem zapisanym po hookach hosta, następnie zmierzyć odczytane wiersze, liczbę zapytań i p95 przy rosnącej liczbie rezerwacji. |

Pilotaż Effect ma największy sens w procesie dostarczającym zdarzenia. Warto tam porównać obsługę przerwania, ponowień i limitu czasu z wersją opartą na Promise, zgodnie z [planem wdrożenia](./rollout.md). Decyzja o wersji środowiska pozostaje otwarta.
