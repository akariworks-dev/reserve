# Kalendarze w 1.3.0-rc.5

[Audyt RC5](./audit-1.3.md) obejmuje współbieżność, awarie dostawców, wydajność odczytu i zgodność z poprzednimi wydaniami. Publiczne API i schemat magazynu kalendarzy pozostają bez zmian względem RC4.

## Zakres RC4

[Eksport rezerwacji](../../packages/calendar/README.md#export-confirmed-steps) korzysta z kolejki outbox. Osobny konsument obsługuje jeden zasób w jednej przestrzeni klienta i jednym kalendarzu. Po zatwierdzeniu transakcji odczytuje aktualną rewizję rezerwacji oraz pełną listę powiązanych wydarzeń. Każdy potwierdzony etap ma osobną kopię. Przeniesienie aktualizuje czas, a anulowanie, ponowne oczekiwanie na potwierdzenie lub usunięcie zasobu z planu usuwa kopię.

Wydarzenie ma tytuł Reserved, jest prywatne i widoczne jako wolne. Kopia nie wraca do planera jako zajętość zewnętrzna. Nie wysyłamy danych pacjenta ani nazwy usługi. Stałe identyfikatory tworzenia ograniczają ryzyko duplikacji po utracie odpowiedzi. Przy edycji i usuwaniu obowiązuje If-Match z ETag. Operacje obejmujące kilka etapów mogą wymagać ponowienia.

Rezerwacjami zarządza Reserve. Import dotyczy zajętości. Zmiana wydarzenia w Google lub Outlooku nie zmieni wizyty. Integracje sprawdzono na symulowanych odpowiedziach HTTP.

## Zakres RC3

[Adapter Outlook](../../packages/calendar/README.md#microsoft-graph-and-outlook) pobiera harmonogram jednej skrzynki przez Microsoft Graph. Aplikacja dostarcza token delegowany konta służbowego lub szkolnego z uprawnieniem Calendars.ReadBasic. Zakres musi być krótszy niż 62 dni. Zmiana konta, organizacji lub skrzynki wymaga nowego bindingId.

Adapter odczytuje godziny UTC z scheduleItems. Rezerwacje wstępne, nieobecność, zajętość i praca poza biurem blokują zasób. Nieznany status, błąd skrzynki lub niepełna odpowiedź przerywają odświeżanie. Testy obejmują symulowane odpowiedzi HTTP. Integracja nie zapisuje wydarzeń w Outlooku.

## Zakres RC2

[Konfiguracja PostgreSQL i Google FreeBusy](../../packages/calendar/README.md#postgresql-and-google-calendar) używa dwóch opcjonalnych ścieżek importu. Host dostarcza aktualny token OAuth i uruchamia zadanie synchronizacji. Adapter pobiera tylko okresy zajętości. Nie zapisuje tokenu ani danych wydarzeń w bazie.

Magazyn PostgreSQL przechowuje jedną migawkę dla pary klient i kod. Numer próby nadaje przed połączeniem z Google. Warunkowy zapis sprawdza generację powiązania i numer ostatniej udanej publikacji. Usunięcie i ponowne utworzenie powiązania unieważnia trwające próby. Operacje sieciowe odbywają się poza transakcją. Osobny schemat reserve_calendar wymaga uwzględnienia w kopiach zapasowych.

## Zakres RC1

[Moduł kalendarzy](../../packages/calendar/README.md) dostarcza dane do istniejącego kontraktu CalendarSnapshot. Aplikacja wiąże zasób z kodem kalendarza i identyfikatorem powiązania w ramach klienta (scope). Przy zmianie konta, kalendarza lub zasobu trzeba nadać nowy bindingId. Każde źródło otrzymuje własny kod.

### Odświeżanie

1. Zadanie aplikacji wywołuje refresh poza transakcją rezerwacji. Adapter rozwiązuje strefy czasowe, zdarzenia cykliczne i wyjątki. Dla całego dnia przelicza dwie lokalne północe. Przedziały w milisekundach Unix obejmują początek i wykluczają koniec.
2. Magazyn składa strony o wspólnej wersji i zakresie. Publikuje wynik po ostatniej stronie. Pusta lista oznacza brak zajętości tylko po udanym odczycie. Błąd zachowuje poprzednią migawkę i jej pierwotny czas ważności. Cofnięcie dostępu usuwa powiązanie.
3. Każde wyszukiwanie i nowa komenda pobierają aktualną migawkę. Wymagania `constraints.requiredCalendars` pozostają aktywne nawet po utracie danych. Brak pokrycia planu wraz z buforami powoduje błąd calendar_unavailable (503).
4. Przedział zajętości blokuje pełną pojemność zasobu. Nie wpływa na obciążenie używane do rankingu wykonawców.

Magazyn w pamięci utrzymuje jedno okno na klienta i kod w pamięci procesu. Po restarcie wymaga ponownego odczytu. Wdrożenie wieloprocesowe wymaga wspólnego magazynu i koordynacji zapisów. Zmiany po stronie dostawcy mogą nastąpić już po odczycie. Moduł nie gwarantuje wyłączności poza Reserve.

## Weryfikacja

[Testy](../../packages/contract/calendar.test.js) obejmują m.in. odpowiedzi w odwrotnej kolejności, rewokację, izolację klientów, częściowe wyniki, ponawianie stron i zmianę dostępności między wyszukiwaniem a blokadą. W pakiecie testowano znormalizowane znaczniki czasu, w tym doby o długości 23 i 25 godzin. Integracje Google i Microsoft pozostają poza zakresem RC1.

W katalogu packages uruchom `npm test`, a następnie `node contract/calendar-benchmark.ts`. Pomiar obejmuje zapis i odczyt 100 przedziałów na zasób dla 10, 100 i 1000 zasobów. Pomija sieć, bazę danych i decyzje planera.
