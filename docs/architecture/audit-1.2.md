# Audyt architektury po 1.2.0-rc.3

Punktem odniesienia jest [RC3](https://github.com/akariworks-dev/reserve/commit/251181f36f281d81bf7aa30e9c1ef5b691202c5b). Audyt dotyczy samodzielnych pakietów Reserve. Wtyczka Payload 3 w katalogu głównym ma osobny cykl wydawniczy.

**Rekomendacja przed stabilizacją** — zachować wszystkie trzy strategie i obecne API. Przygotować kolejnego kandydata z poprawką lokalnej doby. W dużych zespołach najpierw sprawdzić, które osoby faktycznie mogą wykonywać tę samą usługę. Każda automatyczna rezerwacja blokuje całą listę danej oferty, także gdy terminy się nie pokrywają.

## Co wymagało poprawy

W strefie `America/Santiago` zegar przeszedł z 6 września 2025, godz. 23:59:59 na 7 września, godz. 01:00. W RC3 koniec zakresu wyszukiwania za 6 września wypadał o 03:00 UTC, godzinę za wcześnie. Po rezerwacji o 23:00 czasu lokalnego wyszukiwarka nadal proponowała zajęty termin. Ten sam błąd przesuwał początek kolejnego dnia i zmieniał kolejność przydziału. Sam zapis sprawdza zajętość w rzeczywistym przedziale wizyty pod blokadą. W tej próbie wykazano błędną ofertę i ranking.

[Wspólne przeliczenie czasu](../../packages/engine/src/utilities/timezoneUtils.ts) przesuwa nieistniejącą godzinę do przodu o długość przerwy, jeśli poprzednie przeliczenie cofało ją na wcześniejszą datę. [Grafik](../../packages/engine/src/utilities/scheduleUtils.ts) odrzuca zmianę rozpoczynającą się poza jej datą. Dotyczy to też całkowicie pominiętego 30 grudnia 2011 w strefie `Pacific/Apia`.

[Testy czasu](../../packages/contract/timezone.test.js) pokrywają wyszukiwanie, planer, grafik i powtórzoną godzinę w Warszawie. [Testy przydziału](../../packages/contract/assignment.test.js) sprawdzają rozdzielenie kolejnych dni dla każdej strategii. W dodatkowej próbie sprawdzono 46 752 początki dnia z lat 2020–2035. Dla każdej daty sprawdzono jej pierwszy moment oraz milisekundę wcześniej. Archiwa RC3 dały po 16 błędów w Santiago i Hawanie. Po poprawce wynik to 0 błędów w ośmiu strefach obejmujących także Kair, Bejrut, Warszawę, Lord Howe, Apię i UTC. Wynik zależy od danych strefowych środowiska Node.

## Granice odpowiedzialności

| Obszar | Decyzja | Uzasadnienie |
| --- | --- | --- |
| [Definicje](../../packages/engine/src/definitions.ts) | Pozostawić strategię na wersjonowanym etapie `anyOf`. | Administrator określa pulę, a klient może delegować jeden etap. Zawężenie wyszukiwania nie ogranicza tej zgody do wyświetlonych osób. |
| [Kontrakty](../../packages/contracts/index.ts) i [SDK](../../packages/contract/consumer.ts) | Zachować 13 operacji i dotychczasowe potwierdzenia. | Przy wyborze imiennym wystarczy pominąć `autoAssign`. Po automatycznym wyborze odczytać wynik przez `bookings.get`. Konwersja korzysta z zablokowanego wykonawcy. |
| [Wykonanie](../../packages/engine/src/execution.ts) i [komendy](../../packages/engine/src/commands.ts) | Zachować odtworzenie wyniku przed przydziałem oraz ponowną kontrolę katalogu pod blokadami. | Zmiana katalogu pomiędzy odczytami może zmienić wymagane zasoby lub czas zajęcia. Identyczne ponowienie zakończonej operacji omija ranking. |
| [Przydział](../../packages/engine/src/assignment.ts) | Utrzymać jeden moduł porządkujący kandydatów i wspólne przejście po aktywnych przydziałach. | Każda strategia korzysta z tych samych danych. Osobne klasy i publiczny interfejs sortowania dodałyby obowiązki wersjonowania, deterministyczności i ochrony danych pod blokadami. |
| [Planowanie](../../packages/engine/src/planning.ts) i [decyzja](../../packages/engine/src/decision.ts) | Zachować pełną ocenę każdej próby. | Dostępna osoba może kolidować z równoległym etapem lub naruszać regułę obejmującą całą wizytę. Przeniesienie oceny do rankingu powieliłoby reguły. |
| [Odczyt danych](../../packages/engine/src/facts.ts) | Rozszerzać zakres zajętości wewnętrznej o lokalną dobę. | Ocena obciążenia wymaga dnia pracy. Pokrycie kalendarza zewnętrznego wystarcza dla planu wraz z buforami. Synchronizację prowadzić poza zapisem. |

[Test granic](../../packages/contract/boundaries.test.js) kontroluje teraz także zależności wykonawcze modułu przydziału. Test z odmową dla pierwszych 99 osób potwierdził dla każdej strategii jeden uporządkowany zestaw blokad, jedno wywołanie `busy`, 100 ocen reguły i jedno zdarzenie po powtórzeniu żądania. Liczba wywołań magazynu pozostaje stała w tej próbie. Koszt przeliczenia pełnych planów oraz reguł rośnie z liczbą prób. Reguły powinny korzystać z lokalnych, przygotowanych wcześniej danych.

## Koszt wspólnej puli

[Pomiary i procedura](../../packages/benchmarks.md#assignment-under-contention) obejmują 32 warianty, po 120 rezerwacji w trzech przebiegach, łącznie 11 520 zapisów po rozgrzewce. W tabeli podano mediany p95 z trzech przebiegów, w milisekundach, dla 12 klientów równolegle. Każdy klient wybrał inny, niekolidujący termin.

| Osób | Wybór imienny | Rotacja | Najmniejsze obciążenie | Najmniej krótkich przerw | Wywołanie `lock` dla `best-fit` |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 38,80 | 39,21 | 40,12 | 42,24 | 34,40 |
| 10 | 21,83 | 44,61 | 43,02 | 46,78 | 37,88 |
| 50 | 21,26 | 49,49 | 52,06 | 53,46 | 43,03 |
| 100 | 19,92 | 66,82 | 71,21 | 65,25 | 54,17 |

Przy 100 osobach i jednym kliencie p95 dla `best-fit` wyniósł 9,22 ms. Przy 12 klientach wzrósł do 65,25 ms. [Adapter PostgreSQL](../../packages/postgres/index.js) blokuje wiersze zasobów przez `FOR UPDATE` w kolejności identyfikatorów, a usługi przez `FOR SHARE`. Wybór imienny rozkłada obciążenie na różne wiersze. W każdej strategii automatycznej transakcje konkurują o te same wiersze. Czas wywołania `lock` obejmuje też dwa zapytania, przesłanie i dekodowanie katalogu. Percentyle policzono osobno. Ich różnica nie mierzy czasu sortowania.

Próba obejmuje lokalny PostgreSQL 17.12 i Node 24.22.3, jeden proces, jeden etap, krótkie grafiki i brak dodatkowych reguł. Czasy mogą się zmienić przy pracy przez sieć, gęstych grafikach, współdzielonych gabinetach lub wielu etapach. [Adapter Payload](../../packages/payload/src/storage.ts) w układzie `embedded` filtruje zasoby po odczycie rezerwacji. Układ `indexed` filtruje je już przy pobieraniu przydziałów. Oba wymagają osobnego pomiaru dla konkretnego wdrożenia.

## Wybór strategii i dalsze kroki

1. **Zachować wybór imienny jako domyślny.** W interfejsie jawnie zapytać o zgodę na dowolną osobę. Przy ponowieniu zachować pierwotny plan, klucz i zgodę. [Przewodnik integracji](../../packages/integration.md#define-an-offering-on-the-server) pokazuje cały przepływ.
2. **Dobierać strategię do celu.** W [próbie jakości](../../packages/benchmarks.md#assignment-and-short-gaps) na nakładającej się siatce `best-fit` przyjął 1142 z 1200 zgłoszeń, `least-loaded` 1055, a `round-robin` 1045. Na siatce bez nakładania wszystkie przyjęły komplet. Najrówniejsze obciążenie dał wtedy `least-loaded`. Rotacja liczy bieżące przydziały, więc anulowanie może zmienić następną osobę.
3. **Przed zwiększeniem współbieżności zmierzyć odrębne zespoły.** Jeżeli organizacja rzeczywiście dzieli zespół według placówek albo kwalifikacji, zapisać ten podział w ofertach. Uwzględnić wspólny sprzęt. Blokowanie wyłącznie wstępnie wybranego zwycięzcy wymagałoby nowego sposobu sprawdzania aktualności rankingu i ponawiania operacji.
4. **Przed stabilnym wydaniem sprawdzić nowy artefakt RC** z poprawką czasu. Zachować obecny schemat bazy i publiczny kontrakt. Przy następnym pomiarze rozdzielić oczekiwanie na bazę, czas wykonania reguł i liczbę prób. Raportować zagregowane dane bez identyfikatorów klientów i wykonawców.

## Zgodność po poprawce

Wzorzec [publicznego API](../../packages/contract/public-api.txt) pozostał bez zmian. Testy kompilacji odrzucają podanie strategii przez klienta, zgodę w postaci wartości logicznej oraz ponowną delegację przy konwersji. 120 wariantów próby jakości dało identyczny rozkład przydziałów jak archiwa RC3.

[Porównanie natywne](../../packages/contract/upgrade.js) oraz [próba HTTP](../../packages/contract/upgrade-http.js) objęły 11 zestawów pakietów od 0.17.0 do 1.2.0-rc.3, zarówno pod nazwami `@reserve/*`, jak i `@akariworks/reserve*`. Wszystkie 5280 porównań planera dla wspólnych scenariuszy dało identyczne wyniki. Każdy zestaw przeszedł osiem ponowień natywnych, odtworzenie po powrocie do wcześniejszego kodu, dziewięć dostarczeń zdarzeń, 13 operacji HTTP i osiem ponowień między klientami. Próba zgodności korzysta z typowych dni. Celową zmianę na granicy doby sprawdzają osobne testy regresji.
