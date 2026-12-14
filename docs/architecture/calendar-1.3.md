# Kalendarze zewnętrzne w Reserve 1.3.0-rc.1

Projekt do przeglądu, 14 grudnia 2026. Zakres obejmuje import zajętości z jednego źródła na powiązanie. [Przykład TypeScript](../../packages/examples/calendar/snapshot.ts) i [testy](../../packages/contract/calendar-example.test.js) sprawdzają granicę między adapterem a silnikiem. Projekt nie wprowadza nowego pakietu ani zmian wersji.

## Audyt 1.2.0

Zweryfikowano main na 71ecebf42dae788003f4c0c2e81ef8d65ab2db91. Osiem manifestów w packages wskazuje 1.2.0. Tag v1.2.0 wskazuje ab2db62 z wcześniejszej linii payload-reserve. Zachować tag. Dla silnika proponuję osobną przestrzeń nazw, np. reserve-v1.2.0.

| Ustalenie | Konsekwencja dla integratora |
| --- | --- |
| [forRequest](../../packages/engine/src/index.ts) przyjmuje providers i odrzuca externalBusy | Przekazywać dane po stronie serwera. Opis getExternalBusy w dokumentacji starszej wtyczki dotyczy innego API. |
| [calendarFacts i snapshot](../../packages/engine/src/facts.ts) kopiują dane i sprawdzają czas oraz zakres przy decyzji | Odświeżać dane przed utworzeniem kontekstu każdego żądania. Nie wywoływać dostawcy pod blokadą. |
| CalendarSnapshot nie zawiera identyfikatora klienta ani wykazu oczekiwanych zasobów | Host odpowiada za izolację klientów, kompletność mapowania i odrzucanie nieznanych zasobów. Brak wierszy sam w sobie nie dowodzi dostępności. |
| Zajętość zewnętrzna blokuje całą ilość zasobu i nie zwiększa wewnętrznego obciążenia | Nie używać tej reprezentacji do częściowego zajęcia puli. Nie zmieniać rankingu przydziału. |
| Każda przekazana migawka podlega kontroli świeżości | Przekazywać tylko źródła właściwe dla operacji. Wymagania ustalać niezależnie od tego, co udało się pobrać. |

W katalogu packages uruchomiono npm test na Node 24.22.3. Przed zmianami zaliczono 171 testów, po dodaniu przykładu 175. W obu przebiegach pominięto test natywnego PostgreSQL z powodu braku RESERVE_TEST_PG. Audyt nie powtarza całej [weryfikacji wydania](./final-review-1.2.md).

## Kontrakt importu

1. Host wiąże jeden kalendarz z jednym zasobem. Klucz odczytu to para (scope, bindingId). Zmiana konta, kalendarza lub zasobu wymaga nowego bindingId. Kod źródła musi być unikalny w żądaniu. Dwa kalendarze tej samej osoby otrzymują dwa kody.
2. Adapter pobiera wszystkie strony dla skończonego okna obejmującego bufory. Rozwija wyjątki i cykle dostawcy. Granice dni bez godziny przelicza z lokalnych północy w strefie źródła, również dla dni trwających 23 lub 25 godzin. Pomija zdarzenia anulowane i oznaczone jako wolne.
3. BusyBatch zawiera wersję obserwacji, czas rozpoczęcia odczytu asOf oraz przedziały półotwarte w milisekundach Unix. complete oznacza kompletność wyłącznie w coverage. Błąd pojedynczego kalendarza, brak strony lub nieznany stan przerywa import. Pusta lista po pełnym odczycie jest poprawna.
4. toSnapshot sprawdza tożsamość powiązania i przedziały, przycina je do okna i bierze zasób oraz limit wieku z konfiguracji. Do silnika trafiają wyłącznie pola CalendarSnapshot. Host nie przechowuje tytułów, uczestników ani tokenów w migawce.
5. Host deklaruje wymagane kody w requiredCalendars oferty lub przez requireCalendar. Przed wyszukiwaniem i nową komendą odczytuje aktualne migawki. Nie przekazuje wadliwej migawki do forRequest. Przy braku źródła pozostawia wymaganie w konfiguracji i pomija źródło w providers. Pozwala to zwolnić blokadę podczas awarii.

## Przypadki decyzyjne

| Sytuacja | Oczekiwany wynik |
| --- | --- |
| Zajętość wspólnego zasobu od 09.00 do 10.00 | Bez buforów termin 10.00 jest dostępny. Próba założenia blokady o 09.00 zwraca slot_taken. |
| Migawka z przyszłości, za stara, poza zakresem lub brak wymaganego kodu | Decyzja o dostępności kończy się calendar_unavailable (503). Przy równych limitowi wieku danych silnik dopuszcza decyzję. |
| Zmiana kalendarza po wyszukaniu | Nowa komenda korzysta z ostatniej opublikowanej migawki. Zmiana po jej pobraniu pozostaje możliwa. Blokada Reserve nie gwarantuje wyłączności u dostawcy. |

## Warunki ukończenia RC1

Przed wydzieleniem @akariworks/reserve-calendar trzeba sprawdzić poniższe zachowania z atrapą dostawcy i magazynem migawek.

- Publikować atomowo cały wynik dla danego powiązania i okna. Numer próby nadać przed pobraniem. Zapis warunkowy ma odrzucać spóźnioną odpowiedź po nowszej publikacji lub zmianie powiązania. Wersje dostawcy traktować jako nieprzezroczyste.
- Po błędzie pozostawić poprzedni wynik z pierwotnym asOf. Ponowić błędy przejściowe z uwzględnieniem Retry-After. Cofnięcie dostępu ma natychmiast unieważniać powiązanie.
- Przetestować zmianę czasu w Europe/Warsaw, nakładające się źródła, niepełną paginację, izolację dwóch klientów o identycznych kodach oraz zmianę zajętości między wyszukaniem i zapisem.
- Powtórzyć testy PostgreSQL i Payload, sprawdzić publiczne API i zmierzyć koszt importu dla dużych zespołów. Wdrożenie zacząć od jednej oferty demonstratora. Przy wycofaniu wyłączyć ofertę przed odłączeniem wymaganego źródła.

Google Calendar, Microsoft Graph, OAuth i eksport rezerwacji pozostają poza tym prototypem.
