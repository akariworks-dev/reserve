# Projekt rezerwacji cyklicznych w Reserve 1.4

[Generator](../../packages/recurrence/src/recurrence-preview.ts) wyznacza daty i chwile UTC.
[Podgląd dostępności](../../packages/recurrence/src/recurrence-availability.ts) sprawdza je
w planerze bez zapisywania rezerwacji. Od wersji 1.4.0 obsługę serii udostępnia pakiet `@akariworks/reserve-recurrence`.
Z katalogu packages po instalacji zależności wykonaj `npm run build`, a następnie
`node --test contract/recurrence*.test.js`.

Przykłady importów poniżej dotyczą gałęzi 2.0. W wydaniu 1.10.0 obie
funkcje podglądu nowych wizyt są dostępne w głównym module pakietu.

## Reguła i wyjątki

Przykład obejmuje trzy kolejne niedziele o 02:30 w Warszawie.
W dniu przejścia na czas letni ta godzina nie istnieje. Wyłączenie tej daty
pozostawia dwie wizyty o indeksach 0 i 2.

```js
import { previewSeries } from '@akariworks/reserve-recurrence/preview'

previewSeries({
  first: '2027-03-21', time: '02:30', timeZone: 'Europe/Warsaw',
  frequency: 'weekly', interval: 1, count: 3, exclude: ['2027-03-28'],
})
```

- Krok oznacza liczbę lokalnych dni lub tygodni. Domyślnie wynosi 1.
  Proponowane limity prototypu wynoszą 100 pozycji i 365 dni pomiędzy
  pierwszą a ostatnią datą przed wyłączeniami. Koszt blokad opisano poniżej.
- Brak lokalnej godziny przerywa podgląd z datą błędu. Przy powtórzeniu godziny
  wybieramy wcześniejszą chwilę, chyba że podano `fold: 'later'`.
- Każde wyłączenie musi wskazać unikalną datę reguły. Seria musi zawierać
  przynajmniej jedną wizytę. Wyłączenia nie przedłużają serii.
- Godziny pracy zasobów pozostają w recurringSlots. Reguła wizyt określa
  początek pierwszego etapu. Kolejne etapy zachowują odstępy w czasie
  rzeczywistym i jawne czasy trwania zgodnie z zachowaniem reschedule.

## Podgląd dostępności serii

Przykład do uruchomienia jako moduł ES z katalogu packages po kompilacji.

```js
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, stage, visits } from './contract/fixtures.js'
import { previewAvailability } from '@akariworks/reserve-recurrence/preview'

const storage = memoryStorage(catalog())
const result = await previewAvailability(
  { storage, actor: 'owner', clock, timezone: 'Europe/Warsaw' },
  {
    rule: {
      first: '2032-03-21', time: '09:00', timeZone: 'Europe/Warsaw',
      frequency: 'weekly', count: 3,
    },
    plan: visits([stage]),
  },
)
console.log(result.available, result.occurrences)
```

Host podaje magazyn wybranego klienta i uprawnionego właściciela.
`timezone` określa strefę grafików zasobów, a `rule.timeZone` strefę cyklu.
Szablon wymaga wybranych zasobów. Podgląd przesuwa najwcześniejszy etap
na początek wystąpienia i stosuje te same funkcje prepare i assess co silnik.

Wynik całej serii ma `available: true` tylko wtedy, gdy wszystkie wizyty są dostępne.
Każda pozycja zachowuje indeks reguły i zawiera przesunięty plan lub powód odmowy.
Pierwszeństwo mają wcześniejsze wystąpienia. Ich przydziały i bufory obciążają
zasoby przy ocenie następnych wizyt. Odrzucone pozycje nie zużywają pojemności
ani limitu właściciela. Wynik nie optymalizuje liczby możliwych wizyt.

Brak pełnego pokrycia dostarczonego kalendarza przerywa cały podgląd.
Odczyty kolejnych wizyt mogą widzieć różne wersje danych. Podgląd nie zakłada
blokad i nie gwarantuje powodzenia późniejszego zapisu.

## Automatyczny przydział wykonawcy

Host definiuje zespół i strategię w wersjonowanej ofercie. W planie podaj
jednego dozwolonego wykonawcę jako wartość początkową. Pole `autoAssign`
wskazuje klucz etapu z definicji serwera. Tylko ten etap delegujesz silnikowi.
Poniższy przykład korzysta z importów i magazynu z sekcji o podglądzie.

```js
const ref = { id: 'consultation', version: 1 }
const settings = {
  actor: 'owner', clock, offering: ref.id,
  definitions: [{
    ...ref,
    steps: [{
      key: 'doctor', serviceId: 'visit',
      resources: { anyOf: ['staff0', 'staff1'] }, assignment: 'least-loaded',
    }],
  }],
}
const course = {
  rule: {
    first: '2032-01-05', time: '09:00', timeZone: 'UTC',
    frequency: 'weekly', count: 3,
  },
  plan: { ...visits([stage]), definition: ref },
  autoAssign: 'doctor', sameAssignee: true,
}
const preview = await previewAvailability({ ...settings, storage }, course)
console.log(preview.available, preview.assignee)
```

- Bez `autoAssign` obowiązuje wybór z szablonu. Przy samym `autoAssign`
  silnik wybiera wykonawcę oddzielnie dla każdej wizyty. Stosuje strategię
  oferty, czyli `round-robin`, `least-loaded` albo `best-fit`.
- Przy `sameAssignee: true` strategia ustala kolejność kandydatów według
  pierwszej niewykluczonej wizyty. Wygrywa pierwsza osoba dostępna we
  wszystkich terminach. Podgląd i zapis zwracają jej identyfikator w polu
  `assignee`. Jeśli nie ma wspólnej osoby, `no_common_assignee` oznacza,
  że silnik nie podzielił serii między kilku wykonawców.
- Do zapisu użyj `createSeries({ ...settings, pool, scope: 'clinic' }, { ...course, key: 'course-43' })`.
  Po uzyskaniu blokad silnik ponawia wybór. Wynik może się różnić od podglądu.
  Zmiana trybu pod tym samym kluczem powoduje `key_reused`. Odczyt i edycja
  wymagają kontekstu tej samej oferty. Przenoszenie zachowuje przydziały
  zapisane w planach poszczególnych wizyt.

## Zapis serii w PostgreSQL

[Implementacja robocza](../../packages/recurrence/src/recurrence-postgres.ts) wykorzystuje
`withPostgresTransaction`. Każde wystąpienie trafia do silnika jako zwykła
rezerwacja. Wszystkie korzystają z jednej transakcji. Przy automatycznym
przydziale blokady obejmują cały zespół kandydatów. Kolejne wizyty widzą
dotychczasowe przydziały i zużycie limitu właściciela. Odrzucenie wizyty
wycofuje także komendy, zdarzenia i zadania dostarczenia. Pole `occurrence`
w błędzie silnika wskazuje indeks od zera, z uwzględnieniem wyłączeń.

W oddzielnej bazie testowej zainstaluj schematy przez `installPostgres(pool)`
i `installSeries(pool)`. Przygotuj katalog przez `createAdmin(storage).catalog.apply(catalog())`.
Przykład korzysta z danych testowych z poprzedniej sekcji i puli pg Pool.
Host ustala klienta i właściciela na podstawie uwierzytelnionej sesji.

```js
import { createSeries } from '@akariworks/reserve-recurrence'

const result = await createSeries(
  { pool, scope: 'clinic', actor: 'owner', timezone: 'Europe/Warsaw', clock },
  {
    key: 'course-42',
    rule: {
      first: '2032-03-21', time: '09:00', timeZone: 'Europe/Warsaw',
      frequency: 'weekly', count: 3, exclude: ['2032-03-28'],
    },
    plan: visits([stage]),
  },
)
console.log(result.seriesId, result.occurrences.map(row => row.receipt.id))
```

Tabela `reserve_series.creations` zawiera znormalizowane żądanie oraz
pierwotny wynik komendy w JSONB. Powtórzenie z tym samym kluczem w ramach
klienta i właściciela zwraca pierwotne potwierdzenia, również po późniejszym
anulowaniu wizyty. Aktualny stan należy pobierać osobno przez `bookings.get`.
Zmiana reguły lub planu przy ponowieniu zwraca `key_reused`.

[Testy integracyjne](../../packages/contract/recurrence-postgres.test.js) wymagają
`RESERVE_TEST_PG` wskazującego na osobną bazę `reserve_contract` na 127.0.0.1.
Uruchom w katalogu packages po kompilacji poleceniem
`node --test contract/recurrence*.test.js`. Bez tej zmiennej część bazodanowa
zostanie pominięta.

## Zmiana pojedynczej wizyty

Po aktualizacji prototypu ponownie uruchom `installSeries(pool)`. Utworzy
tabelę `reserve_series.changes` również dla istniejących baz. Serie bez wpisów
w tej tabeli mają rewizję 1.

```js
import { getSeries, changeOccurrence } from '@akariworks/reserve-recurrence'

const ctx = { pool, scope: 'clinic', actor: 'owner', timezone: 'Europe/Warsaw', clock }
const { seriesId } = result
const current = await getSeries(ctx, { seriesId })
const visit = current.occurrences.find(row => row.index === 2)
const moved = await changeOccurrence(ctx, {
  seriesId, index: visit.index, key: 'course-42-move-2',
  revision: current.revision, bookingRevision: visit.booking.revision,
  action: 'reschedule', startTime: '2032-04-04T11:00:00+02:00',
})
```

Dla anulowania użyj `action: 'cancel'` bez `startTime` i wybierz nowy klucz.
Każdą edycję rozpocznij od aktualnego odczytu. Pole `index` zachowuje pozycję
w regule przed wyłączeniami. Pola `day` i `originalStartTime` opisują
pierwotny termin. Aktualny plan i status zwraca `booking`. Wyłączona data
nie ma wizyty, a anulowana pozostaje w historii.

Odczyt używa jednej migawki PostgreSQL. Zapis blokuje wiersz serii,
sprawdza rewizję serii i przekazuje rewizję wizyty do silnika. Komenda
silnika, zdarzenia i zapis wyjątku korzystają z jednej transakcji.
Równoczesna edycja na podstawie starej rewizji zwraca `stale_revision`.
Po tym błędzie pobierz serię ponownie i sprawdź zakres zmian przed zapisem.
Po utracie odpowiedzi ponów identyczną komendę z tym samym kluczem.
Klucze edycji obowiązują w obrębie serii. Zmiana treści pod użytym kluczem
zwraca `key_reused`.

## Anulowanie serii lub pozostałych wizyt

```js
import { previewCancellation, cancelSeries } from '@akariworks/reserve-recurrence'

const { command, skipped } = await previewCancellation(ctx, { seriesId, fromIndex: 0 })
console.log(command.targets, skipped)
if (command.targets.length) {
  const cancelled = await cancelSeries(ctx, { ...command, key: 'course-42-cancel-all' })
  console.log(cancelled.revision, cancelled.occurrences)
}
```

Domyślny zakres zaczyna się od indeksu 0. Parametr `fromIndex` włącza
wskazaną pozycję i wszystkie późniejsze według pierwotnej reguły. Może wypadać
na wyłączoną datę. Wyłączenia nie mają zapisanej wizyty i nie trafiają do wyniku.

Podgląd zwraca indeksy i rewizje w `command.targets`. Lista `skipped` opisuje
wizyty rozpoczęte, anulowane, wygasłe i indywidualnie zmienione. Potwierdzenie
wizyty nie tworzy wyjątku. Prototyp rozpoznaje zmiany na podstawie rewizji
i statusu względem potwierdzenia utworzenia. Nawet przywrócenie pierwotnej
godziny po przeniesieniu zachowuje wyjątek.

Przekaż całą komendę z podglądu bez modyfikacji i dodaj klucz ponowienia.
Podgląd nie sprawdza polityk anulowania. Silnik stosuje je przy zapisie.
Jeśli zmieni się lista wizyt do anulowania lub ich rewizje, pobierz nowy
podgląd po błędzie `stale_revision`. Pusta lista oznacza brak operacji
i próba zapisu zwróci `no_eligible_occurrences`. Odmowa choćby jednej
wizyty wycofuje całą transakcję wraz ze zdarzeniami. Sukces zwiększa
rewizję serii o jeden niezależnie od liczby anulowanych wizyt.

## Zbiorowe przenoszenie wizyt

Przykład przesuwa przyszłe wizyty od indeksu 2 o jeden dzień kalendarzowy
i ustawia godzinę 10:30 w strefie serii. Uruchom go na świeżo utworzonej
serii przed indywidualnymi zmianami i anulowaniem.

```js
import { previewSeriesMove, rescheduleSeries } from '@akariworks/reserve-recurrence'

const preview = await previewSeriesMove(ctx, {
  seriesId, fromIndex: 2, shift: { days: 1, time: '10:30' },
})
console.log(preview.occurrences, preview.skipped)
if (preview.available) {
  const result = await rescheduleSeries(ctx, { ...preview.command, key: 'course-42-move-tail' })
  console.log(result.revision, result.occurrences)
}
```

- Pominięcie `fromIndex` obejmuje wszystkie indeksy od zera. Obowiązują
  wyłączenia jak przy anulowaniu. Wizyty już przypadające na docelowy
  termin otrzymują powód `unchanged`. Pusty zakres daje `available: false`.
- `days` od −365 do 365 liczy się od **aktualnej lokalnej daty** każdej
  wizyty. Domyślne zero pozwala zmienić samą godzinę. Pole `time` jest
  wymagane. W czasie powtórzonej godziny można wybrać `fold: 'later'`.
  Nieistniejąca godzina lokalna przerywa podgląd. Odstępy między etapami
  pozostają mierzone w czasie rzeczywistym.
- Pole `rule` opisuje pierwotną serię. Po zbiorowym przesunięciu jej indeksy,
  daty źródłowe i identyfikatory wizyt pozostają bez zmian. Najnowszy
  zbiorowy zapis dla danego indeksu stanowi punkt odniesienia do wykrywania
  indywidualnych wyjątków. Kolejna operacja może więc objąć te same wizyty.
- [Podgląd](../../packages/recurrence/src/recurrence-move.ts) czyta jedną migawkę
  PostgreSQL i zapisuje próbne zmiany w pamięci. Przy ocenie pojemności
  pomija stare przydziały przenoszonych wizyt i uwzględnia już zaakceptowane
  nowe przydziały. Pozwala to zająć termin zwalniany w tej samej operacji.
  Wyniki dotyczą całego zestawu. Po konflikcie ponów podgląd zmienionego
  zakresu przed kolejną próbą.
- Zapis ponownie wyznacza terminy i porównuje je z indeksami, rewizjami
  i chwilami UTC z podglądu. Silnik sprawdza każdą zmianę pod blokadami.
  Konflikt wycofuje całą transakcję wraz z zadaniami outbox. Ponowienie
  udanej komendy z tym samym kluczem zwraca pierwotne potwierdzenia.

## HTTP i SDK

[Moduł serii](../../packages/recurrence/README.md) udostępnia adapter Fetch
dla ośmiu operacji POST pod ścieżką `/api/reserve/series/`. Aplikacja ustala
zakres klienta, właściciela, ofertę i uprawnienia w `resolveContext`.
[Kontrakty](../../packages/contracts/series.ts) są dostępne przez
`@akariworks/reserve-contracts/series`. Klient `createSeriesClient` z
`@akariworks/reserve-sdk/series` działa bez silnika i bazy w przeglądarce.
Błąd `ReserveApiError` zachowuje kod HTTP oraz indeks wizyty, jeżeli silnik
wskazał przyczynę konfliktu. Testy obejmują cały przepływ z PostgreSQL.

## Payload 3 i 4

Opcjonalny [adapter serii](../../packages/payload/README.md) udostępnia
`reservationSeriesPlugin` z `@akariworks/reserve-payload/series`. Rejestruje 13 operacji
podstawowych i osiem operacji serii. Osobna funkcja `authorizeSeries` określa zakres
i właściciela po stronie serwera. Zwykły `reservationPlugin` zachowuje dotychczasowe API.

Przed wdrożeniem trzeba dodać migrację ukrytej kolekcji `<prefix>-series`.
Dokument serii przechowuje potwierdzenie utworzenia, rewizję i punkt odniesienia
po przeniesieniach zbiorowych. Każda edycja ma osobne potwierdzenie do obsługi
ponowień. Zapis obejmuje też wizyty, alokacje i zdarzenia w tej samej transakcji
Payload. PostgreSQL używa blokad doradczych i spójnego obrazu danych przy samodzielnych
odczytach. SQLite korzysta ze wspólnej kolejki zapisów adaptera. Przy dołączeniu do
transakcji aplikacji to ona odpowiada za poziom izolacji i wycofanie zmian po błędzie.

## Kontrole podczas zapisu i odczytu

- Moduł sprawdza właściciela, zakres i ofertę przed odczytem rewizji dla klienta
  lub zwróceniem potwierdzenia edycji. Dla innej oferty zwraca `404 not_found`.
- Podgląd tworzenia przez Fetch korzysta z jednej transakcji PostgreSQL
  `REPEATABLE READ, READ ONLY`. Wszystkie daty widzą ten sam stan bazy.
  Przy bezpośrednim wywołaniu `previewAvailability` izolacja zależy od przekazanego
  obiektu `Reader`. Podgląd nie blokuje terminów.
- Po ostatnim zapisie, przed oddaniem transakcji do zatwierdzenia, moduł sprawdza
  czas ponownie. Utworzenie serii kończy się błędem `past` z indeksem, jeśli termin
  minął lub oczekująca wizyta wygasła. Zbiorowe anulowanie i przenoszenie uwzględnia
  minimalne wyprzedzenie z reguł i wtyczek. Operacja jest dozwolona dokładnie na granicy,
  a jej przekroczenie skutkuje `notice_required`. Rozpoczęta wizyta powoduje
  `stale_revision`. Błąd wycofuje także potwierdzenia, zdarzenia i zadania dostarczenia.
- Ponowienie zatwierdzonej komendy z identycznym zamiarem zwraca wcześniejszy
  wynik. Przy transakcji hosta ostatnia kontrola następuje przed powrotem z operacji.
  Host powinien zatwierdzić ją bez dodatkowego oczekiwania.

Scenariusze regresji obejmują zmianę czasu w trakcie zapisu, równoległą rezerwację
między odczytami podglądu i odrzucenie edycji z innej oferty w
[testach PostgreSQL](../../packages/contract/recurrence-postgres.test.js).
[Testy Payload](../../packages/contract/payload-series.js) sprawdzają także
przekazanie błędu do hosta po konflikcie na końcu serii i wycofanie jego transakcji.

## Docelowy model i pozostałe prace

Właściciel może tworzyć i odczytywać serie oraz zmieniać pojedyncze wizyty. Brakuje jeszcze
odrębnego indeksu wystąpień i obsługi działania w imieniu właściciela. Rewizja serii rośnie po każdej
udanej edycji pojedynczej lub zbiorowej przez moduł serii. Bezpośrednie zmiany przez `bookings`
zwiększają tylko rewizję wizyty.


Opcjonalny moduł serii przechowuje regułę, strefę, wersję oferty i rewizję.
Unikalny klucz (scope, seriesId, index) łączy pierwotną datę z identyfikatorem
zwykłej rezerwacji lub informacją o wyłączeniu. Przeniesienie zachowuje indeks.
Zapisane chwile UTC pozostają wiążące po aktualizacji danych stref czasowych.

1. Host ustala uprawnienia i zakres klienta. Podgląd pokazuje wszystkie
   konflikty według indeksu. Nie gwarantuje miejsca.
2. Przy zapisie odczytaj wynik poprzedniej próby według klucza idempotencji
   i porównaj znormalizowane żądanie, w tym wyjątki i wybór powtórzonej godziny.
   Powtórzenie udanej komendy zwraca pierwotny wynik.
3. W jednej transakcji zablokuj serię, limity właściciela i sumę wymaganych
   zasobów wraz z kandydatami do przydziału w ustalonej kolejności zgodnej
   z komendami pojedynczych wizyt. Sprawdź rewizje i ponownie oceń każdy plan.
   Uwzględnij bufory i zajętość z wcześniejszych pozycji tej samej transakcji.
4. Konflikt dowolnej pozycji wycofuje całość. Zapisz serię, wizyty, wynik
   komendy oraz zdarzenia outbox razem. Pętla niezależnych wywołań HTTP
   nie zapewnia tej gwarancji. Adapter musi obsłużyć wspólną transakcję.
5. Przy zmianie jednej wizyty zapisz wyjątek. Dla zakresu od wskazanego
   indeksu lub całej serii zmieniaj tylko nierozpoczęte wizyty, zachowując
   wcześniejsze wyjątki i anulowania. Odrzuć zapis przy zmianie rewizji
   którejkolwiek objętej wizyty od czasu podglądu.

## Kalendarze i kryteria wdrożenia

Pobierz zajętość przed transakcją. Wymagaj aktualnego pokrycia wszystkich
etapów z buforami. Outlook wymaga okna krótszego niż 62 dni, a obecny magazyn
przechowuje jedno okno na powiązanie. Dłuższy zakres bez pełnej migawki
musi zakończyć się błędem calendar_unavailable. Przed obsługą takich serii
trzeba zapewnić spójne łączenie okien. Po zatwierdzeniu istniejący mechanizm
eksportuje potwierdzone etapy każdej wizyty osobno.

Testy PostgreSQL obejmują równoczesny zapis dwóch serii i pojedynczej wizyty,
konflikt ostatniej pozycji, ponowienie komendy, równoległe zmiany i izolację klientów.

## Odtwarzanie serii z kopii PostgreSQL

[Próba odtworzenia](../../packages/README.md#rehearse-a-postgresql-restore)
obejmuje jeden zrzut schematów `reserve_core`, `reserve_series` i `clinic`.
Po przywróceniu danych do nowej bazy [test serii](../../packages/contract/series-recovery.js)
porównuje zawartość ośmiu tabel dla zakresu testowego i ponawia pięć komend.
Sprawdza indeksy po wyłączeniu daty, indywidualne wyjątki, zajętość po przeniesieniu,
anulowanie części serii i zapis kolejnej rewizji. Kontrolowany zegar pozwala
sprawdzić ponowienie niedostarczonego zdarzenia dokładnie po upływie opóźnienia.

Ta próba dotyczy natywnego adaptera PostgreSQL. Przy użyciu Payload należy
odtworzyć bazę CMS wraz z kolekcją serii. Przed wznowieniem wysyłki do zewnętrznych
odbiorców trzeba uzgodnić stan kolejki z ich rejestrem przetworzonych zdarzeń.

## Wydajność serii

[Wyniki i sposób odtworzenia pomiarów](../../packages/benchmarks.md#recurring-bookings-on-postgresql)
obejmują 1, 10 i 100 wizyt na natywnym PostgreSQL. Przy 100 wizytach liczba
wywołań sterownika spadła ze 106 do 7 dla odczytu, z 1105 do 608 dla utworzenia,
z 1407 do 711 dla przeniesienia i z 1207 do 610 dla anulowania.

[Adapter PostgreSQL](../../packages/recurrence/src/postgres-batch.ts) pobiera wizyty
jednym zapytaniem na potrzeby widoku i wstępnego wyboru blokad. Silnik sprawdza
właściciela i ofertę dla każdej wizyty. Po uzyskaniu blokady ponownie odczytuje
zmienianą wizytę z bazy i sprawdza jej rewizję. Transakcja zapisu może użyć
ponownie tylko tych danych katalogu, które już zablokowała. Podgląd korzysta
ze spójnego obrazu danych w ramach jednej transakcji odczytu.

Każda komenda serii zmienia daną wizytę najwyżej raz. Silnik zapisuje wizyty
i alokacje na bieżąco, aby następna decyzja uwzględniała zajętość i limit
właściciela. Blokady kluczy komend oraz kolejek dostarczenia pozostają aktywne
do końca transakcji. Adapter zapisuje potwierdzenia pojedynczych komend, zdarzenia
i zadania dostarczenia jednym poleceniem SQL przed zapisem wyniku serii.
Niepowodzenie dowolnego z tych zapisów wycofuje całą transakcję.

## Demonstrator kliniki

W katalogu `packages` polecenie `npm run demo:clinic` uruchamia
[klinikę](../../packages/examples/clinic/server.js) w pamięci. Opcja „Seria wizyt”
pozwala zaplanować od 2 do 12 konsultacji z USG u tego samego lekarza co 1, 2 lub
4 tygodnie. Są to ograniczenia formularza. Podgląd pokazuje wszystkie daty
w strefie Europe/Warsaw. Konflikt choćby jednego terminu blokuje zapis całej serii.

W widoku „Moje serie” pacjent może zmienić pojedynczą wizytę albo wybrać,
od której wizyty zmienić godzinę lub anulować pozostałe terminy. Przed zapisem
widzi listę objętych zmianą wizyt. Operacje zbiorowe pomijają indywidualne wyjątki.
Wizyty z serii zajmują zasoby ze statusem `pending`. Demonstrator nie obsługuje
ich potwierdzania ani tworzenia dla nich zamówień w `clinic.orders`.

[Wariant PostgreSQL](../../packages/examples/clinic/postgres.js) wywołuje
klienta SDK i procedury HTTP serii wewnątrz procesu serwera. Konto pacjenta
zachowuje dostęp po ponownym zalogowaniu. Gość traci dostęp po wygaśnięciu
sesji, a terminy pozostają zajęte. [Wspólny test HTTP](../../packages/contract/clinic-series.js)
sprawdza obie wersje na datach obejmujących zmianę czasu w marcu.

## Zmiana czasu podczas sprawdzania dostępności

Po sprawdzeniu ostatniej wizyty podgląd ponownie odczytuje zegar. Przy
`pendingUntil: 'start'` termin wygasa dokładnie o godzinie rozpoczęcia.
Przy `pendingUntil: 'end'` silnik dopuszcza rezerwację w chwili rozpoczęcia.
Jeśli któryś z proponowanych terminów przestał być dostępny z powodu upływu
czasu, podgląd jeszcze raz oblicza zajętość i limit pacjenta od początku.
W razie przekroczenia kolejnej granicy podczas powtórki zwraca błąd
`past` (HTTP 409) z pierwotnym indeksem wizyty. Podgląd nie zapisuje rezerwacji.

Po obliczeniu zbiorowego przeniesienia podgląd porównuje pierwotne i docelowe
godziny wizyt z jednym odczytem zegara. Gdy stary lub nowy termin już
się rozpoczął, wizyta otrzymuje powód `stale_revision`. Przekroczenie terminu
na zgłoszenie zmiany daje `notice_required`. Pozostałe konflikty zachowują
dotychczasowe przyczyny. Zapis ponownie sprawdza te warunki w transakcji.
