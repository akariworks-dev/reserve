# Projekt rezerwacji cyklicznych w Reserve 1.4

[Generator](../../packages/contract/recurrence-preview.js) wyznacza daty i chwile UTC.
[Podgląd dostępności](../../packages/contract/recurrence-availability.js) sprawdza je
w planerze bez zapisywania rezerwacji. Oba prototypy działają poza archiwami RC5.
Z katalogu packages po instalacji zależności wykonaj `npm run build`, a następnie
`node --test contract/recurrence*.test.js`.

## Reguła i wyjątki

Przykład obejmuje trzy kolejne niedziele o 02:30 w Warszawie.
W dniu przejścia na czas letni ta godzina nie istnieje. Wyłączenie tej daty
pozostawia dwie wizyty o indeksach 0 i 2.

```js
previewSeries({
  first: '2027-03-21', time: '02:30', timeZone: 'Europe/Warsaw',
  frequency: 'weekly', interval: 1, count: 3, exclude: ['2027-03-28'],
})
```

- Krok oznacza liczbę lokalnych dni lub tygodni. Domyślnie wynosi 1.
  Proponowane limity prototypu wynoszą 100 pozycji i 365 dni pomiędzy
  pierwszą a ostatnią datą przed wyłączeniami. Wymagają pomiaru kosztu blokad.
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
import { previewAvailability } from './contract/recurrence-availability.js'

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

## Proponowany zapis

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

Przed udostępnieniem API sprawdzić w PostgreSQL równoczesny zapis dwóch
serii i pojedynczej wizyty, konflikt ostatniej pozycji bez częściowych zapisów,
ponowienie po utracie odpowiedzi, równoległą zmianę wyjątku, odtworzenie
z kopii i izolację klientów. Zmierzyć czas oczekiwania na blokady dla 1, 10
i 100 pozycji. Osobno potwierdzić zgodność SDK i adaptera Payload.
