# Reserve 1.6 — porównanie integracji płatniczych

15 grudnia 2026 r. Reserve 1.5.0 (`383c125`), macOS arm64, Node 26.14.0,
npm 12.2.3. [Kod i instrukcja odtworzenia](../../packages/experiments/payments/README.md).

## Decyzja dla pierwszej integracji

Wybrać oficjalny SDK Stripe jako punkt odniesienia w aplikacji przykładowej.
Zachować publiczne komendy Reserve niezależne od dostawcy. Host posiadający
już usługę płatniczą może podłączyć ją bez Stripe. Nie rozpoczynać osobnego
projektu Payments. Rozważyć wydzielenie koordynatora po sprawdzeniu drugiej
integracji i trwałego odzyskiwania.

PayFanout warto ponownie ocenić, gdy wymagany będzie drugi operator.
Dla bieżącego przypadku dodaje kolejną wersję SDK i ogranicza jawny wybór
metod w Polsce. Wstrzymać wybór Prism dla Stripe do czasu wykazania, jak
przekazać stabilny klucz operatorowi i odczytać wynik po awarii.

## Co faktycznie uruchomiliśmy

Trzy rzeczywiste biblioteki wywoływały lokalny symulator HTTP Stripe.
Każdy scenariusz rezerwacji używał prawdziwego silnika z pamięciowym
adapterem Reserve. Zależności i [lockfile](../../packages/experiments/payments/package-lock.json)
są prywatne dla eksperymentu. Audyt npm tego katalogu zwrócił 0 znanych
podatności w dniu próby. To ograniczona kontrola zależności.

| Obserwacja | Stripe 23.3.0 | PayFanout Stripe 3.0.2, core 4.5.0 i Stripe 22.6.2 | Prism 0.8.0, konektor Stripe |
| --- | --- | --- | --- |
| Klucz HTTP przy utworzeniu, pobraniu, zwolnieniu i zwrocie | Obecny | Obecny | Brak w testowanych żądaniach |
| Liczba obiektów po utracie odpowiedzi na utworzenie i powtórzeniu | 1 | 1 | 2 |
| Zwrot 10 PLN po utracie odpowiedzi i powtórzeniu | 10 PLN | 10 PLN | 20 PLN |
| Dwóch klientów SDK z tym samym kluczem zwrotu 10 PLN | 10 PLN | 10 PLN | 20 PLN |
| Odczyt po utracie odpowiedzi na pobranie | Jedno pobranie | Jedno pobranie | Jedno pobranie |
| Podpis poprawny i zmodyfikowana treść | Rozróżnione | Rozróżnione | Rozróżnione przez `sourceVerified` |
| Jawny wybór `blik` i `p24` | Parametry wysłane | Odrzucone przed HTTP | Nie badano |

**50 testów** obejmuje po 16 dla każdej biblioteki i dwa porównania metod.
Dziesięć kolejnych przebiegów dało te same wyniki. Trzy scenariusze Prism
celowo wymagają odtworzenia duplikatu. Dwa testy metod wymagają odtworzenia
odmowy PayFanout. Przeszły też 23 testy Reserve z plików `architecture`,
`checkout`, `execution` i `boundaries` w katalogu kontraktów.

### Co oznacza wynik zwrotu

Na pobranej kwocie 5000 groszy symulator wykonuje zwrot 1000 groszy,
po czym gubi odpowiedź. Ponowienie ma ten sam identyfikator biznesowy.
Symulator odtwarza poprzedni wynik wyłącznie dla tego samego nagłówka
`Idempotency-Key` i parametrów. Bez nagłówka drugi zwrot mieści się
w pozostałym saldzie. Pełny zwrot zamaskowałby tę różnicę.

Prism otrzymał `merchantRequestId` i `merchantRefundId`. W żądaniu
odnaleźliśmy identyfikator zwrotu w metadanych. Nie zaobserwowaliśmy
nagłówka idempotencji. Podobnie zachował się `tokenAuthorize` z
`merchantTransactionId`. To wynik inspekcji żądań i modelu lokalnego.
Nie dowodzi wystąpienia podwójnego obciążenia w Stripe. Zasady operatora
opisują [idempotencję API](https://docs.stripe.com/api/idempotent_requests)
oraz [zwroty częściowe](https://docs.stripe.com/api/refunds/create).

### Różnice interfejsów

- Stripe i PayFanout tworzą sesję bez potwierdzenia karty. Prism wykonuje
  `tokenAuthorize` z fikcyjnym tokenem i `confirm=true`. Porównanie dotyczy
  kluczy i liczby utworzonych obiektów. Próba nie obejmuje autoryzacji 3DS.
- W Prism dla żądania 5000 groszy (50 PLN)
  i odpowiedzi 5011 eurocentów pole `amount` powtarzało żądanie.
  Użyliśmy `authorizedMoney` i `capturedMoney`. Dla 5000 groszy autoryzacji
  i 4000 dostępnych do pobrania odczytaliśmy `amount_capturable` z
  `typedConnectorResponse`. Ten fragment zależy od formatu Stripe.
- [PayFanout](https://unpkg.com/@payfanout/adapter-stripe-server@3.0.2/src/adapter.ts)
  przyjmuje wstrzyknięty klient SDK. W testach obu ścieżek Stripe wyłączono
  automatyczne ponowienia SDK, aby widzieć każde żądanie. Odmowa jawnego
  wyboru BLIK i P24 dotyczy mapowania adaptera. Przesłanie parametrów
  bezpośrednio przez SDK nie potwierdza dostępności metod na danym koncie.
- Pakiet Prism korzysta z FFI. Manifest npm podaje Apache-2.0, odznaka
  README w archiwum wskazuje MIT. Przed dystrybucją sprawdzić licencje
  dołączonych bibliotek natywnych.

## Wnioski dla Reserve

Zachowanie 1.5 wystarczyło do odtworzenia wyniku konwersji po terminie
i do równoczesnego wywołania tej samej komendy. Przy nowym właścicielu
terminu host zwalniał autoryzację albo zwracał całą wpłatę. Po utracie
odpowiedzi na pobranie host odczytywał stan, następnie potwierdzał wizytę
lub zwracał wpłatę po anulowaniu. Przy błędnej kwocie, walucie, niepełnym
pobraniu, niewystarczającej kwocie dostępnej lub płatności w toku test
zatrzymywał konwersję.

Wyniki nie uzasadniają dodania stanu finansowego do rdzenia. Próby
współbieżności dotyczą pojedynczej komendy lub wywołania dwóch klientów
SDK w jednym procesie. Deduplikacja zdarzeń używa zbioru w pamięci.
Nie testowaliśmy awarii procesu, PostgreSQL, listy oczekujących, odtwarzania
kopii, kont operatora ani rzeczywistych metod płatności.

Przed wdrożeniem sprawdzić [trwały dziennik i uprawnienia](./external-workflows.md)
na dwóch procesach z PostgreSQL, a następnie [scenariusze zakupu](./payments-1.6.md)
w środowisku testowym operatora. Uwzględnić wygasły klucz, anulowanie
między odczytem i potwierdzeniem, przyjęcie oferty z kolejki oraz osobne
konta sprzedawców. Po niepewnym wyniku nie powtarzać operacji poza zakresem
gwarancji operatora.

## Drugi etap — trwały koordynator

Po porównaniu bibliotek powstał [prototyp PostgreSQL](../../packages/experiments/payments/README.md#trwały-koordynator-w-postgresql).
Działa po stronie hosta. Wykorzystuje istniejące `withPostgresTransaction`
i `storage(scope)` Reserve 1.5.0. Zapis wizyty, potwierdzenia komendy,
zdarzenia i następnej fazy zakupu następuje w jednej transakcji. Wywołania
operatora odbywają się poza nią. Ten wariant wymaga wspólnej bazy.

W PostgreSQL 16.16 przeszło 16 scenariuszy w czterech przebiegach.
Dodatkowo przeszły 33 testy z zestawów `postgres`, `postgres-transaction`,
`checkout` i `execution` oraz 50 wcześniejszych prób porównawczych.

| Próba | Obserwacja |
| --- | --- |
| 16 równoległych zgłoszeń | Jeden UUID, konflikt przy zmianie warunków lub powtórnym powiązaniu płatności |
| SIGKILL po pobraniu przed odbiorem odpowiedzi | Po naturalnym wygaśnięciu dzierżawy nowy proces potwierdził wizytę bez drugiego pobrania |
| Spóźniony wynik po wymuszonym przejęciu | Historia zawiera wynik, stan potwierdzonej wizyty pozostał bez zmian |
| Błąd po konwersji przed zapisem fazy | Wycofano konwersję, zdarzenie i wynik komendy, kolejna próba zakończyła konwersję |
| Anulowanie po niepewnym pobraniu i utrata odpowiedzi na zwrot | Dwa żądania z tym samym kluczem, jeden zwrot w symulatorze |
| Wyścig anulowania z potwierdzeniem | Konflikt rewizji, ponowny odczyt i zwrot |
| Odmowa pobrania przy zakazie anulowania | `review` z powodem `notice_required`, wizyta pozostała `pending` |

Bez terminu ważności host musi monitorować `review` i rozwiązywać konflikty.
Testy używały prawdziwych procesów roboczych i PostgreSQL. Operator pozostał
symulowany. Nie testowano awarii samej bazy ani procesów na różnych maszynach.

## Trzeci etap — wygasanie oczekujących rezerwacji

[Limit potwierdzenia](./external-workflows.md#decyzja-dla-16) pozwolił
rozwiązać konflikt z oknem anulowania w testach PostgreSQL. Przy odmowie
pobrania i limicie 120 sekund koordynator zwolnił autoryzację. Do ostatniej
milisekundy miejsce było zajęte. W chwili wygaśnięcia nowy właściciel
uzyskał blokadę, a poprzedniej wizyty nie dało się już potwierdzić.

W drugiej próbie po utracie odpowiedzi na pobranie termin wygasł i trafił
do kolejnej osoby. Nowy proces uzgodnił stan z symulatorem i zlecił jeden
zwrot. Osobny test kolejki sprawdza ponowne dopasowanie po wygaśnięciu
przyjętej oferty. Połączenie płatności z komendą `accept` sprawdziliśmy w czwartym etapie.

## Czwarty etap — zakup z listy oczekujących i webhooki

[Koordynator](../../packages/experiments/payments/coordinator.js) zapisuje
`entryId` i rewizję oferty. Po zweryfikowaniu płatności używa
[waitlistOwnerInTransaction](../../packages/waitlist/README.md#accept-an-offer-in-the-host-transaction).
Identyfikator wizyty pochodzi z wyniku `accept`. Wspólna transakcja obejmuje
przyjęcie oferty, konwersję istniejącej blokady, wyniki komend, zdarzenia
i zapis następnej fazy. Kod operatora pozostaje w aplikacji hosta.

[Skrzynka Stripe](../../packages/experiments/payments/inbox.js) przyjmuje
podpisane zdarzenia testowe PaymentIntent. Zadanie uzgadnia stan u operatora
po przejęciu dzierżawy. Samo otrzymanie powiadomienia nie zmienia rezerwacji.

| Scenariusz | Zaobserwowany wynik |
| --- | --- |
| Dwóch pracowników przyjmuje opłacaną ofertę | Jedna wizyta, jedno pobranie i jedno zdarzenie przyjęcia |
| Błąd hosta po przyjęciu przed zatwierdzeniem | Wpis nadal oferowany, brak zdarzenia przyjęcia, możliwe ponowienie |
| Wycofanie zgłoszenia lub oferta wygasła | Zwolnienie autoryzacji lub zwrot bez naruszania oferty następnej osoby |
| Przyjęcie przez niezależną ścieżkę | Ręczne wyjaśnienie bez automatycznego zwrotu |
| 16 dostaw tego samego zdarzenia | Jeden zapis i 15 duplikatów |
| Zdarzenie przed zakupem lub podczas dzierżawy | Następne przejęcie wiąże zapis z właściwą próbą |
| Stary komunikat po potwierdzeniu | Brak cofnięcia stanu lub kolejnego pobrania |

Łączny przebieg z PostgreSQL objął 351 testów repozytorium i 29 prób
koordynatora. Osobno przeszło 19 testów Payload 3 na SQLite i 50 prób
porównawczych bibliotek. Testowano symulator i podpisane lokalnie komunikaty.
Pozostają rzeczywista dostawa HTTP, uzgodnienie po odtworzeniu kopii,
retencja skrzynki i testy w środowisku testowym operatora.

## Piąty etap — odtworzenie po pobraniu środków

W [próbie odtworzenia](../../packages/experiments/payments/restore.js)
wykonaliśmy logiczną kopię PostgreSQL 16.16 i przywróciliśmy ją w osobnej
bazie. Między wykonaniem kopii a jej przywróceniem symulator obsłużył
pobrania, zwroty i zwolnienia autoryzacji. Dla opłaconej oferty oraz prób
ze zwrotami usunęliśmy z symulatora zapamiętane wyniki kluczy operacji.
Kontrolowaliśmy liczbę wysłanych żądań zapisu, aby odróżnić odzyskanie
stanu od powtórzenia zlecenia.

[Uzgodnienie](../../packages/experiments/payments/recovery.js) porównuje
próby ze stanem płatności, historią zwrotów i niezależną decyzją aplikacji.
Wykaz obejmuje wszystkie zakresy odtwarzanej instalacji. Dwie równoległe
próby uzgodnienia dały jedną aktywację i jeden zapis decyzji na zakup.

| Przypadek | Wynik |
| --- | --- |
| Niedostępny operator, niekompletna lista zwrotów lub płatność bez odpowiednika | Baza pozostaje zablokowana dla zakupów, brak częściowego zapisu decyzji |
| Opłacona oferta z kolejki i wygasły termin ponowień | Potwierdzono istniejącą wizytę bez ponownego pobrania |
| Zwrot całej wpłaty po wykonaniu kopii | Odtworzono identyfikator i kwotę zwrotu bez kolejnego zlecenia |
| Zwrot częściowy, zmieniona waluta, niezgodna rewizja albo cofnięta zgoda | Ręczne wyjaśnienie bez obciążenia |
| Autoryzacja po terminie ponowień | Brak pobrania, ręczne wyjaśnienie |
| Aktualna autoryzacja z decyzją hosta | Jedno pobranie z oryginalnym kluczem i potwierdzenie |
| Webhook sprzed kopii i ponowna dostawa po odtworzeniu | Rozpoznano duplikat, przyjęto brakujące zdarzenie z nowym podpisem |

W trzech kolejnych przebiegach przeszły wszystkie kontrole (po siedem
podtestów i test nadrzędny). Osobno przeszło 29 testów koordynatora i 50
testów porównawczych. Użyliśmy rzeczywistych narzędzi PostgreSQL, lokalnego
symulatora płatności i symulowanego dziennika decyzji hosta.

[Procedura kopii logicznej](../../packages/experiments/payments/README.md#próba-odtworzenia-postgresql)
wymaga wyłączenia starej instancji i pominięcia danych tabeli aktywacji.
Nie obejmuje automatycznego wykrywania wszystkich rodzajów odtworzeń,
kopii fizycznych ani odzyskiwania historii bez danych zewnętrznych.

## Szósty etap — depozyty i anulowanie po potwierdzeniu

[Polityka](../../packages/experiments/payments/policy.js) i
[dziennik zwrotów](../../packages/experiments/payments/refunds.js) pozostają
w prywatnym przykładzie aplikacji. Zakup utrwala wersję reguły, cenę,
wpłatę, próg i procent zwrotu. Host zapisuje anulowanie i decyzję o zwrocie
w jednej transakcji. Operator otrzymuje zlecenie po jej zatwierdzeniu.

- Dla wpłaty 5000 groszy przyjęto jedno z dwóch równoczesnych żądań po 3000.
  Utrata odpowiedzi nie odnowiła limitu. Ponowienie użyło tego samego klucza.
- Dla wizyty z kolejki późne anulowanie dawało 1250 groszy. Po uwzględnieniu
  oczekującej korekty 500 groszy powstało zlecenie na 750 groszy.
- Porównanie chwilę przed progiem, na granicy i milisekundę po niej objęło
  obie zmiany czasu. Awaria po anulowaniu wycofała też zmianę rezerwacji.
- Po odtworzeniu kopii dziennik zwrotów wymusza ręczne uzgodnienie zakupu.
  Brak zwrotu w wykazie operatora sam nie uprawnia do ponowienia.

Przeszły 53 testy lokalne, 36 testów koordynatora w PostgreSQL oraz 9 kontroli
odtworzenia (w tym test nadrzędny). Operator był symulowany. Przykład zakłada
jednego zleceniodawcę zwrotów. Do integracji produkcyjnej pozostaje powiązanie
referencji zwrotu operatora z wpisem dziennika, uzgadnianie zwrotów z innych
kanałów oraz obsługa ręcznych decyzji. [Przykład użycia](../../packages/experiments/payments/README.md#depozyt-i-zwroty-po-potwierdzeniu).

## Siódmy etap — zwroty wykonane poza aplikacją

[Moduł uzgadniania](../../packages/experiments/payments/credit-audit.js)
porównuje zapisane referencje z pełnym wykazem zwrotów pojedynczej płatności.
Po utracie odpowiedzi rozpoznał zakończoną operację bez drugiego żądania
zapisu, także po usunięciu kluczy idempotencji w symulatorze.

Dwa zewnętrzne zwroty po 1200 groszy pobrane na oddzielnych stronach
zmniejszyły dostępny limit z 5000 do 2600 groszy. Przy dwóch równoczesnych
próbach ręcznego przypisania tej samej referencji zapisano jedną decyzję.
Niepełna historia, inna waluta i brak dowodu po wygaśnięciu klucza
zatrzymały automatyczne rozliczenie.

Przeszły 53 testy lokalne, 41 testów PostgreSQL i 9 kontroli odtworzenia.
Testy używają lokalnego symulatora. [Procedura hosta](../../packages/experiments/payments/README.md#uzgadnianie-zwrotów)
obejmuje potwierdzone zakupy. Pozostaje obsłużyć podział jednego zlecenia
na kilka zwrotów oraz decyzje dotyczące całego zakupu po odtworzeniu bazy.

## Ósmy etap — rozliczenie kilku części i kontrola po odtworzeniu

Zlecenie na 3000 groszy rozliczono dwiema referencjami na 1000 i 2000.
Spośród 16 równoczesnych decyzji zatwierdzono jedną. Po anulowaniu wizyty
pozostało do zwrotu 2000 z 5000 groszy. Przesunięcie jednego grosza między
częściami zostało wykryte mimo zachowania łącznej kwoty.

Po odtworzeniu PostgreSQL dwa zlecenia powiązano z trzema zwrotami.
Brak pokrycia, nieaktualna rewizja, powtórzona referencja i niepełne
przypisanie pozostawiły zakup w stanie `review`. Wymuszony błąd zapisu
decyzji wycofał obie zmiany. Z dwóch równoczesnych prób zakończenia
sprawy powiodła się jedna. Koordynator nie wysłał kolejnego zwrotu.

Przeszło 351 testów repozytorium i 53 lokalne testy eksperymentu.
W trzech kolejnych przebiegach zaliczono po 42 testy PostgreSQL i 10
kontroli odtworzenia wraz z testem nadrzędnym. Operator i niezależny
dziennik decyzji hosta były symulowane.

[Procedura ręczna](../../packages/experiments/payments/README.md#ręczne-rozliczenie-po-odtworzeniu)
dotyczy wcześniejszych zakupów potwierdzonych z dziennikiem zwrotów.
[Rekomendowany zakres 1.6](./payments-1.6.md#rekomendowany-zakres-wydania-po-próbach)
pozostawia rozliczenia po stronie aplikacji.
