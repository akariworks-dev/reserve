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

`pnpm typecheck` kompiluje [domenę](../../tsconfig.domain.json) z biblioteką ES2022 oraz [klienta HTTP](../../tsconfig.api.json) z dodatkowymi typami DOM. Obydwa projekty mają zamknięte listy źródeł. Próbne importy `payload`, `node:fs` i modułu serwerowego w obu konfiguracjach dały błąd kompilacji. Osobny [projekt warstwy aplikacji](../../tsconfig.application.json) sprawdza teraz zależności operacji i [portów](../../src/application/ports.ts) niezależnie od Payload.

## Decyzje przed wdrożeniem

- Format bazy rezerwacji pozostaje zgodny. Nowe złożone rezerwacje zapisują główny zasób w `items`. Adapter UI powinien czytać godziny z poszczególnych pozycji i nie dodawać drugi raz głównego zasobu. [Instrukcja edycji](../booking-features.md#updating-reservations) opisuje obsługę zmian.
- Przed przełączeniem instancji warto sprawdzić istniejące aktywne rezerwacje pod kątem brakujących pul i niespójnych przedziałów. Kod nie poprawia historii automatycznie. Po zmianie katalogu dawną pulę trudno odróżnić od ręcznie dodanej pozycji. Próba automatycznego przesunięcia niejednoznacznego pakietu zwraca błąd pola `items`.
- Wyszukiwanie nadal obejmuje jedno okno usługi. Przy sprzedaży pakietów należy przesłać wszystkie etapy do [jednego holdu](../slot-holds.md#hold-an-itinerary). Ich rezerwacja, wygaśnięcie i zwolnienie są wspólne.

## Realizacja zaleceń po przeglądzie

| Obszar | Zmiana | Co sprawdziliśmy |
| --- | --- | --- |
| [Outbox](../../src/adapters/payload/outbox.ts) | Zapis zdarzenia w transakcji rezerwacji, krótka dzierżawa i wysyłka poza transakcją. | Wycofanie zapisu, błąd kolejki podczas konwersji holdu, równoległe przejęcie, utrata dzierżawy, kolejność wersji, wyczerpanie prób i odrzucenie trwałe. |
| [Kalendarz](../../src/integrations/externalBusy.ts) | Limit oczekiwania i opcjonalne wymaganie świeżych danych. | Awaria przy ofercie, holdzie i zapisie daje 503 w trybie obowiązkowym. Osobne testy obejmują przerwanie, timeout i nieaktualny odczyt. |
| [Wersja rezerwacji](../../src/adapters/payload/assertCurrentReservation.ts) | Warunek z formularza oraz ponowna kontrola po uzyskaniu blokady. | Zmiana notatki podnosi wersję. HTTP odrzuca edycję i anulowanie ze starą wersją. Wymagany warunek można wprowadzić po aktualizacji klientów. |
| [Pakiety](../../src/hooks/holds/validateHoldSlot.ts) | Wspólny planer rezerwacji i holdów wyznacza osobne przedziały dla każdego zasobu. | Dwie oferty z różnymi pierwszymi etapami konkurują o ostatnie miejsce później. Wygrywa jedna. Przerwa pozostaje dostępna, a konwersja wymaga zgodności całego planu. |
| [Effect 4](../../examples/effect-worker/README.md) | Wymienny wykonawca jednej próby. Proces wysyłający zachowuje stan ponowień w bazie. | Obie implementacje przechodzą te same testy. Osobne pakiety po minifikacji mają 536 B dla Promise i 41 237 B dla Effect. Domyślnie pozostaje Promise, dzięki czemu wtyczka zachowuje obsługiwane wersje Node i TypeScript. |

[Testy integracyjne](../../dev/reliability.int.spec.ts) ujawniły dodatkowy problem. Payload stosuje wybór pól odpowiedzi przed `afterChange`. Przy żądaniu samej notatki w zdarzeniu brakowało statusu i wersji na każdej z trzech baz. Adapter doczytuje brakujące dane w transakcji. Odpowiedź klienta zachowuje wybrany zakres.

## Pozostałe ryzyka

- Host musi uruchomić [proces wysyłający](../reliability.md), przenieść powiadomienia z dotychczasowych hooków i zapewnić deduplikację po `eventId`. Awaria po przyjęciu wiadomości przez odbiorcę może spowodować ponowne dostarczenie. Wcześniejsza wersja w stanie `dead` nie wstrzymuje kolejnych zmian.
- Przy zapisie [ochrona katalogu](./hardening.md) sprawdza reguły usług pod blokadą. Wspólna usługa może ograniczyć przepustowość wielu zasobów. Zmiana reguł po zatwierdzeniu holdu może uniemożliwić jego późniejszą konwersję.
- Odczyty kalendarza mogą odbywać się pod blokadą. Warto synchronizować dane do lokalnej tabeli i monitorować opóźnienie synchronizacji. Odbiorca sygnału przerwania musi sam zakończyć pracę.
- [Pomiar na PostgreSQL](./hardening.md) obejmuje dużą historię prostych rezerwacji. Przed wydzieleniem osobnej tabeli alokacji warto sprawdzić również udział wieloetapowych rezerwacji i liczbę wierszy w aktywnym oknie na danych hosta.
