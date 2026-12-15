# Porównanie adapterów Stripe i koordynator zakupu Reserve

Prywatny eksperyment poza listą pakietów workspace. [Wyniki i decyzja](../../../docs/architecture/payment-experiment.md).
W katalogu głównym repozytorium z zainstalowanymi zależnościami Reserve uruchom

```sh
npm run build
npm ci --prefix packages/experiments/payments --ignore-scripts --no-audit --no-fund
npm test --prefix packages/experiments/payments
```

Dla czystego repozytorium najpierw wykonaj `npm ci --prefix packages`.
Sprawdzono na macOS arm64 i Node 26.14.0. Prism wymaga obsługiwanej
platformy natywnej i około 550 MiB miejsca na swój katalog. Użyj dołączonego
pliku blokady zależności. Nie konfiguruj kluczy operatorów.

- [Symulator](./simulator.js) przyjmuje wyłącznie określone operacje.
  Zapisuje skutki przed symulowaną utratą odpowiedzi. Każdy test ma własny
  stan, a rejestr kluczy nie wygasa. Nie symuluje wszystkich błędów Stripe.
- [Adaptery](./adapters.js) uruchamiają kod SDK. Podstawiają transport przez
  `createFetchHttpClient` i wewnętrzny punkt testowy `_intercept` Prism.
  Podmiana Prism obejmuje proces testowy. Po zmianie wersji sprawdź ten
  punkt i format odpowiedzi przed uruchomieniem.
- [Scenariusze](./checkout.test.js) korzystają z zegara i katalogu testowego
  Reserve. Próba tworzenia płatności jest oddzielna. Próby rezerwacji
  zaczynają się z istniejącą płatnością. Funkcja `settle` jest sterownikiem
  testowym dla jednej próby i jednego konta, bez trwałego dziennika.

**Zielony test z napisem DUPLICATE reproduced potwierdza odtworzenie
niepożądanego skutku.** Po aktualizacji biblioteki sprawdź nagłówki
i liczbę skutków przed zmianą oczekiwań. Nie kopiuj celowego ponowienia
operacji z tych testów do aplikacji.

## Trwały koordynator w PostgreSQL

[Koordynator](./coordinator.js) jest prywatnym przykładem dla hosta, który
przechowuje rezerwacje i próby zakupu w jednej bazie. [Testy](./postgres.js)
korzystają z osobnych [procesów Node](./worker.js), natywnego adaptera Reserve
i klienta Stripe podłączonego do symulatora w procesie nadrzędnym.

Po przygotowaniu zależności jak wyżej utwórz pustą, jednorazową bazę
`reserve_contract` na `127.0.0.1`. Zestaw instaluje schematy `reserve_core`
i `reserve_checkout` oraz zapisuje dane w losowych zakresach. Przykład
dla lokalnego portu 5432 z katalogu głównego repozytorium

```sh
RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:5432/reserve_contract npm run test:pg --prefix packages/experiments/payments
```

Nie uruchamiaj testów na bazie aplikacji. Test przerwania procesu wysyła
SIGKILL wyłącznie do własnego procesu potomnego. Domyślne `npm test`
eksperymentu nie uruchamia prób PostgreSQL.

### Kontrakt hosta

- `installCheckout(pool)` tworzy tabele. Host konfiguruje `checkout` dla
  jednego zakresu. Funkcja `reserve(owner, storage)` musi użyć przekazanego
  magazynu transakcyjnego. Przy braku argumentu korzysta z magazynu tego
  samego zakresu. W obu wariantach obowiązują te same uprawnienia i reguły.
- `begin(terms)` przyjmuje zaufane dane serwera dla istniejącej płatności
  i blokady lub oferty. Zapisuje właściciela, identyfikatory, rewizję, kwotę w
  jednostkach najmniejszych, walutę, wersję ceny oraz `retryUntil` w ms UTC.
  Identyczne wywołanie zwraca ten sam UUID. Inna treść dla tej samej
  blokady albo ponowne użycie płatności na tym samym koncie powoduje konflikt.
  W tym wariancie jedna blokada obsługuje jedną próbę przez cały okres jej życia.
- `provider(account, payment)` wybiera konto i istniejącą płatność.
  `read()` musi zwracać wiarygodne powiązanie płatności z zakresem oraz blokadą lub wpisem kolejki.
  W przykładzie dane te pochodzą z metadanych i konfiguracji adaptera.
  `capture(amount,key)`, `cancel(key)` i `refund(amount,key)` wymagają
  idempotencji operatora. Tylko definitywna odmowa może zwrócić `declined`.
  Błąd transportu pozostawia wynik nieznany.
- Host wywołuje `runOne()` z własnego harmonogramu. Jeden przebieg obsługuje
  jeden krok. `idle` oznacza brak dostępnego zadania, `stale` oznacza
  spóźniony wynik. W testach większość opóźnień ustawiono na zero.

### Trwałość i granice

| Faza | Obserwacja lub działanie | Wynik |
| --- | --- | --- |
| `verify` | Sprawdzenie płatności, konwersja blokady | `collect` i rewizja zapisane w transakcji konwersji |
| `collect` | Odczyt wizyty i operatora, ewentualne pobranie | Potwierdzenie dopiero po odczycie pobranej kwoty |
| `compensate` | Odczyt aktualnego stanu po utracie miejsca | Zwolnienie autoryzacji lub pełny zwrot |
| `review` | Niezgodność, wyczerpanie prób lub konflikt zasad | Brak kolejnych automatycznych wywołań |

Każdy przydział zapisuje w historii numer generacji i `started`.
Wpis bez wyniku może oznaczać awarię po wykonaniu operacji. Po upływie
dzierżawy kolejny proces odczytuje stan operatora. Klucze operacji zależą
od UUID i działania, więc przeżywają zmianę procesu. Spóźniony wynik zostaje
w historii z `applied=false`. Samo przejęcie zadania nie zatrzyma żądania
wysłanego wcześniej do operatora.

Parametry prototypu to 30 s dzierżawy, 1 s opóźnienia i limit sześciu
wykonań fazy. Host ustala konserwatywny termin ponowień, z zapasem na
różnicę zegarów i transport. Koordynator sprawdza czas PostgreSQL i wymaga
pokrycia całej dzierżawy przed zapisem finansowym. Produkcyjny adapter
musi dodatkowo ograniczać czas żądania i własne ponowienia.

Przykład dotyczy jednej wizyty. Nie obejmuje inicjowania płatności ani
interfejsu do obsługi ręcznej. Host musi chronić publiczne komendy przed
pominięciem decyzji koordynatora.

### Depozyt i zwroty po potwierdzeniu

Host przekazuje do `begin` wycenę po stronie serwera. Poniżej wizyta kosztuje
200 PLN, klient płaci 50 PLN, a przy późnym anulowaniu odzyskuje 25% wpłaty.
Kwoty są w groszach. Zmienna `terms` zawiera dane zakupu opisane wyżej.

```js
const attempt = await worker.begin({
  ...terms,
  currency: 'PLN',
  policy: { total: 20000, deposit: 5000, version: 'v1', noticeMinutes: 1440, lateRefundBps: 2500 },
})
// Po potwierdzeniu wizyty przez runOne, na żądanie właściciela
await worker.cancelPurchase({ attempt, owner: terms.owner, key: 'cancel-1', retryUntil })
// W osobnym zadaniu harmonogramu
await worker.runRefund()
```

Pominięcie `deposit` oznacza pełną przedpłatę. Jawne `amount` musi odpowiadać
kwocie należnej teraz. Próby bez `policy` zachowują poprzednie zachowanie
i nie udostępniają tych operacji. Po zmianie rewizji wizyty host musi
rozstrzygnąć nowe warunki przed anulowaniem.

Reserve sprawdza prawo do anulowania. Host porównuje czas zdarzenia z początkiem
najwcześniejszego etapu wizyty. Dokładnie na granicy zwraca całą wpłatę.
Poniżej progu stosuje punkty bazowe i zaokrągla zwrot w dół do grosza.
Zapisuje decyzję także dla zera. Niedoszła rezerwacja nadal podlega pełnej
kompensacji niezależnie od polityki.

Przed anulowaniem uprawniony serwer może zlecić
`worker.requestRefund({ attempt, owner, key, amount, retryUntil })`.
Host odpowiada za autoryzację tej komendy i wyłączność nad zlecaniem zwrotów.
Wszystkie wcześniejsze zlecenia pomniejszają kwotę do zwrotu przy anulowaniu.
Po anulowaniu kolejne korekty wymagają osobnego rozstrzygnięcia.

Dla każdego zlecenia ustal osobny termin `retryUntil` w milisekundach Unix,
w granicach gwarancji idempotencji operatora. Zachowaj go przy ponowieniach
z tym samym kluczem. Uruchamiaj `runRefund` cyklicznie. Stan `review` blokuje
dalsze zwroty tej płatności. Po odtworzeniu bazy każda próba z wpisem
w `reserve_checkout.refunds` wymaga ręcznego uzgodnienia, również gdy
operator jeszcze nie wykazuje zwrotu.

### Uzgadnianie zwrotów

Uruchom ponownie `installCheckout(pool)` po zmianie schematu. Adapter dla
zwrotów po potwierdzeniu implementuje `listCredits()` (wszystkie strony)
i `issueCredit(amount, operation)`. Obie metody używają rekordu
`{ id, payment, amount, currency, status, operation? }`. Waluta jest zapisana
wielkimi literami. Przykład Stripe dodaje identyfikator zlecenia do metadanych.
Dostęp do ich edycji musi być zaufany.

Przed wysłaniem zlecenia `runRefund` porównuje wykaz z dziennikiem.
Po utracie odpowiedzi pojedynczy pasujący zwrot z identyfikatorem operacji
może zakończyć zlecenie nawet po wygaśnięciu klucza. Brak dowodu po
wygaśnięciu blokuje zapis. Wykaz i zapis u operatora są osobnymi wywołaniami.
Na czas uzgadniania wstrzymaj inne kanały zlecania zwrotów.

1. Wywołaj `worker.inspectCredits(attempt)` dla potwierdzonego zakupu.
   Wynik zawiera lokalne wpisy oraz `unmatched`. Wartość `null` sygnalizuje
   niespójny lub nierozstrzygnięty wykaz, a pusta lista oznacza brak
   dodatkowych zwrotów. Awaria pobierania przerywa operację.
2. Zweryfikuj dokumentację sprawy. Host musi autoryzować pracownika
   i pobrać jego identyfikator z sesji. Poniższe wywołanie wiąże najstarsze
   nierozliczone zlecenie w stanie `review` z istniejącym zwrotem.

```js
await worker.resolveCredit({
  attempt, credit, providerId: 're_0', amount: 1200,
  reviewer: staff.id, reason: 'Zgłoszenie 42',
})
```

3. Pomiń pole `credit` tylko przy imporcie niezależnego zwrotu przed
   anulowaniem, gdy nie ma otwartych zleceń. Import zmniejsza pozostały
   limit. Decyzja i jej uzasadnienie trafiają do `reserve_checkout.credit_decisions`
   w tej samej transakcji co powiązanie. Ponowne użycie referencji kończy
   się konfliktem. Po utracie odpowiedzi sprawdź zapis przed kolejną decyzją.

Gdy jedno zlecenie rozliczono w kilku częściach, zastąp `providerId`
polem `providerIds: ['re_0', 're_1']`. Podaj identyfikator lokalnego zlecenia
w `credit` i całą jego kwotę w `amount`. Każda referencja musi być unikalna.
Host zapisuje kwoty osobno i przy kolejnych kontrolach porównuje każdą
część. Nie przyjmuje częściowego dopasowania ani ponownego użycia referencji.
Polecenie nie wysyła pieniędzy.

### Ręczne rozliczenie po odtworzeniu

Po [odtworzeniu bazy](#próba-odtworzenia-postgresql) sprawdź wpis
`reserve_checkout.reconciliations`. Poniższe polecenie dotyczy tylko przejścia
z `confirmed` do `review` z powodem `refund_journal`. Pobierz numer generacji
z tego wpisu. Wstrzymaj inne kanały zwrotów i zmiany wizyty do końca kontroli.

```js
await worker.reconcilePurchase({
  attempt, generation, reviewer: staff.id, reason: 'Weryfikacja po awarii 17',
  proof, // aktualne potwierdzenie z niezależnego dziennika hosta
  links: [
    { credit: firstCredit, providerIds: ['re_0', 're_1'] },
    { credit: secondCredit, providerIds: ['re_2'] },
  ],
})
```

Dane `proof` obejmują `attempt`, `scope`, `owner`, `account`, `payment`,
`phase: 'confirmed'`, `approved: true`, `bookingId`, aktualne `status` i
`revision` wizyty oraz wszystkie zlecenia w `credits` jako
`{ id, amount, cancellation }`. Nie odtwarzaj dowodu z samej kopii.
W `links` podaj wyłącznie nierozliczone zlecenia. Każde musi mieć pełne
pokrycie w aktualnym wykazie operatora. Brak dowodu, zmiana wizyty poza
obsługiwanym anulowaniem lub dodatkowe zwroty pozostawiają blokadę.

Po powodzeniu sprawdź wpis `journal_verified`. Stan zakupu wraca do
`confirmed`. Stan wizyty pozostaje bez zmian, także po anulowaniu.
Koordynator nie ponawia wypłat. Inne powody `review` i dawne rozliczenia
bez referencji wymagają odrębnego wyjaśnienia.

### Zakup z listy oczekujących

Zainstaluj schemat `installWaitlist(pool)`. Przekaż koordynatorowi opcję
`waitlist: { reserve, context }` z konfiguracją kolejki. Użyj w `begin`
dokładnie jednego celu zakupu.

| Cel | Identyfikator i rewizja | Powiązanie w metadanych płatności |
| --- | --- | --- |
| Blokada | `hold` i rewizja blokady | `scope`, `hold` |
| Oferta | `entryId` i rewizja oferty | `scope`, `entryId` |

Host ustala identyfikatory i wycenę po stronie serwera. Wariant kolejki
wykonuje `accept` na istniejącej ofercie. Identyfikator rezerwacji zapisuje
w `booking_id` w tej samej transakcji. Po odmowie, wycofaniu lub wygaśnięciu
oferty koordynator zwalnia autoryzację albo zwraca pobraną kwotę.
Przyjęcie przez inną ścieżkę trafia do `review`. Host powinien zablokować
takie ścieżki dla ofert wymagających płatności.

### Powiadomienia Stripe w trybie testowym

Host przekazuje do [receiveStripeEvent](./inbox.js) niezmienione bajty
żądania, nagłówek podpisu oraz konfigurację przypisaną do punktu odbioru.

```js
await receiveStripeEvent({ pool, account, scope, secret }, rawBody, stripeSignature)
```

Sekret i konto pochodzą z konfiguracji serwera. Dla zdarzeń bez pola
`account` punkt odbioru musi jednoznacznie wskazywać konto. Funkcja
obsługuje wybrane zdarzenia PaymentIntent w trybie testowym. Host może
potwierdzić dostawę po zwróceniu `stored`, `duplicate` lub `ignored`.
Konflikt tożsamości albo błąd zapisu zgłasza wyjątek.

Klucz deduplikacji to para konta i identyfikatora zdarzenia. W bazie
pozostają identyfikatory, typ, czas odbioru i powiązanie z wykonaniem.
Nie zapisujemy treści webhooka ani podpisu. Przydział zadania wiąże
powiadomienia z generacją próby. Przerwanie procesu pozostawia dzierżawę
do odzyskania. Kolejne zdarzenie nie przerywa aktywnej dzierżawy.

Po otrzymaniu zdarzenia host nadal wywołuje `runOne()`. Każdy pracownik
odczytuje aktualny stan płatności. Skrzynka nie otwiera ponownie spraw
zakończonych ani przekazanych do `review`. Wczesne zdarzenia oczekują na
utworzenie próby. Niedopasowane i spóźnione wpisy wymagają monitorowania
i polityki retencji hosta. Przykład nie wystawia publicznej trasy HTTP.

## Próba odtworzenia PostgreSQL

[Scenariusz](./restore.js) uruchamia `pg_dump` i `pg_restore` na dwóch
tymczasowych bazach o losowych nazwach. Użytkownik testowego klastra musi
mieć uprawnienie do tworzenia baz. Skrypt usuwa tylko bazy utworzone przez
własny przebieg. Nie wykonuje połączeń z rzeczywistym operatorem płatności.

Po przygotowaniu zależności i ustawieniu `RESERVE_TEST_PG` jak dla
`test:pg` uruchom z katalogu głównego repozytorium

```sh
npm run test:restore --prefix packages/experiments/payments
```

Domyślnie narzędzia PostgreSQL są pobierane z PATH. Dla bazy w Dockerze
ustaw `RESERVE_PG_CONTAINER` na nazwę lokalnego kontenera PostgreSQL.
Narzędzia w kontenerze użyją portu 5432, chyba że podasz inny
`RESERVE_PG_CONTAINER_PORT`. Adres w `RESERVE_TEST_PG` używa portu hosta.

### Kiedy wolno wznowić zakup

1. Odizoluj bazę docelową. Zatrzymaj poprzednich pracowników i inne procesy
   zapisujące dane wizyt lub płatności. Blokada w tym przykładzie obejmuje
   tylko koordynator zakupów. Nie zatrzymuje poprzedniej instancji aplikacji,
   żądań w drodze ani bezpośrednich wywołań Reserve.
2. Wykonaj spójną kopię schematów `reserve_core`, `reserve_waitlist`,
   `reserve_checkout` oraz pozostałych danych aplikacji. W kopii logicznej
   **zachowaj tabelę aktywacji i pomiń jej wiersz** przez
   `--exclude-table-data=reserve_checkout.activation`. Sprawdzenie nazwy i OID
   bazy jest dodatkowe. Samo nie wykrywa wszystkich sposobów odtworzenia.
   Kopie fizyczne i odtwarzanie do punktu w czasie są poza zakresem próby.
3. Po odtworzeniu sprawdź, że tabela aktywacji jest pusta. W tym stanie
   `begin` zgłasza błąd, a `runOne` zwraca `idle`. Ponowne wywołanie
   `installCheckout` nie aktywuje odtworzonej tabeli. Przy aktualizacji starej
   instalacji z próbami i bez tej tabeli wymagane jest uzgodnienie.
4. Przekaż do [reconcileCheckout(pool, loadSnapshot)](./recovery.js) funkcję
   pobierającą kompletny wykaz płatności dla wszystkich zakresów tej instalacji.
   Trzeba uwzględnić także operacje powstałe po kopii. Dla każdej płatności
   wymagane są pełna lista zwrotów, ich identyfikatory, kwoty w jednostkach
   najmniejszych, waluty zapisane wielkimi literami oraz stany. Host dostarcza
   osobny wykaz decyzji o wznowieniu z niezależnego źródła. Nie wyprowadzaj
   zgody z odtworzonego wiersza ani z samego potwierdzenia zapłaty.
5. Odczyty zewnętrzne kończą się przed transakcją. Błąd pobierania,
   niekompletny wykaz, duplikaty lub brak odpowiednika płatności przerywają
   uzgodnienie całej bazy. Ustal brakujące dane i ponów uzgodnienie.
   Wpisy z nierozstrzygniętym stanem finansowym lub bez zgodnej decyzji hosta
   trafiają do `review`. Decyzje, unieważnienie dzierżaw i aktywacja są
   zatwierdzane razem. Sprawdź raport i `reserve_checkout.reconciliations`
   przed uruchomieniem harmonogramu.
6. Przywróć powiadomienia z kopii i poproś operatora o ponowne dostarczenie
   brakujących zdarzeń z aktualnym podpisem. Skrzynka odrzuca duplikaty.
   Nie rekonstruuje utraconych powiadomień na podstawie samego salda.

To prototyp małej instalacji. Wczytuje wykaz do pamięci i blokuje wszystkie
próby na czas lokalnego zapisu. Test symuluje wykaz operatora i osobny
dziennik decyzji hosta w pamięci. Przed wdrożeniem potrzebne są trwałe,
niezależne źródło decyzji, obsługa pobierania wszystkich stron wyników
operatora i procedura wyłączenia starej instancji.
