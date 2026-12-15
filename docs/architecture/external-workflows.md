# Potwierdzanie wizyty przez system zewnętrzny

Punktem wyjścia jest Reserve 1.5.0. Przykładami są zgoda pracownika
i opłacenie depozytu. Host sprawdza warunek, a Reserve rozstrzyga, czy
w chwili komendy nadal można zmienić wizytę.

## Co już działa

- [Cykl życia](../../packages/engine/src/lifecycle.ts) rozróżnia `held`,
  `pending` i `confirmed`. Konwersja wymaga `expiresAt > now`. Dla
  `pendingUntil: 'start'` terminem jest początek wizyty. W trybie
  `'end'` funkcja `nextState` ustawia dla `pending` wartość `expiresAt: null`.
  W wersji 1.5 sam wybór tych wariantów nie określa czasu na zapłatę.
- [Polityki przejść](../../packages/engine/src/extensions.ts) otrzymują
  poprzedni i proponowany stan oraz czas. [Silnik](../../packages/engine/src/commands.ts)
  sprawdza je po podstawowych ograniczeniach. Synchroniczna polityka może
  odmówić zmiany. Nie zastąpi odczytu operatora ani nie uchyli okna anulowania.
- [Wykonanie komendy](../../packages/engine/src/execution.ts) sprawdza wcześniejszy
  wynik przed nową oceną, zapisuje wizytę, wynik i zdarzenie w transakcji.
  [Lista oczekujących](../../packages/waitlist/adapter.js) ma własny zapis
  wyniku. Ponawiamy zewnętrzne `accept` z tym samym kluczem, właścicielem,
  identyfikatorem i rewizją wpisu. Wewnętrzny klucz konwersji tworzy adapter.

## Kto może potwierdzić

Dla oferty wymagającej zgody host kieruje potwierdzenie przez zaufany
proces serwerowy. Klient nie może nadać sobie zgody parametrem żądania.
Sprawdzić również zwykłe utworzenie, konwersję, przeniesienie, operacje
serii i przyjęcie oferty. Wyłączyć nieobsługiwane ścieżki dla takich ofert.
W Payload osobno sprawdzić [authorize](../../packages/payload/index.js),
[authorizeWaitlist](../../packages/payload/waitlist.js) i
[authorizeSeries](../../packages/payload/series.js). Te same ograniczenia
muszą obowiązywać przy bezpośrednim użyciu API w aplikacji.

Zgoda dotyczy konkretnego zakresu, właściciela, planu i rewizji.
Po przeniesieniu host ponownie ocenia warunki. Wynik poprzedniej komendy
dowodzi jej wykonania, ale bieżący stan wizyty mógł się już zmienić.

## Minimalny dziennik hosta

1. Zapisać próbę, zakres, właściciela, cel z rewizją, warunki, termin
   oraz zamierzony krok ze stałym kluczem. Wymusić najwyżej jedną aktywną
   próbę dla tej samej blokady lub oferty, także przy różnych kluczach klienta.
2. Krótka transakcja przydziela pracę z terminem dzierżawy i numerem wersji.
   Po jej zamknięciu wykonać komendę lub wywołanie zewnętrzne.
3. Warunkowo zapisać wynik i następne zadanie w jednej transakcji.
   Spóźniony pracownik nie może nadpisać nowszej decyzji. Zachować informacje
   o skutku zewnętrznym do uzgodnienia, nawet jeśli dzierżawa wygasła.
4. Po awarii odtworzyć wynik komendy z tym samym zakresem, tożsamością,
   kluczem i treścią. Dla usługi zewnętrznej obowiązuje jej własny kontrakt.
   Brak wyniku pozostawia próbę w uzgodnieniu. Po wyczerpaniu dostępnych
   źródeł dowodu przekazać ją do ręcznego wyjaśnienia bez kolejnego obciążenia.

## Próby przed rozszerzeniem API

| Próba | Kryterium |
| --- | --- |
| Zgoda pracownika bez biblioteki płatniczej | Zwykła wizyta działa jak w 1.5, klient nie może potwierdzić chronionej wizyty |
| Dwa procesy i różne klucze klienta | Jedna aktywna próba, jedna konwersja i najwyżej jedno pobranie |
| Zanik odpowiedzi na `accept` tuż przed wygaśnięciem | Ponowienie zwraca poprzedni wynik, bez ponownego zajęcia zasobu |
| Cofnięcie zgody lub zmiana rewizji podczas pracy | Brak potwierdzenia nieaktualnego planu |
| Odmowa pobrania wewnątrz okna zakazu anulowania | Jawnie wykryty konflikt, alert i obsługa ręczna, bez obejścia ograniczenia |
| Awaria pracownika po konwersji | Po wznowieniu próba zostaje rozliczona lub przekazana do wyjaśnienia, zajętość jest widoczna |

## Decyzja dla 1.6

Wprowadziliśmy opcjonalny [limit czasu potwierdzenia](../../packages/integration.md#limit-the-time-to-confirm-a-booking).
Przy `pendingMs: 120000` wizyta utworzona o 10:00 wygasa o 10:02.
Dotyczy to także konwersji oferty z listy oczekujących. Potwierdzenie
o 10:02 jest już spóźnione. Odczyt uwzględnia wygaśnięcie bez dodatkowego
zapisu. Host nadal odpowiada za uprawnienia, ponowne dopasowanie kolejki
i sprawdzenie wyniku płatności.

Po odmowie pobrania koordynator próbuje anulować oczekującą wizytę.
Jeśli okno anulowania to uniemożliwia, a wizyta nadal oczekuje w tej samej
rewizji i ma zapisany termin wygaśnięcia, może zwolnić autoryzację.
Miejsce pozostaje zajęte do tego terminu. Przy braku terminu koordynator
zachowuje ścieżkę ręcznego wyjaśnienia. Nie dodaliśmy specjalnego
uprawnienia do omijania zasad anulowania.

[Próby finansowe](./payments-1.6.md) uzupełniają tę tabelę.
