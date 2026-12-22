# Jeden silnik dla rezerwacji prostych i złożonych

## Stan wdrożenia w 1.2.0

W [pakietach standalone](../../packages/README.md) wdrożono jeden plan, ocenę całej rezerwacji, osobne konteksty użytkownika i administratora oraz wspólny kontrakt SDK i HTTP. [Adapter PostgreSQL](../../packages/postgres) działa bez Payload. [Test magazynu](../../packages/testing/storage.js) sprawdza te same gwarancje na danych w pamięci, w Payload i w PostgreSQL.

Rozszerzenia obejmują polityki, lokalne dane o zajętości i odbiorców zdarzeń. Aplikacja synchronizuje kalendarze oraz uruchamia proces odczytujący outbox. [Instrukcja integracji i migracji](../../packages/integration.md) opisuje rzeczywiste API. W wydaniu 1.2.0 wtyczka Payload 3 była oddzielną implementacją. [Nowy adapter](../payload.md) współdzieli silnik z Payload 4. Rdzeń ma własny kod TypeScript w `packages/engine/src`. [Test granic pakietów](../../packages/contract/boundaries.test.js) pilnuje niezależności od CMS i głównego projektu.

### Zakres stabilnego API

Wszystkie osiem pakietów `@akariworks` ma wspólny numer wersji. [Zasady aktualizacji](../../packages/integration.md#moving-to-120) opisują zmianę nazw i kolejność aktualizacji serwera oraz SDK. Integracja z Payload 4 pozostaje eksperymentalna ze względu na zależność od sesji w wersji beta.

Wydanie 1.2.0 zachowuje kontrakt RC4. Przy aktualizacji z RC4 wystarczy wymienić pakiety i odświeżyć plik blokady zależności. Zestaw 13 operacji HTTP, format potwierdzeń oraz schemat natywnego PostgreSQL pozostają bez zmian. [Procedura wydania](../../packages/RELEASING.md) opisuje porównanie archiwów i kontrolę zgodności API.

### Koszt przydziału w 1.2.0-rc.4

Natywny adapter PostgreSQL pobiera i blokuje zasoby oraz usługi w jednym zapytaniu. Najpierw blokuje wszystkie wiersze zasobów w kolejności identyfikatorów. Odczyt usług zależy od liczby zablokowanych zasobów. Odrębne zapytanie o zajętość widzi zapisy zatwierdzone w czasie oczekiwania na blokady.

Ranking nadal korzysta z całej lokalnej doby. Do kontroli pojemności silnik przelicza tylko zajętość przecinającą przedział całego planu z buforami. Zmiana osoby korzysta z obliczonych wcześniej etapów. Jeżeli osoba jest także obowiązkowym zasobem, silnik ponownie rozwija plan, aby zachować kolejność i uniknąć podwójnego przydziału. Każda próba przechodzi pełną ocenę.

RC4 zawiera również [poprawkę granicy lokalnej doby](./audit-1.2.md) dla stref z pominiętą północą. [Pomiary](../../packages/benchmarks.md#assignment-under-contention) opisują wpływ wielkości zespołu na opóźnienie.

### Ograniczanie krótkich przerw w 1.2.0-rc.3

Strategia `best-fit` porządkuje kandydatów na podstawie grafiku, czasu decyzji i aktywnych przydziałów odczytanych pod blokadami. Przykładowo przy dwóch osobach i wizytach od 09:00 do 09:30 oraz od 09:30 do 10:00 przydzielenie obu wizyt jednej osobie pozostawia drugą wolną od 09:15 do 09:45.

Silnik sumuje długości przerw przed i po proponowanej wizycie, które są za krótkie na powtórzenie usługi z buforami. Wygrywa mniejsza suma. Przy remisie porównuje dzienne obciążenie. Jeśli nowa wizyta przylega do istniejącej, silnik odejmuje od wyniku długość jednej wizyty z buforami. Przy kolejnym remisie preferuje przylegającą wizytę, potem kolejność z definicji.

Pełna ocena planu pozostaje obowiązkowa. Dla usługi całodniowej, bufora lub wizyty przekraczających granicę lokalnego dnia albo kandydata z pojemnością powyżej jednego silnik stosuje `least-loaded` dla całej grupy. [Próba porównawcza](../../packages/benchmarks.md#assignment-and-short-gaps) pozwala sprawdzić wpływ strategii na liczbę odmów i rozkład pracy.

### Przydział wykonawcy w 1.2.0-rc.2

Definicja oferty określa strategię przydziału dla etapu `anyOf`. Klient może podać jego klucz w `autoAssign` podczas tworzenia rezerwacji lub blokady. Wybiera wtedy dowolną uprawnioną osobę z całego etapu oferty. Bez tego pola silnik zachowuje wskazaną osobę. Klinika pokazuje nazwisko lekarza i zachowuje ten wybór.

Silnik blokuje kandydatów i pozostałe zasoby przed odczytem obciążenia. Strategia `round-robin` wyznacza początek kolejki z liczby aktywnych przydziałów w lokalnym dniu rozpoczęcia etapu. Strategia `least-loaded` porównuje zajęty czas w tym dniu pomnożony przez liczbę jednostek. Uwzględnia bufory oraz aktywne blokady. Dane pochodzą z istniejących przydziałów w danym zakresie. Nie ma osobnego licznika. Większa pula zwiększa ryzyko oczekiwania na blokady.

Dla każdej próby obowiązuje pełna ocena planu. Godziny, pozostałe etapy i obowiązkowe zasoby pozostają bez zmian. Ponowienie tej samej komendy odtwarza potwierdzenie. Zamiana blokady w rezerwację zachowuje przydział. [Testy przydziału](../../packages/contract/assignment.test.js) sprawdzają także anulowanie, wygaśnięcie blokady i granice lokalnego dnia.

### Wybór terminów w 1.2.0-rc.1

Klinika wywołuje `findPlans` z opcją `projection: 'starts'`. Limit dotyczy wtedy różnych chwil rozpoczęcia. Planer zachowuje pierwszy dopuszczalny plan na daną chwilę. Jeśli reguła odrzuci pierwszy zespół, planer sprawdza następne kombinacje. Dwie identyczne godziny lokalne przy zmianie czasu mogą oznaczać dwa terminy. Domyślna projekcja `plans` nadal zwraca różne warianty obsady.

Przed wyznaczeniem godzin planer sprawdza dostęp zasobów do usługi, ich aktywność i pojemność. Opcjonalna reguła `allowsSelection` może wykluczyć zespół niezależnie od terminu. Reguła `allows` ocenia cały plan. Silnik ponawia obie kontrole przy zapisie pod blokadą. Wstępny filtr ogranicza liczbę kombinacji po odczycie danych. Nie zmniejsza zakresu danych pobieranych z bazy.

Po [audycie](./audit-1.0.md) wprowadzono instalację przez `npm ci` z wersjonowanym plikiem blokady. Pełna kontrola deklaracji TypeScript obejmuje aplikację korzystającą z natywnego PostgreSQL i SDK. Tylko osobny przykład integracji z Payload pomija sprawdzanie typów bibliotek. [Test odtworzenia](../../packages/contract/restore.js) sprawdza spójną kopię schematów `reserve_core` i `clinic` w oddzielnej bazie, w tym dostęp do wizyty, potwierdzenia i kolejność dostaw. Przed wdrożeniem nadal trzeba przećwiczyć przywrócenie całej aplikacji wraz z uprawnieniami.

### Zapis zajętości w 1.1.0

[Natywny adapter](../../packages/postgres/index.js) zapisuje rezerwację i jej przydziały jedną instrukcją SQL. Operacje na przydziałach odwołują się do wiersza zwróconego przez `RETURNING`. Konflikt rewizji nie zwraca wiersza i nie usuwa zajętości. Wspólny obraz danych w PostgreSQL pozwala usunąć poprzednie przydziały bez naruszania nowych. Blokady, zapis potwierdzenia i kolejka zdarzeń pozostają w tej samej transakcji.

### Klinika z PostgreSQL

Klinika jest przykładową aplikacją samodzielnego silnika. [Pierwsza wersja](https://github.com/akariworks-dev/reserve/commit/ac228f55625cfe2cec72e0664f12ab9c63c38c33) powstała w 0.7.0. [RC2](https://github.com/akariworks-dev/reserve/commit/7f71719ce2a696e1e9305637183dfcae3c3329ac) dodało PostgreSQL. Od 1.1.0 zmiana terminu przenosi konsultację razem z badaniem. Oferta zawiera po stronie serwera numer rewizji wizyty. Po zmianie terminu starszy formularz anulowania traci ważność. [Kontrola gotowości i metryki](../../packages/README.md#monitor-the-clinic) działają na oddzielnym porcie lokalnym.

[Przykładowa aplikacja](../../packages/README.md#clinic-with-postgresql) zapisuje wizytę i zamówienie kliniki w jednej transakcji. Powtórzenie zakupu po anulowaniu zwraca pierwotne potwierdzenie. Warunek na numer rewizji chroni zamówienie przed zmianą statusu na wcześniejszy. Sesja identyfikuje użytkownika przez skrót losowego identyfikatora z ciasteczka. Sesja wygasa po 30 minutach.

W opcjonalnym [panelu pacjenta przez HTTPS](../../packages/README.md#patient-portal-over-https) klucz testowego konta pozwala ponownie uzyskać dostęp do jego wizyt. Logowanie tworzy nową sesję, a wylogowanie usuwa ją z bazy. Identyfikator konta trafia do silnika jako stały właściciel rezerwacji. Panel nie przejmuje wizyt gościa. Używamy wyłącznie danych demonstracyjnych.

[Diagnostyka](../../packages/examples/clinic/postgres.js) rozróżnia sukces pojedynczej operacji silnika i wynik zapisu całej transakcji aplikacji. Pokazuje również stan puli połączeń oraz zaległości kolejki. Odbiorca zapisuje lokalnie `deliveryId`, dzięki czemu po utracie odpowiedzi ponowienie nie tworzy drugiego wpisu. [Próba odtworzenia](../../packages/contract/clinic-recovery.js) weryfikuje to po uruchomieniu serwera HTTP na przywróconej bazie. [Test obciążenia](../../packages/benchmarks.md#clinic-http-and-postgresql) przechodzi przez formularze kliniki, zapis, anulowanie i dostarczanie zdarzeń.

### Odzyskiwanie po awarii

Natywny adapter PostgreSQL usuwa z puli uszkodzone połączenie. Jeśli wycofanie transakcji również się nie powiedzie, aplikacja otrzyma pierwotny błąd. [Testy z niezależnymi sesjami](../../packages/contract/postgres-faults.ts) sprawdzają zerwanie połączenia, utratę odpowiedzi po zatwierdzeniu, zakleszczenie i przerwanie zapisu potwierdzenia dostawy. Aplikacja odpowiada za [bezpieczne ponawianie operacji](../../packages/integration.md#moving-to-0190). [Test obciążeniowy](../../packages/benchmarks.md#sustained-http-writes) mierzy opóźnienia i sprawdza stan bazy po anulowaniu rezerwacji.

### Walidacja przed uruchomieniem

`createReserveFactory` sprawdza reguły, łączy ograniczenia wtyczek i przygotowuje odbiorców zdarzeń przed powiązaniem z magazynem. Literówka w nazwie reguły zwraca `ConfigurationError` ze ścieżką pola. Planer korzysta z gotowego grafu wybranej wersji oferty. Odrębnie przetwarza filtry przesłane przez klienta.

Administrator może wywołać [`catalog.check(patch)`](../../packages/integration.md#check-the-catalog). Kontrola łączy przekazane wpisy z bieżącym katalogiem i uwzględnia obowiązkowe pule. Brak usługi lub zasobu oraz sprzeczne limity czasu wymagają korekty. Ostrzeżenie o przekroczeniu 132 zasobów wskazuje ofertę, dla której klient powinien zawęzić wybór. Wynik kontroli nie zastępuje walidacji pod blokadami przy zapisie.

### Definicja oferty

[BookingDefinition](../../packages/engine/src/definitions.ts) określa obowiązkowe usługi, dozwolone zestawy zasobów, kolejność i odstępy, maksymalny czas oraz wymagane kalendarze. Aplikacja rejestruje wersje w `createReserve({ storage, definitions })` i wybiera dozwolone `offering` w zweryfikowanym kontekście żądania. Gdy włączono definicje, pominięcie oferty kończy się odmową. [Przykład kliniki](../../packages/examples/clinic/server.js) definiuje konsultację z USG w jednym miejscu.

- [Planer](../../packages/engine/src/planner.ts) pobiera dane raz dla całego zakresu, a terminy generuje partiami dla kolejnych dni. Każdy etap zachowuje sprawdzone terminy na czas zapytania. Po zmianie wcześniejszego wyboru wyszukiwanie binarne wskazuje początek kolejnego okna. Po osiągnięciu limitu ofert planer kończy pracę. Wyczerpanie budżetu przed zakończeniem wyszukiwania nadal zwraca `narrow_range`.
- Gdy dla danego etapu nie ma ani jednego kandydata w dozwolonym przedziale, planer wraca do etapu wyznaczającego ten przedział. Przykładowo, jeśli badanie musi zacząć się tuż po konsultacji, brak wolnego laboratorium wymaga zmiany godziny konsultacji. Zmiana pracownika równoległego etapu nie pomoże. Konflikt pojemności po połączeniu etapów lub odmowa reguły wymaga dalszego sprawdzania alternatyw.
- [Liczniki zapytania](../../packages/engine/src/queryWork.ts) są lokalne dla wywołania. Obserwator dostaje zamrożone podsumowanie, także po przekroczeniu budżetu. [Opis metryk](../../packages/integration.md#measure-query-work) wyjaśnia, jak odróżnić koszt generowania terminów od kosztu łączenia etapów.
- `findPlans({ range })` korzysta z definicji. Dodatkowe preferencje klienta mogą ograniczyć wyniki. [Wspólne reguły](../../packages/engine/src/requirements.ts) ustalają granice czasowe dla planera i walidacji. Pełny plan jest sprawdzany również przy zapisie bez wcześniejszego wyszukiwania.
- Dla nowej sprzedaży obowiązuje najwyższa zarejestrowana wersja. `plan.definition` zawiera ID i wersję. Przesłanie starej oferty zwraca `definition_changed`. Przy ponowieniu sprawdzamy pierwotną intencję przed wybraniem bieżącej wersji.
- Powiązanie pozycji z ID etapów klienta trafia do `Claim.bindings`. Konwersja i przeniesienie odtwarzają wersję z zapisanego planu. Brak wersji historycznej blokuje te operacje. Anulowanie i zwolnienie blokady wymagają właściwego ID oferty, działają bez jej starej wersji i bez kalendarzy.
- [Dane decyzji](../../packages/engine/src/facts.ts) obejmują jeden czas po odczytach, kontrolę zakresu i świeżości wymaganych kalendarzy oraz opcjonalny [limit właściciela](../../packages/engine/src/quota.ts). Kontrola wyprzedzenia przeniesienia używa tego czasu również przy wyszukiwaniu z wykluczeniem.
- Blokada wygasa w pierwszej niedozwolonej milisekundzie według TTL, początku wizyty i dostępnych terminów granicznych polityk. Dla usługi o 09:00 i minimalnego wyprzedzenia 60 minut zakup można zakończyć jeszcze o 08:00:00.000, a blokada wygasa najpóźniej o 08:00:00.001. Nadal możliwa jest odmowa po zmianie katalogu, uprawnień lub danych zewnętrznych.

[Przykłady konfiguracji](../../packages/integration.md#define-an-offering-on-the-server) i [migracja 0.8.0](../../packages/integration.md#moving-to-080) obejmują również zmianę schematu oraz kontraktu adapterów.

## Decyzja

[Samodzielny silnik](../../packages/engine) działa jako biblioteka osadzona w aplikacji. Jego odpowiedzialność kończy się na **rozstrzygnięciu i atomowym zapisaniu prawa do zajęcia zasobów w czasie**. Aplikacja odpowiada za to, komu sprzedaje usługę, ile pobiera pieniędzy i jak komunikuje się z klientem.

Planowanie, dostępność, cykl życia i katalog mają osobne moduły i wspólną granicę transakcji. Dzięki temu aplikacja może zapisać zamówienie, zgodę i rezerwację w jednej transakcji. Umożliwiają to [adapter Payload](../../packages/payload/src/storage.ts) i [natywny adapter PostgreSQL](../../packages/postgres/index.js). Osobna usługa sieciowa wymagałaby protokołu obsługi częściowych niepowodzeń. Warto do niej wrócić, gdy kilka niezależnych aplikacji będzie sprzedawać tę samą pulę miejsc i żadna nie będzie właścicielem wspólnej bazy.

## Przykład, który wyznacza granicę API

Dwie osoby prowadzą zajęcia o 09:00. Każda usługa wymaga jednej sali. Jest tylko jedna wolna sala.

| Zamiar klienta | Model | Zapotrzebowanie na salę | Wynik |
| --- | --- | ---: | --- |
| Wspólne zajęcia z dwiema osobami | Jeden etap z dwoma prowadzącymi | 1 | Można zająć termin |
| Dwie równoległe wizyty | Dwa etapy, każdy z własnym prowadzącym | 2 | Brak miejsca |

Pojedyncze wywołania `availability.check` mogą wskazać dostępność obu prowadzących. Dlatego `availability.evaluate({ plan })` ocenia równocześnie zapotrzebowanie wszystkich etapów. [Test kontraktowy](../../packages/contract/architecture.test.js) sprawdza, że ocena i zapis odrzucają dwie niezależne wizyty z przyczyną `slot_taken`, a wspólne zajęcia można zablokować i zamienić w rezerwację.

## Model domenowy

| Pojęcie | Co oznacza | Kto podejmuje decyzję |
| --- | --- | --- |
| `BookingPlan` | Wybrane usługi, etapy, zasoby, liczby osób i terminy | Klient proponuje, serwer sprawdza poprawność |
| `Allocation` | Jednostki konkretnego zasobu w przedziale z buforami, z odniesieniem do etapu | Planer wylicza z katalogu i planu |
| `Claim` | Trwałe zajęcie zasobów z właścicielem, planem, alokacjami, stanem, terminem wygaśnięcia i rewizją | Moduł cyklu życia ustala dopuszczalne zmiany |
| `Receipt` | Oryginalny wynik konkretnej komendy | Warstwa transakcyjna przechowuje go do ponowień |

[Kontrakt](../../packages/contracts/index.ts) definiuje jeden format `plan.steps`. Każdy etap ma obowiązkowe ID. Dwa identyczne terminy nie dają podstaw do scalenia etapów. Wymaganą salę doliczamy raz na etap.

```ts
const visit = { serviceId: 'visit', startTime: '2032-01-05T09:00:00Z' }
const team = {
  steps: [{ ...visit, id: 'consultation', resourceIds: ['anna', 'jan'] }],
}
const parallel = {
  steps: [
    { ...visit, id: 'first', resourceIds: ['anna'] },
    { ...visit, id: 'second', resourceIds: ['jan'] },
  ],
}
```

W obu przypadkach klient wskazuje tylko prowadzących. Katalog określa obowiązkową salę, a silnik jej zużycie. Przedziały zajętości są lewostronnie domknięte `[od, do)`. Daty wyszukiwania liczymy w strefie placówki, a momenty zajęcia zasobu porównujemy na osi UTC.

Zapisujemy zarówno wybór klienta, jak i wynik obliczeń. Po zmianie bufora w katalogu istniejąca wizyta zachowuje zajęty przedział. Przy przeniesieniu odtwarzamy wybór klienta, ponownie sprawdzamy reguły i wykrywamy zmianę wymagań. Nie zgadujemy, którą salę wskazał klient, na podstawie listy zasobów doliczonych przez planer.

Blokada czasowa (hold) i rezerwacja to dwa etapy życia tego samego zajęcia. Konwersja zachowuje ID i zwiększa rewizję. Nie powstaje luka, w której ktoś inny może przejąć salę. Wygaśnięcie wynika z porównania czasu z `expiresAt`, także gdy proces sprzątający nie działa. Płatność, faktura i obecność klienta mają własne stany w aplikacji.

## Granice modułów

| Moduł | Odpowiada za | Granica |
| --- | --- | --- |
| [Katalog](../../packages/engine/src/admin.ts) | Usługi, pule, grafiki, rewizje, skutki zmniejszenia pojemności | Zmiana katalogu korzysta z tych samych blokad co rezerwacja |
| [Planowanie](../../packages/engine/src/plan.ts) | Rozwinięcie etapów, czas trwania, bufory i wymagane zasoby | Czyste funkcje przyjmujące plan i dane z katalogu |
| [Odczyt danych](../../packages/engine/src/facts.ts) | Pobranie zajętości i sprawdzenie świeżości kalendarzy | Ustala czas decyzji po odczycie bazy. Korzysta z lokalnej kopii danych zewnętrznych |
| [Ocena](../../packages/engine/src/decision.ts) | Godziny, siatka startów, jednostki, pojemność, konflikty wewnątrz planu i reguły hosta | Przyjmuje dane i jawny czas decyzji, zwraca wynik z przyczyną |
| [Dostępność](../../packages/engine/src/search.ts) | Generowanie ofert i podsumowań, ocena konkretnego planu | Wyszukiwanie korzysta z odczytów zbiorczych. [Ocena planu](../../packages/engine/src/planning.ts) jest wspólna dla odczytu i zapisu |
| [Cykl życia](../../packages/engine/src/lifecycle.ts) | Dozwolone przejścia, wygaśnięcie, przeniesienie, anulowanie | Rozstrzyga zmianę stanu na podstawie poprzedniego zajęcia i proponowanego planu |
| [Komendy](../../packages/engine/src/commands.ts) | Blokady, ponowienia, rewizje, potwierdzenia i outbox | Zatwierdzają wszystkie skutki zapisu w jednej transakcji |

Osobne paczki uzasadnia inny odbiorca albo środowisko uruchomienia.

- **`@akariworks/reserve-contracts`** udostępnia typy TypeScript, błędy, normalizację planu i listę operacji. SDK i adapter HTTP korzystają z tych samych ścieżek i list dozwolonych pól. Silnik sprawdza reguły biznesowe.
- **`@akariworks/reserve`** udostępnia API serwera. Osobne punkty eksportu `/storage` i `/admin` służą twórcom adapterów i administratorom.
- **`@akariworks/reserve-payload`** odpowiada za kolekcje, powiązanie żądania z transakcją, zapytania, blokady konkretnej bazy i HTTP.
- **`@akariworks/reserve-postgres`** obsługuje zapytania, transakcje i blokady przez `pg`. Schemat `reserve_core` instaluje się jawnie podczas przygotowania bazy.
- **`@akariworks/reserve-sdk`** zależy od kontraktów i Fetch. Przeglądarka dostaje widok rezerwacji i przyczynę odmowy. Szczegóły blokad, wewnętrznych pul i cudzego kalendarza zostają po stronie serwera.
- **`@akariworks/reserve-testing`** zawiera magazyn w pamięci oraz zestaw testów dla autorów adapterów.

## Trzy interfejsy dla różnych odbiorców

### Klient i aplikacja serwerowa

Przykład rezerwacji wspólnych zajęć. Klucze operacji generuje i zachowuje aplikacja na czas ponowień.

```ts
const [offer] = await api.availability.search({
  serviceId: 'visit',
  resources: { allOf: ['anna', 'jan'] },
  range: { from: '2032-01-05', to: '2032-01-06' },
  projection: 'first',
})
if (!offer) return showNoAvailability()

const plan = offer.plan
const decision = await api.availability.evaluate({ plan })
if (!decision.available) return showConflict(decision.reason)

const hold = await api.holds.create({ plan, key: holdKey })
const booking = await api.holds.convert({
  id: hold.id, revision: hold.revision, key: checkoutKey,
})
const current = await api.bookings.get({ id: booking.id })
```

`search` generuje propozycje dla jednej usługi. Projekcje `first` i `slots` zwracają gotowy plan z wybranymi zasobami. Kalendarz miesięczny może nadal pobierać zwięzłe podsumowania. Dla kilku usług [`findPlans`](../../packages/engine/src/planner.ts) pobiera zbiorczo usługi, zasoby i zajętość. Wybiera zasoby w kolejności preferencji przy tym samym czasie rozpoczęcia. Kolejny etap może rozpocząć się razem z wcześniejszym lub po jego zakończeniu. Wyszukiwanie odrzuca konflikty pojemności już na częściowym planie, a polityki aplikacji ocenia dopiero na całym zestawie. Przekroczenie budżetu obliczeń zwraca `narrow_range` (413).

[Aplikacja kliniki](../../packages/examples/clinic/server.js) pokazuje wybór lekarza, gabinetu, technika i aparatu USG w jednej rezerwacji. Uruchom ją poleceniem `npm run demo:clinic` z katalogu `packages`. [Przykłady API](../../packages/integration.md#find-a-complete-plan) opisują kolejność etapów, limity wyszukiwania i zasady zapisu.

`evaluate` jest opcjonalne. Pozwala wyjaśnić problem przed zakupem. Każdy zapis musi ponownie sprawdzić plan i może odmówić po zmianie danych. Przy zmianie terminu można wywołać `bookings.previewReschedule` i `bookings.reschedule` z tym samym opisem zmiany. Serwer wyklucza poprzednie zajęcie dopiero po weryfikacji dostępu do wskazanej rezerwacji.

Pozostałe operacje to `holds.release`, `bookings.create`, `bookings.confirm` i `bookings.cancel`. Każda komenda określa dozwolone pola i przejście. `bookings.get` zwraca aktualny stan po sprawdzeniu dostępu. Ponowienie starego klucza zwraca historyczne potwierdzenie, nawet jeśli od tego czasu klient anulował wizytę.

Wynik biznesowy ma stabilny kod. Dla `slot_taken` klient odświeża ofertę, dla `stale_revision` pobiera aktualną wersję, dla `key_reused` poprawia błędne użycie klucza. Po utracie odpowiedzi ponawia identyczną komendę z tym samym kluczem. Mapowanie na HTTP należy do transportu.

### Wykonywanie operacji

[Kontrakt](../../packages/contracts/index.ts) definiuje pola wejścia, ścieżki i kody odpowiedzi HTTP. Funkcja `mapOperations` buduje ten sam zestaw metod silnika i klienta SDK. Payload sprawdza pola żądania przed autoryzacją. [Moduł wykonawczy](../../packages/engine/src/execution.ts) sprawdza wejście także przy bezpośrednim wywołaniu silnika i przekazuje obserwatorowi jeden wynik każdej operacji.

Sześć odczytów korzysta z interfejsu `Reader`. Siedem komend przechodzi przez wspólną obsługę transakcji, blokad i zapisanych potwierdzeń. [Ocena zmiany](../../packages/engine/src/commands.ts) korzysta z tego samego przygotowania planu dla podglądu i zapisu. Po założeniu blokad silnik ponawia odczyt danych. [Testy](../../packages/contract/execution.test.js) sprawdzają kolejność operacji, zmianę katalogu w trakcie zapisu i wycofanie całej komendy po błędzie kolejki.

### Zaufany host

[Fabryka](../../packages/engine/src/index.ts) przyjmuje konfigurację instalacji, w tym zegar, zasady wygasania i reguły. Aplikacja przekazuje zweryfikowaną tożsamość i uprawnienia osobno dla każdego żądania.

```ts
const reserve = createReserve({ storage, clock, rules, policies })
const api = reserve.forRequest({ scope, principal, owner, grants, timezone })
const admin = reserve.forAdmin({ scope, grants: { manageCatalog: true } })
await admin.catalog.apply(patch)
await admin.schedules.replace({ resourceId, revision, schedules })
```

`principal` to wykonawca, `owner` to właściciel rezerwacji. Dzięki temu recepcjonista może działać dla pacjenta bez podszywania się pod niego. Host ustala delegację, zakres danych i uprawnienia na podstawie sesji. Serwer sprawdza dostęp także przed wydaniem zapisanego potwierdzenia. Identyfikator etapu dostarczony przez klienta służy wyłącznie do korelacji.

Każda fizyczna pula musi mieć jedną tożsamość dla blokad i liczenia pojemności. Jeśli dwie placówki sprzedają tę samą salę, muszą korzystać ze wspólnej puli. Zakres widoczności danych klientów może pozostać oddzielny. Jeden plan musi mieścić się w jednym zakresie danych i jednej transakcji.

### Autor adaptera bazy

[Kontrakt magazynu](../../packages/engine/src/storage.ts) wymaga zbiorczych odczytów i serializacji operacji z tym samym kluczem przez `lockCommand`. W SQLite kolejka jednego procesu wystarcza tylko wtedy, gdy obejmuje wszystkie zapisy. W PostgreSQL blokada transakcyjna działa także między procesami.

1. Po autoryzacji zapewnij, że tylko jedna próba dla danego zakresu, wykonawcy i klucza przetwarza komendę w danej chwili. Porównaj znormalizowane wejście, w tym operację, właściciela i oczekiwaną rewizję. Dla identycznego ponowienia zwróć potwierdzenie.
2. Przy włączonym limicie zablokuj klucz właściciela w danym zakresie. Wyznacz sumę starych i nowych zasobów. Zablokuj je w ustalonej kolejności, potem usługi. Odczytaj ponownie rezerwację. Wykorzystaj wiersze katalogu zwrócone przy blokowaniu albo pobierz je ponownie pod blokadą. Jeśli zmiana katalogu rozszerzyła zbiór blokad, przerwij próbę.
3. Pobierz lokalne dane o zajętości. Ustal jeden czas decyzji i sprawdź świeżość danych, harmonogram, pojemność, reguły i przejście stanu. Przy przeniesieniu pomiń wyłącznie poprzednią wersję bieżącej rezerwacji.
4. Zapisz zajęcie, alokacje, wynik komendy i zdarzenie w jednej transakcji. Przy błędzie wycofaj całość. Jeśli transakcją zarządza host, przekaż mu błąd i pozostaw zatwierdzenie po jego stronie.

W wersji 0.18.0 `Transaction.lock` może zwrócić `LockedCatalog` z mapami zasobów i usług. W PostgreSQL odczyt danych i założenie blokad odbywają się w tych samych zapytaniach. W Payload na SQLite adapter aktualizuje znacznik blokady zbiorczo i odbiera wiersze przez `RETURNING`. Dane obowiązują tylko w bieżącej operacji. Po zmianie planu silnik sprawdza zajętość wyłącznie proponowanych zasobów. [Pomiary liczby zapytań](../../packages/benchmarks.md#catalog-statements-per-command) obejmują tworzenie, przenoszenie, anulowanie i ponowienie.

## Jak rozszerzać silnik

| Potrzeba | Mechanizm | Ograniczenie |
| --- | --- | --- |
| Minimalne wyprzedzenie, zasady placówki | `BookingPolicy` | Synchroniczna odmowa na podstawie niezmiennych faktów. Działa w wyszukiwaniu, ocenie i zapisie |
| Zakaz przesunięcia po odprawie | `TransitionPolicy` | Widzi poprzedni i proponowany stan. Nie zmienia alokacji |
| Zewnętrzny kalendarz | Synchronizator i lokalny odczyt zajętości | Dane mają wersję i czas aktualizacji. Wymagane, zbyt stare dane blokują zapis |
| E-mail, SMS, CRM | Odbiorca zdarzeń z outboxa | Po zatwierdzeniu, z deduplikacją według `deliveryId` i kontrolą kolejności rewizji |
| Płatność | Proces zakupu w aplikacji | Hold przed płatnością, konwersja po autoryzacji, jawne postępowanie po wygaśnięciu |
| Limit trzech aktywnych wizyt pacjenta |  `rules.maxActivePerOwner: 3` | Dwie równoległe komendy na różne sale współdzielą blokadę limitu pacjenta |

Ostatni przykład pokazuje granicę systemu wtyczek. Funkcja odczytująca licznik przed zapisem może dwa razy zobaczyć dwie wizyty i dopuścić czwartą. Silnik pobiera zajęcia właściciela pod blokadą. Blokada czasowa, wizyta oczekująca i potwierdzona liczą się raz do chwili wygaśnięcia lub zakończenia ostatniego etapu. Przeniesienie i konwersja zastępują wcześniejszy wkład. Taką samą wartość limitu należy przekazać do importu.

Aplikacja rejestruje reguły bezpośrednio lub przez `createReserve({ storage, plugins })`. Wszystkie muszą wyrazić zgodę. Powtarzające się kody odrzucamy przy starcie, awaria reguły przerywa operację, a kolejność nie może zmienić odmowy w zgodę. Rozszerzenie nie dostaje transakcji, prywatnych danych innych klientów ani możliwości pominięcia kontroli pojemności. To kontrakt dla zaufanego kodu hosta. TypeScript nie izoluje obcego kodu.

Przykładowa reguła ogranicza grupę do sześciu osób na zajęciach. Korzysta z etapów, bo jedna grupa może zająć kilku prowadzących i salę. Sumowanie liczby gości po alokacjach policzyłoby uczestników wielokrotnie.

```ts
const groupSize: BookingPolicy = {
  code: 'group_size',
  allows: ({ steps }) => steps.every(step =>
    step.serviceId !== 'workshop' || step.guestCount <= 6
  ),
}
```

Reguła dostaje znormalizowane etapy z uzupełnionymi wartościami domyślnymi i wyliczone alokacje. [Test spójności](../../packages/contract/architecture.test.js) porównuje dane przekazane regule podczas wyszukiwania, obliczania podsumowania, oceny i zapisu tej samej oferty.

Od 0.17.0 autor wtyczki importuje [publiczne API rozszerzeń](../../packages/engine/src/extensions.ts) z `@akariworks/reserve/extensions`. Funkcja `definePlugin()` sprawdza pojedynczą deklarację. Przy rejestracji silnik dodatkowo wykrywa kolizje między wtyczkami i regułami aplikacji. Błąd konfiguracji wskazuje konkretne pole, np. `plugins[1].policies[0].holdUntill`. [Przykład wtyczki](../../packages/integration.md#write-a-plugin) pokazuje reguły rezerwacji i zmian stanu.

Konteksty `BookingContext` i `TransitionContext` opisują dane do odczytu. Silnik wywołuje reguły synchronicznie. Wyjątek lub obietnica zwrócona przez `holdUntil` przerywa utworzenie blokady. Obserwator otrzymuje `policy_failure` i kod reguły. Odbiorcy zdarzeń mogą działać asynchronicznie. Dwie kopie silnika 0.17.0 w tej samej aplikacji rozpoznają trwałą odmowę dostarczenia dzięki wspólnemu symbolowi.

[Rejestracja wtyczek](../../packages/engine/src/plugins.ts) sprawdza ich nazwy i łączy reguły oraz odbiorców. [`bookingWindowPolicy`](../../packages/engine/src/domain/bookingWindow.ts) pilnuje wyprzedzenia i horyzontu rezerwacji. [`@akariworks/reserve-webhooks`](../../packages/plugin-webhooks/index.ts) podpisuje komunikaty HMAC-SHA256 i wysyła je przez HTTPS przy obsłudze kolejki przez `reserve.outbox.drainOutbox` lub przy ręcznym wywołaniu `reserve.outbox.dispatch`. [Dispatcher](../../packages/engine/src/events.ts) zapisuje dzierżawę, termin ponowienia i potwierdzenie osobno dla każdego odbiorcy. Aplikacja odpowiada za harmonogram uruchomień i retencję. Po awarii między wysyłką i potwierdzeniem odbiorca może dostać ten sam komunikat ponownie.

### Limity i zmiany rezerwacji

Wtyczka deklaruje ograniczenia w `constraints`. [Łączenie ustawień](../../packages/engine/src/constraints.ts) wybiera najniższy limit aktywnych wizyt klienta, najdłuższe wymagane wyprzedzenie dla każdej czynności i najkrótszy dopuszczalny wiek danych z danego kalendarza. Wymagania oferty obowiązują równocześnie. Silnik nadal odpowiada za blokady i odczyt stanu w transakcji. Dzięki temu dwie równoczesne próby rezerwacji u różnych pracowników podlegają temu samemu limitowi klienta.

[Reguła zmiany](../../packages/engine/src/transitions.ts) może wskazać czynności w `actions`. Każda reguła dostaje kopię dotychczasowej rezerwacji i proponowanego stanu. Przy wyszukiwaniu z `excludeReservationId` silnik sprawdza reguły `reschedule` dla kompletnej propozycji. Podgląd i zapis wykonują ocenę ponownie, bo do tego czasu dostępność mogła się zmienić. [Testy kontraktu](../../packages/contract/plugins.test.js) sprawdzają też działanie podczas awarii kalendarza.

### Kolejka doręczeń

Przy konfiguracji `createReserve({ storage, outbox: ['crm', 'mail'] })` silnik zapisuje w transakcji rezerwacji po jednym zadaniu dla każdego odbiorcy. Konfiguracja dotyczy nowych zdarzeń. Włączenie kolejki nie powoduje ponownego wysłania historii. Aplikacja może uruchomić [proces obsługi kolejki](../../packages/integration.md#poll-queued-deliveries) w oparciu o `reserve.outbox.drainOutbox({ scope, limit: 25 })`. Każde wywołanie pobiera jedną partię. Wynik zawiera liczbę doręczonych i pominiętych zadań oraz listę błędów.

[Kolejka](../../packages/engine/src/outbox.ts) utrzymuje kolejność rewizji osobno dla każdej rezerwacji i każdego odbiorcy. Dla pary rezerwacja–odbiorca tylko pierwsze oczekujące zadanie ma termin wykonania. Zapis kolejnej rewizji i potwierdzenie poprzedniej korzystają z tej samej blokady. Po potwierdzeniu silnik wyznacza termin kolejnej rewizji w tej samej transakcji. Dzięki temu awaria CRM podczas potwierdzania rezerwacji nie wstrzyma e-maila o jej anulowaniu. CRM po odzyskaniu sprawności dostanie obie zmiany po kolei.

[Testy kolejki](../../packages/contract/outbox.test.js) sprawdzają równoległy odczyt, przejęcie dzierżawy i izolację zakresów. [Instrukcja migracji 0.9.0](../../packages/integration.md#moving-to-090) opisuje indeksy i zmiany w adapterach.

### Awaria odbiorcy

[Reguły ponowień](../../packages/engine/src/retry.ts) dotyczą zadań zapisanych w kolejce. Po ośmiu błędach lub trwałej odmowie zadanie pozostaje na początku kolejki swojej rezerwacji i odbiorcy. Zachowuje identyfikator doręczenia. Inne rezerwacje i pozostali odbiorcy mogą kontynuować pracę. W monitoringu `dead` wskazuje liczbę zatrzymanych zadań, a `oldestFailureMs` pokazuje wiek najstarszej nierozwiązanej awarii w bieżącym cyklu.

Po usunięciu przyczyny operator [wznawia zadanie](../../packages/integration.md#recover-stopped-deliveries) przy użyciu jednorazowego tokenu. Dopiero potwierdzenie odbioru odblokowuje kolejną rewizję. Operacja jest dostępna po stronie serwera. Aplikacja odpowiada za uprawnienia operatora.

### Diagnostyka decyzji i doręczeń

[Obserwator](../../packages/engine/src/observability.ts) działa na granicy operacji serwera. Korzysta ze wspólnego rejestru metod. Sprawdzenie zajętego terminu i próba jego zapisu dają tę samą przyczynę `slot_taken`. W metrykach można rozdzielić oba przypadki po nazwie operacji. Ponowienie zakończone zwrotem wcześniejszego potwierdzenia otrzymuje wynik `replay`. Gdy `joined` ma wartość `true`, aplikacja nadal może wycofać transakcję. Do liczenia sprzedanych wizyt służą zatwierdzone zdarzenia.

Aplikacja przekazuje funkcję `observe` przy konfiguracji. [Adapter OpenTelemetry](../../packages/engine/src/metrics.ts) korzysta z miernika aplikacji. Etykiety zawierają wyłącznie nazwy operacji, wyniki i ustalone przyczyny konfliktów. Kod reguły odmawiającej rezerwacji trafia do obserwatora serwera. [Testy](../../packages/contract/observability.test.js) sprawdzają m.in. awarię eksportera i ochronę danych klientów.

[`inspectOutbox({ scope, consumer })`](../../packages/integration.md#inspect-queue-health) działa również po zatrzymaniu procesu wysyłki. Pojedyncze zapytanie mierzy kolejkę dla jednego odbiorcy. Zadanie po terminie ponowienia liczy się zarówno w `retrying`, jak i w `due`. Kolejna próba przesuwa termin, dlatego obok opóźnienia warto obserwować liczbę zadań do ponowienia i rewizji czekających na potwierdzenie. [Migracja 0.10.0](../../packages/integration.md#moving-to-0100) opisuje wymagania dla własnych adapterów.

## Weryfikacja i wdrożenie

- [Testy definicji](../../packages/contract/definitions.test.js) pokrywają ręcznie zmienione plany, wersjonowanie, granice czasu, limity i dane zewnętrzne. [Testy doręczeń](../../packages/contract/delivery.test.js) sprawdzają przejęcie wygasłej dzierżawy i odrzucenie spóźnionego potwierdzenia.
- [Testy architektury](../../packages/contract/architecture.test.js) obejmują m.in. delegowanie uprawnień, ponowienia i decyzję na granicy minimalnego wyprzedzenia. Jeśli zegar przesunie się z 08:00:00 na 08:00:01 podczas odczytu zajętości, reguła 60 minut odrzuci wizytę na 09:00.
- [Testy PostgreSQL](../../packages/contract/postgres.test.js) sprawdzają blokowanie ostatniej wizyty pacjenta w dwóch sesjach SQL, tysiąc konkurujących prób zajęcia ostatniej sali w puli ośmiu połączeń, sto ponowień zwycięskiej komendy oraz wycofanie całego zakupu. [Testy Payload](../../packages/contract/payload.test.js) obejmują także zakup przez HTTP z ponowieniem komendy i odczytem stanu przez SDK.
- [Migracja ze starej wtyczki](../../packages/integration.md#moving-to-070) wymaga osobnego importu z zachowaniem zajętych przedziałów oraz rozliczenia aktywnych blokad i kluczy ponowień przed przełączeniem zapisów. [Wtyczka Payload 3](https://github.com/akariworks-dev/reserve/blob/legacy/payload3-v5/src/plugin.ts) nadal korzysta z własnego modelu. Nie wolno uruchamiać dwóch niezależnych pul sprzedaży tej samej sali.
