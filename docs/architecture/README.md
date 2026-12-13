# Przebudowa silnika rezerwacji

**[Architektura samodzielnego silnika 0.10.0](./standalone.md)** obejmuje model rezerwacji, granice modułów, publiczne API i zasady rozszerzania silnika bez wymogu zgodności wstecznej.

[Przegląd architektury 0.7.0 i propozycja wspólnych reguł rezerwacji](./booking-definitions.md) opisuje sześć odtworzonych przypadków, proponowane granice odpowiedzialności i kolejność zmian.

**Analiza wersji wyjściowej • 12.12.2026 • payload-reserve 4.5.0 • Payload 3.86.0 • `f762316`**

## Stan silnika rezerwacji

[Ochrona zapisu i pomiary PostgreSQL](./hardening.md) opisują reguły katalogu, kolejność rozszerzeń hosta, strefy czasowe, modele rezerwacji i wymagane zmiany schematu.

Wydzielono [reguły domenowe](../../src/domain), [operacje aplikacji](../../src/application) i [adapter Payload](../../src/adapters/payload). Lista terminów i zapisy uwzględniają te same wyjątki, bufory i koniec usługi całodniowej. [Testy regresji](../../dev/offerParity.int.spec.ts) sprawdzają też koszt odczytu i wycofanie konwersji holdu. Wspólna blokada zasobów poprzedza obliczenie pojemności. Kolejka SQLite porządkuje komendy w ramach jednej instancji adaptera.

[Przegląd jakości po refaktoryzacji](./quality.md) opisuje pięć odtworzonych błędów, wyniki testów i ryzyka przed wdrożeniem. [Planer](../../src/domain/reservationPlan.ts) oblicza teraz godziny każdego etapu i jego wymaganych zasobów. Aktualizacja pojedynczej usługi przenosi cały zestaw. Zmiana godzin niezależnych etapów wymaga podania zmienionych pozycji.

| Liczba zasobów | Odczyty Local API przy wyszukiwaniu, `f762316` → teraz | Odczyty przy zapisie, `f762316` → `b2bc77c` → teraz |
| --- | --- | --- |
| 1 | 8 → 5 | 15 → 13 → 8 |
| 5 | 28 → 5 | 52 → 13 → 8 |
| 10 | 53 → 5 | 97 → 13 → 8 |

Pomiary obejmują `find`, `findByID` i `count`. Pierwsza kolumna wyników pochodzi z [pomiaru początkowego](./baseline.md) i testu oferty. W tej iteracji powtórzono test zapisu z `dev/offerParity.int.spec.ts` na `b2bc77c` na MongoDB i SQLite. Na obu bazach odnotowano 13 odczytów, a po zmianach na wszystkich trzech bazach po 8. [Pomiar czasów odpowiedzi](./hardening.md#pomiar-postgresql) oddziela koszt odczytu oferty i zapisu.

Przed dodaniem reguł i SDK (PR #1) na MongoDB przeszło 709 testów, na PostgreSQL i SQLite po 708, przy jednym pominiętym scenariuszu dotyczącym wyłącznie MongoDB. Zestaw po usunięciu UI ma inny zakres niż historyczna próba.

Wersja `5.0.0-rc.1` dodaje [reguły rezerwacji](../policies.md) dla ofert i zapisów. Zewnętrzny adapter może odczytać funkcje serwera przez `GET /api/reserve/capabilities`. [Wersjonowanie paczki](../releases.md) jest niezależne od wersji protokołu adapterów.

Usunięto wbudowane UI oraz eksporty `/client` i `/rsc`. [Zewnętrzne adaptery](../adapters.md) używają `@wojtowicz-artur/reservation-engine/api`. Poniższe mechanizmy chronią zapis i komunikację z integracjami.

- [Komenda utworzenia rezerwacji](../booking-commands.md) zachowuje minimalne potwierdzenie w prywatnej kolekcji. Próba ponowiona z tym samym kluczem przechodzi autoryzację przed odczytem wyniku. Zapis rezerwacji i potwierdzenia korzysta z jednej transakcji.
- [Blokada wymaganych zasobów](../slot-holds.md) obejmuje pule jednej usługi, a po włączeniu `slotHolds.multiStage` także różne usługi, liczby osób i przedziały czasu. Zajętość, zwolnienie, wygaśnięcie i konwersja dotyczą całej grupy.
- Przy przenoszeniu rezerwacji silnik blokuje stare i nowe zasoby. Po uzyskaniu blokady ponownie sprawdza właściciela, termin i status. Konflikt w trakcie zapisu kończy się odpowiedzią 409.
- [Wersjonowanie i outbox](../reliability.md) można włączyć niezależnie. Serwer odrzuca edycję starej wersji i zapisuje zdarzenie w transakcji rezerwacji. Proces hosta doręcza je po zatwierdzeniu. Wersjonowanie pozwala porządkować próby dla jednej rezerwacji.
- [Polityka kalendarza](../external-busy.md) ogranicza czas oczekiwania. Host może odmówić rezerwacji przy błędzie lub zbyt starych danych.

[Pilotaż Effect](../../examples/effect-worker/README.md) objął wykonanie pojedynczej próby wysyłki, sześć testów porównawczych oraz 16 testów integracyjnych z SQLite. Domyślna implementacja używa Promise. Szczegóły decyzji i pozostałe ryzyka opisuje [przegląd jakości](./quality.md). Reguły katalogu są porównywane pod blokadą. Osobna tabela alokacji pozostaje opcją do oceny na danych hosta.

## Założenia pierwotnego projektu

Poniższa diagnoza i wyniki bazowe dotyczą stanu sprzed zmian.

Proponuję zachować wtyczkę Payload jako jeden wdrażany moduł. Wydzieliłbym z niej silnik, który rozstrzyga, **czy dany klient może zająć wskazane zasoby w wybranym czasie i w wymaganej liczbie**. Lista terminów, czasowa blokada na czas zakupu (dalej „hold”), rezerwacja i zmiana terminu powinny wywoływać tę samą funkcję decyzyjną. Zapis powtarza decyzję w transakcji na aktualnych danych.

Najpierw naprawiłbym trzy potwierdzone rozbieżności w obecnej wersji. Potem wprowadziłbym wspólny model zajętości i atomową zamianę holdów na rezerwacje. **PostgreSQL** proponuję jako bazę referencyjną dla nowych wdrożeń z dużą współbieżnością, **MongoDB z replica set** jako równorzędnie testowany adapter. **Effect 4** warto sprawdzić w kodzie serwerowym odpowiedzialnym za zawodną komunikację zewnętrzną. Zmiana biblioteki ani bazy sama nie uzgodni reguł biznesowych.

[Wyniki, skrypt do powtórzenia pomiarów i próba Effect](./baseline.md) · [Plan wdrożenia i kryteria odbioru](./rollout.md)

## 1. Co dziś działa i gdzie decyzje się rozchodzą

Domyślny zestaw Vitest przeszedł w całości (843 testy). Poniższe przypadki sprawdziłem dodatkowo przez rzeczywiste funkcje obsługi żądań wtyczki z testowym Payload. Każdy dał identyczny wynik na MongoDB, PostgreSQL i SQLite. Między odczytem a odpowiadającą mu próbą zapisu nie było konkurencyjnego klienta.

| Przypadek | Obserwacja | Przyczyna w kodzie i proponowana poprawka |
| --- | --- | --- |
| Wyjątek w jednym z dwóch aktywnych grafików tego samego zasobu | Brak terminów w API, ale publiczna rezerwacja na 14:00 zwraca 201. | [Generowanie terminów](../../src/services/AvailabilityService.ts) zamyka cały dzień. [Walidacja zapisu](../../src/utilities/scheduleWindow.ts) łączy dostępne okna z pozostałych grafików. Sprawdzać wyjątek dla całego zasobu przed scaleniem okien, zgodnie z [umową](../booking-features.md). |
| Hold 10:00–11:00 z 30 min bufora po, kolejna usługa bez bufora | Lista ukrywa 11:00, ale zapis na 11:00 zwraca 201. | `loadOccupancy` pobiera holdy według surowego początku i końca, potem dodaje bufory. Wąskie zapytanie o 11:00 już pomija hold. Rozszerzyć zakres wstępny o maksymalny bufor sąsiada po obu stronach, następnie dokładnie przeciąć przedziały. |
| Usługa `full-day`, grafik 09:00–17:00 UTC | Oferta kończy się o 17:00, zapis o 23:59:59.999. | `getAvailableSlots` sprawdza zakres grafiku bez buforów, `computeEndTime` liczy do końca dnia. Dla zgodności 4.x zwracać i sprawdzać ten sam przedział co zapis, z buforami. Osobno wprowadzić wariant „do końca zmiany”. |

**Wniosek operacyjny.** Testy współbieżności i testy zgodności reguł chronią przed różnymi błędami. Na PostgreSQL wszystkie 21 testów rezerwacji równoległych, holdów i ponowień przeszło, a powyższe rozbieżności pozostały. Nie ma powodu migrować działającej instalacji MongoDB tylko z ich powodu.

### Mapa systemu

| Obszar | Stan obecny | Co zachować lub zmienić |
| --- | --- | --- |
| Konfiguracja i dystrybucja | [plugin.ts](../../src/plugin.ts), [defaults.ts](../../src/defaults.ts), [types.ts](../../src/types.ts) łączą konfigurację, generowanie kolekcji, podpinanie tras, diagnostykę, tłumaczenia i panel. Publiczne wejścia to `.`, `/client`, `/rsc`. | Zachować fabrykę `payloadReserve()`, własne slugi, pola i komponenty. Podzielić rejestrację na funkcje i walidować wynik po złożeniu wtyczek. Testować również zainstalowaną paczkę z `dist`. |
| Katalog i grafiki | Usługi opisują czas i wymagane zasoby, zasoby mają ilość, sposób liczenia i właściciela, grafiki mają reguły tygodniowe, konkretne daty i wyjątki. [Automatyczne tworzenie zasobów personelu](../../src/hooks/users/provisionStaffResource.ts) modyfikuje katalog. | Rozdzielić opis sprzedawanej usługi od fizycznej pojemności. Wersjonować reguły, archiwizować użyte zasoby, zachować kontrolę referencji oraz idempotentne przypisanie pracownika. |
| Zapis | [Reservations.ts w 4.5.0](https://github.com/wojtowicz-artur/reservation-engine/blob/f76231630ceef8e3a4343dc6250c11ad3eb645b8/src/collections/Reservations.ts) uruchamia 13 kroków `beforeChange`. Kilka razy scala łatkę z dokumentem i rozpoznaje pozycje. Zapis trafia tu z endpointów, Local API, formularzy i REST kolekcji. | Zachować wspólny punkt kontroli w Payload. Obliczać jeden plan po normalizacji. Zabezpieczyć go przed późniejszą zmianą przez rozszerzenia hosta. |
| Dostępność | [AvailabilityService.ts](../../src/services/AvailabilityService.ts) łączy zapytania do bazy, obliczenia czasu, statusy, zajętość i generowanie terminów. [Dwa](../../src/endpoints/checkAvailability.ts) [endpointy](../../src/endpoints/getSlots.ts) powielają parsowanie i odczyty. | Zachować przedziały półotwarte, liczenie szczytu zajętości i wczytywanie danych raz na zakres. Oddzielić pobieranie danych od obliczeń i formatowania odpowiedzi. |
| Hold i płatność | [HoldService.ts](../../src/services/HoldService.ts) tworzy blokadę jednego zasobu. [Walidacja](../../src/hooks/holds/validateHoldSlot.ts) blokuje zasób w transakcji. [Rezerwacja](../../src/endpoints/createBooking.ts) pomija podany token i próbuje usunąć hold po utworzeniu dokumentu. | Dzisiejszy hold nie gwarantuje całego pakietu. Zamieniać pełny zestaw zajętych zasobów atomowo. Płatność pozostaje integracją hosta. |
| Tożsamość i dostęp | [Role](../../src/utilities/userRoles.ts), [własność](../../src/utilities/ownerAccess.ts), [tenant](../../src/utilities/tenantTimezone.ts) oraz reguły gościa, klienta i personelu działają w różnych miejscach. `/book` używa `overrideAccess: true` i osobnej kontroli tenanta. | Zachować rozróżnienie kolekcji użytkownika i ID. Utworzyć jawny kontekst uprawnień obowiązujący także w zapytaniach o zasoby wymagane przez usługę. |
| Panel | W wersji 4.5.0 kalendarz i widok dostępności miały oddzielne reguły. Na tej gałęzi interfejs dostarcza aplikacja hosta. |
| Integracje i utrzymanie | [Hooki](../hooks-api.md), `getExternalBusy`, logi debug, Vitest, Playwright, [workflow wydania](../../.github/workflows/release.yml) uruchamiany dla tagów. | Jawne reguły awarii, trwałe zdarzenia po zatwierdzeniu, pomiary i bramki na pull requestach. Przykładowe OTP i wysyłka poczty z `dev/` pozostają poza silnikiem. |

### Pozostałe ryzyka z przeglądu kodu

Poniższe punkty opisują granice obecnych gwarancji. Nie wszystkie są odtworzonymi awariami.

- [Idempotencja](../../src/hooks/reservations/checkIdempotency.ts) opiera się na odczycie `count` oraz unikalnym polu kolekcji. Indeks chroni przed duplikatem, ale ponowienie po utracie odpowiedzi zwraca błąd zamiast poprzedniego wyniku. Klucz nie jest rozdzielony według klienta, operacji i tenanta.
- [Rozwinięcie zasobów w 4.5.0](https://github.com/wojtowicz-artur/reservation-engine/blob/f76231630ceef8e3a4343dc6250c11ad3eb645b8/src/hooks/reservations/expandRequiredResources.ts) przy aktualizacji z tą samą usługą kończy się wcześnie. Częściowe pokrycie czasowe może oznaczać „już dodano”. [Rozpoznawanie pozycji](../../src/utilities/resolveReservationItems.ts) czasem odtwarza zasób nadrzędny. Trzeba przetestować przesunięcie samego początku, usunięcie puli przez PATCH i pakiety z krótszym etapem.
- [Sprawdzenie transakcji](../../src/utilities/transactionSupport.ts) kończy się ostrzeżeniem wtyczki. Bez transakcji zapis pola `bookingLock` nie zapewnia wzajemnego wykluczania. [Ponowienia](../../src/utilities/retryOnWriteConflict.ts) zależą od sygnałów sterownika. [Ograniczenia SQLite](../concurrency.md) potwierdzają testy.
- W Payload 3.86.0 `collections/operations/create.js` wywołuje `afterChange` **przed** `commitTransaction`. [Hook utworzenia](../../src/collections/Reservations.ts) przekazuje błąd wyżej, [hooki statusu](../../src/hooks/reservations/onStatusChange.ts) go logują. Wysłanie wiadomości albo zwrot środków może przetrwać wycofanie zapisu. Ponowienie może ponownie uruchomić kod hosta.
- [Uprawnienia](../access-control.md) zależą od konfiguracji kolekcji użytkowników. W trybie samodzielnym samo odczytanie tenanta nie zawsze potwierdza członkostwo. Strefa wybranego tenanta wpływa na [widoki administracyjne](../timezones.md), podczas gdy ścieżki publiczne i obliczanie końca używają `config.timezone`.
- Brak odpowiedzi z kalendarza zewnętrznego oznacza dziś pominięcie jego zajętości. Część odczytów `findByID` zamienia dowolny błąd na brak rekordu. Takie przypadki muszą być rozróżnialne dla operatora.

## 2. Docelowy podział odpowiedzialności

```mermaid
flowchart TD
  UI["Panel, aplikacja hosta, klient REST"] --> HTTP["Adapter HTTP i publiczne API"]
  UI --> CMS["Kolekcje Payload, Local API, GraphQL"]
  HTTP --> Read["Zapytania o terminy i obłożenie"]
  HTTP --> CMS
  CMS --> Write["Komendy w transakcji Payload"]
  Read --> Engine["Czysty silnik reguł"]
  Write --> Engine
  Read --> Ports["Porty odczytu i czasu"]
  Write --> Ports
  Write --> Store["Blokady, rezerwacje, zajętość, outbox"]
  Ports --> DB[(Baza hosta)]
  Store --> DB
  DB --> Worker["Proces dostarczający zdarzenia"]
  Worker --> Outside["Płatności, poczta, kalendarze"]
```

| Proponowany katalog | Odpowiedzialność i granica |
| --- | --- |
| `src/domain/` | Czysty TypeScript. Typy czasu i jednostek, grafiki, rozwijanie wymagań, zdarzenia początku i końca zajętości, reguły statusów i odwołań. Bez Payload, Reacta, Effect, I/O i zegara systemowego. |
| `src/application/` | `ListOffers`, `GetOccupancy`, `PlaceHold`, `ReleaseHold`, `Book`, `Reschedule`, `ChangeStatus`, `Cancel`. Orkiestracja, błędy typowane, porty danych, zegara, autoryzacji i kalendarza. |
| `src/adapters/payload/` | Fabryki kolekcji i tras, przekształcenia dokumentów, wiązanie z transakcją, kompozycja reguł dostępu, różnice adapterów baz. Tu pozostają `req`, `Where` i `ValidationError`. |
| `src/integrations/` | Synchronizacja zewnętrzna, dostarczanie zdarzeń i ewentualny runtime Effect. Oddzielny punkt uruchomienia zadania na potrzeby środowisk bez stałego procesu. |
| `src/api.ts`, `src/contracts.ts` | Transport Fetch i typy dla zewnętrznych adapterów. Paczka udostępnia wyłącznie punkt wejścia serwera i klienta HTTP. |

Kierunek zależności kodu to adaptery → aplikacja → domena. Porty opisuje aplikacja, adaptery je implementują, a fabryka wtyczki składa całość. Zależność `HoldService → validateBookingWindow` znika po przeniesieniu reguły dopasowania usługi do domeny. Początkowo wystarczą foldery w jednej paczce. Odrębny proces rezerwacyjny wymagałby koordynacji z transakcjami CMS i wszystkich dróg edycji dokumentów.

## 3. Model obsługujący różne branże

**Rezerwacja** opisuje umowę z klientem. **Pozycja** opisuje etap usługi. **Alokacja** opisuje, ile jednostek konkretnego zasobu jest zajęte i kiedy. Okno widoczne klientowi może być krótsze od zajętości personelu, sali i sprzętu. Łączny przedział zamówienia służy do wyszukiwania i prezentacji. Nigdy nie zastępuje przedziałów poszczególnych zasobów.

```ts
// Szkic kontraktu wewnętrznego. Wartości powstają po walidacji na granicy.
type Interval = { startMs: number; endExclusiveMs: number }
type Allocation = {
  segmentId: string
  resourceId: string
  units: number
  usage: Interval
  blocked: Interval
  source: 'primary' | 'required' | 'selected'
}
type Plan = {
  scopeId: string
  zone: string
  policyVersion: string
  allocations: readonly Allocation[]
}
type Decision =
  | { ok: true; plan: Plan }
  | { ok: false; code: 'closed' | 'capacity' | 'inactive' | 'invalid_window'; path: string }
```

Katalog udostępnia wersjonowane reguły czasu, wymagań i zużycia. Funkcja `plan(intent, catalog, context)` zamienia żądanie na konkretne alokacje. Funkcja `evaluate(plan, snapshot, policy)` sprawdza ich wykonalność. Generator terminów dostarcza kandydatów do tych samych funkcji. Błędy I/O pozostają poza `Decision`. Użytkownik może mieć prawo do zapisu poza grafikiem. Nie zwalnia to z kontroli pojemności.

| Model | Reguła i przykład | Kryterium poprawności |
| --- | --- | --- |
| Salon, gabinet | Wizyta 60 min, pracownik przez 60 min, fotel dodatkowo 15 min na sprzątanie. | Po 60 min pracownik może obsłużyć kogoś na innym fotelu. |
| Zajęcia grupowe | Wystąpienie zajęć ma 12 miejsc. Prowadzący i sala przypisani raz do wystąpienia. Rezerwujący zużywa liczbę miejsc równą wielkości grupy. | Grupy 7 i 5 wchodzą, kolejna osoba odpada. Kolejny zapis nie rezerwuje ponownie prowadzącego. |
| Wypożyczalnia | Okres od–do, dwie sztuki z puli pięciu, przerwa serwisowa. Osobna reguła dla sprzętu numerowanego. | Dwie sztuki przez cały okres albo odmowa. Przy numerach seryjnych te same egzemplarze są dostępne przez cały okres. |
| Hotel | Daty lokalne przyjazdu i wyjazdu, godziny meldunku, jednostka rozliczenia „noc”, opcjonalne sprzątanie. | Pobyt przez zmianę czasu ma tyle nocy, ile wynika z dat. Pokój pozostaje ten sam, chyba że oferta jawnie dopuszcza zmianę. |
| Restauracja | Dobór jednego stolika lub dozwolonej kombinacji dla grupy. | Zajęte są konkretne stoliki. Suma wolnych krzeseł w różnych salach nie tworzy stolika. |
| Pakiet wieloetapowy | Badanie 09:00–09:20, przerwa, konsultacja 10:00–10:30. Zasoby obowiązkowe oraz wybór jednego ze specjalistów. | Wszystkie etapy przydzielone atomowo. Przerwa nie blokuje lekarza, jeśli wymaga tego wyłącznie badanie. |

**Przykład zmiany terminu w salonie.** Klient przenosi wizytę z 09:00 na 11:00. Plan obejmuje pracownika od 11:00 do 12:00 i fotel od 11:00 do 12:15. Jeśli o 12:10 fotel jest już potrzebny innej osobie, cała zmiana zostaje odrzucona, a rezerwacja na 09:00 pozostaje w mocy. Gdy salon dopuszcza dowolny fotel, planista może zaproponować inny i ponownie zweryfikować komplet zasobów. Ten sam mechanizm działa przy przenoszeniu rezerwacji z płatnością, ale decyzję o dopłacie podejmuje host.

W pierwszym wydaniu obsłużyć istniejące modele i pakiety z obowiązkowymi zasobami. Następnie dodać wystąpienia zajęć, najem ilościowy i noclegi. Dobór alternatyw i kombinacji stolików wymaga osobnego algorytmu z limitem liczby wariantów. Przekroczenie limitu oznacza niepełne wyszukanie, a nie brak wolnych miejsc. Ceny, podatki, operatorzy płatności i kanały sprzedaży pozostają rozszerzeniami hosta.

### Niezmienne reguły

1. Czas zajętości to przedział `[start, end)` w UTC, z `start < end`. Data grafiku zachowuje znaczenie daty kalendarzowej. Dla nowych modeli rozdzielić koniec zmiany, koniec dnia i pobyt od–do. Koniec dnia wyrażać jako początek kolejnego dnia lokalnego. Adapter wersji 4.x zachowuje dawny format na wyjściu dla usług całodniowych.
2. Ustalić strefę IANA lokalizacji lub tenanta raz na operację, z jawną strefą domyślną. Zapisać strefę i wersję reguł w rezerwacji. Przy nieistniejącej godzinie pominąć proponowany termin lub odrzucić ręczny zapis, przy dwuznacznej wymagać jednoznacznego przesunięcia UTC. Sprawdzić również dni 23- i 25-godzinne. Do tego czasu zachować obecne `Intl` za interfejsem i porównać zachowanie z Temporal w testach.
3. Dla każdego zasobu w każdym punkcie czasu suma aktywnych jednostek nie przekracza pojemności. Zdarzenia końca rozliczyć przed początkiem o tej samej godzinie. Liczyć wspólnie inne pozycje tej samej rezerwacji, ważne holdy i rezerwacje w statusach blokujących. Przenosząc rezerwację, odjąć jej stary plan dokładnie raz. Zewnętrzna niedostępność może wyłączać cały zasób.
4. Zmiana czasu, liczby osób, usługi lub ponowne wejście w status blokujący wymaga przeliczenia właściwych alokacji. Zmiana notatki zachowuje historyczny plan. Zmiana reguł katalogu nie zmienia po cichu przyjętych rezerwacji. Zmniejszenie pojemności wymaga kontroli istniejących zobowiązań.
5. Przy tej samej wersji danych, tym samym czasie, aktorze i ofercie wynik kwalifikacji terminu jest wspólny. Lista może być próbkowana co 15 min. Brak konkretnego startu na liście nie oznacza sam w sobie zakazu startów spoza siatki. Oferta bez holdu nie gwarantuje utrzymania miejsca.

## 4. Jak bezpiecznie zapisać rezerwację

### Jedna transakcja i jeden właściciel ponowień

1. **Granica wejścia.** Dekodować jawne DTO, ograniczyć rozmiar, sprawdzić tożsamość i dostęp do zakresu. Uruchomić dozwolone transformacje hosta, ponownie zwalidować wynik. Zbudować plan wstępny i pobrać stan synchronizacji zewnętrznej bez trzymania blokad.
2. **Wejście w transakcję.** W pierwszym etapie Payload nadal rozpoczyna transakcję kolekcji. Operacje wewnętrzne korzystają z tego samego `req`. Jeśli API komend otworzy transakcję wcześniej, hook dołącza do niej. W trybie wymagającym spójności odrzucić zmianę zajętości bez działającej transakcji. Nigdy nie wykonywać równoległych operacji w tej samej sesji MongoDB.
3. **Idempotencja.** Dla nowego API zapisać unikalny klucz złożony z zakresu, aktora lub sesji gościa, rodzaju operacji i klucza klienta. Zapisać też skrót znormalizowanej intencji. Taki sam klucz z inną treścią zwraca konflikt. Identyczne powtórzenie zwraca wcześniej zatwierdzony wynik po ponownej autoryzacji. Po naruszeniu unikalności odczytać wynik poza przerwaną transakcją. Nie przechowywać w nim jawnego tokenu ani danych do płatności.
4. **Blokady i świeże dane.** Przyjąć globalną kolejność dla klucza operacji, dokumentów rezerwacji i holdów, a następnie zasobów. Dla zmiany terminu blokować sumę starych i nowych zasobów w stabilnej kolejności. Zachować zasadę [wymuszenia zapisu](../../src/hooks/reservations/acquireBookingLock.ts) na wspólnym rekordzie, zapewnić zmianę wartości przy każdym zapisie. Po uzyskaniu blokad wczytać stan w transakcji, sprawdzić wersję dokumentu i grafiku, uprawnienia, TTL oraz zajętość. Gdy plan wymaga innych blokad, od początku wykonać próbę w nowej transakcji. Zmiany grafiku i pojemności muszą uczestniczyć w tym samym protokole, np. przez zwiększenie wersji na zasobie.
5. **Decyzja i zapis.** Zapisać dokument Payload, alokacje, wynik operacji i zdarzenia do wysyłki. Konwersja holdu sprawdza jego sekret, zakres, powiązanie z klientem, jeśli wymagane, oraz dokładny plan i termin ważności. Dopiero wtedy pomija własne alokacje i zastępuje je rezerwacją. Dokonać warunkowej zmiany stanu `active → converted`. Wygaśnięcie i zwolnienie konkurują o ten sam rekord. Błąd dowolnego kroku wycofuje całość.
6. **Po zatwierdzeniu.** Zwrócić wyłącznie dozwolone pola. Tylko właściciel całej transakcji może ją ponowić po rozpoznanym błędzie przejściowym, z limitem czasu, prób i losowym opóźnieniem. Przy nieznanym wyniku zatwierdzenia najpierw sprawdzić zapis operacji. Unikać ponawiania na ślepo i rozpoznawania błędów po ich treści.

**Integracja z cyklem Payload.** `beforeChange` normalizuje, blokuje i sprawdza. `afterChange` może wykorzystać powstałe ID do zapisu alokacji i zdarzeń w tej samej transakcji. Nie wywoływać rekurencyjnie `payload.create` rezerwacji z jej hooka. W kluczowych miejscach sprawdzić zgodność ostatecznie zapisanego dokumentu z planem, również po hookach hosta i zmianach pól. Usunięcia i operacje zbiorcze objąć analogiczną ochroną albo jawnie odmówić ich wykonania. Udowodnić wycofanie całego zapisu na obsługiwanych wersjach Payload. Dla endpointu z odtwarzaniem odpowiedzi wykonać obsługę klucza przed wywołaniem `create` w zewnętrznej transakcji komendy. Sam hook nie potrafi zwrócić istniejącego dokumentu zamiast nowego.

### Dane i wydajność

| Dane | Własność i indeksy do sprawdzenia |
| --- | --- |
| `reservations`, `holds` | Dokument biznesowy, wersja, zakres, strefa, utrwalone reguły i plan. Dla holdów hash losowego tokenu, stan i czas wygaśnięcia. TTL w zapytaniu działa nawet przy zatrzymanym sprzątaniu. |
| `allocations` | Wewnętrzny, odtwarzalny indeks zajętości zapisywany synchronicznie. Klucz właściciela, segmentu i zasobu, zajęte jednostki, początek i koniec z buforami, termin wygaśnięcia. Jeden wpis na konkretną alokację. Brak publicznego CRUD. |
| `operations` | Unikalność klucza operacji, skrót intencji, referencja do wyniku, retencja co najmniej przez okno ponowień. Dla powtórzenia wydania sekretu holdu wymagana bezpieczna sesja i osobny mechanizm odzyskania lub ponownego wydania. |
| `outbox` | Zdarzenia zatwierdzone z rezerwacją. Unikalny identyfikator, wersja rezerwacji, typ, termin kolejnej próby, dzierżawa, liczba prób. Wrażliwe dane pobierane przez autoryzowany proces na żądanie. |

W pierwszej kolejności grupować odczyty według identyfikatorów, wczytywać usługi i grafiki raz na próbę oraz liczyć profil zajętości raz na zasób i zakres. Dla 10 zasobów na każdym z trzech adapterów odnotowałem 53 wywołania odczytu przy wyszukiwaniu oraz 97 przy zapisie. Nie są to liczby zapytań sieciowych. Bufor danych musi być lokalny dla operacji i czyszczony po zmianie transakcji. Nie współdzielić wyniku kontroli dostępności między zapisami.

Wydzieloną tabelę lub kolekcję alokacji włączać po zmierzeniu prostszej wersji i sprawdzeniu migracji. To indeks, który musi być kompletny przed dopuszczeniem zapisów korzystających z niego. W PostgreSQL porównać indeksy z zakresem `tstzrange` i GiST z przenośnym zapytaniem `blockedStart < end AND blockedEnd > start` po zakresie i zasobie. Wykluczenie nakładania można stosować tylko dla zasobów wyłącznych przy właściwej obsłudze wygasania holdów. Nie rozwiązuje sumowania jednostek. W MongoDB porównać złożone indeksy z prefiksem zakresu i zasobu przez `explain`. Nie dokładać Redis do ścieżki poprawności.

### Dostęp, integracje i błędy

- Każda operacja otrzymuje `Actor`, `Scope`, `Channel`, `now` i strefę. Dla gości zakres wyprowadzać z zaufanego mapowania hosta. W instalacji wielodostępnej zweryfikować członkostwo i przynależność wszystkich usług, zasobów, klientów oraz holdów. Obsłużyć też relacje `hasMany`. Współdzielony fizyczny zasób ma jeden klucz blokady i licznik pojemności niezależnie od liczby tenantów. Innemu tenantowi pokazać jedynie zajętość.
- Oddzielić uprawnienia do obsługi klienta, zmiany statusu, pominięcia grafiku oraz zarządzania katalogiem. Wymagać jawnej konfiguracji zaufanych kolekcji personelu. Ograniczyć `skipReservationHooks` do kontrolowanych migracji z audytem i odbudową alokacji. Wysyłać nowe pola hosta tylko z listy dozwolonych pól. Limity żądań anonimowych pozostają także po stronie infrastruktury hosta.
- W nowym API zwracać stabilne kody i `retryable`. Niepoprawne dane → 400, odmowa dostępu → 403 lub ukryte 404, brak pojemności albo nieaktualna wersja → 409, wyczerpanie prób po rozpoznanym konflikcie → 409 z możliwością ponowienia, niedostępna zależność krytyczna → 503. Nieznany błąd → 500 z identyfikatorem diagnostycznym. Dotychczasowe odpowiedzi mapować oddzielnie. UI lokalizuje kody, nie analizuje tekstu błędów.
- Kalendarz informacyjny może działać przy awarii z ostrzeżeniem. Dla kalendarza obowiązkowego wymagać świeżego, wersjonowanego stanu i odmawiać przy przekroczeniu dopuszczalnego wieku. Lokalna transakcja nie zapewnia wyłączności u obcego dostawcy. Jeśli wymaga on potwierdzenia, stosować stan oczekujący, uzgodnienie i kompensację. Nie utrzymywać blokady bazy podczas połączenia HTTP.
- Dostarczanie zdarzeń co najmniej raz wymaga deduplikacji u odbiorcy. Zadanie Payload Jobs lub proces hosta pobiera zdarzenia po zatwierdzeniu, respektuje kolejność wersji, ponawia błędy przejściowe i odkłada trwale błędne zdarzenia do ręcznej obsługi. Przetestować opóźnione i powtórzone powiadomienia płatnicze. Po wygaśnięciu holdu wykonać ponowną kontrolę lub zwrot zgodnie z polityką hosta. Status płatności jest niezależny od statusu wizyty.

## 5. Decyzja o Effect TS

**Proponuję pilotaż po stronie serwera.** Wersja `effect@4.2.1` sprawdzona w rejestrze wymaga według [README pakietu](https://www.npmjs.com/package/effect/v/4.2.1) TypeScript ≥5.9, Node ≥22.19 oraz trybu strict. Wtyczka deklaruje Node `^18.20.2 || >=20.9.0`, używa TS 5.7.3 i ma strict. Narzucenie tej zależności wszystkim odbiorcom 4.x zmieniłoby warunki wsparcia.

| Opcja | Korzyść | Koszt i decyzja |
| --- | --- | --- |
| TypeScript, funkcje czyste, unie wyników, Promise | Prosta przenośna domena. Naturalna integracja z Payload i obecnymi testami. | Programista odpowiada za klasyfikację błędów i cykl życia operacji. To wariant bazowy do porównania. |
| Effect 4 w adapterze integracji | Typowane błędy, harmonogram ponowień, ograniczona współbieżność, kontrola czasu, zasobów i śledzenia wykonania. | Osobny runtime i kompetencje zespołu. Porównać na dostarczaniu zdarzeń z outboxa. W 4.x eksperyment poza paczką główną. |
| Przepisanie całej wtyczki na Effect | Jednolity styl dla zespołu już pracującego z Effect. | Wymusza zmianę API, testów i wymagań środowiska. Odradzam przy obecnym profilu błędów. |

W pilotażu wstrzyknąć porty odbiorcy, magazynu zdarzeń i zegara przez warstwy Effect. Rozróżniać trwałe odrzucenie, limit, awarię transportu i nieznany wynik. Uruchamiać program na granicy procesu i jawnie mapować wynik na Promise. Zatrzymanie włókna nie wycofuje operacji bazy ani już wysłanego HTTP. Zachować idempotencję i propagować `AbortSignal` tam, gdzie dostawca go obsługuje. Zastosować dokładnie jeden budżet ponowień na operację.

Włączyć rozwiązanie dopiero po porównaniu z wersją Promise na tych samych testach awarii, po sprawdzeniu rozmiaru paczek klienta i zgodności typów odbiorcy. Bez wyraźnego uproszczenia obsługi awarii pozostać przy Promise. [Plan prac](./rollout.md) nie zależy od przyjęcia Effect.
