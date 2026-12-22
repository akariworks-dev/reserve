# Gdzie powinny żyć reguły rezerwacji?

**Propozycja po przeglądzie 0.7.0 · 13 grudnia 2026 · `ac228f5`**

Stan po wdrożeniu opisuje [architektura standalone 0.8.0](./standalone.md). Poniższy przegląd i skrypt zachowują stan 0.7.0. Wersja 0.8.0 wiąże ofertę przez `forRequest({ scope, principal, offering })`. [Instrukcja integracji](../../packages/integration.md#define-an-offering-on-the-server) zawiera działający format definicji. Przegląd dotyczy `packages/`. Starsza wtyczka Payload 3 ma osobny model.

## Decyzja, którą rekomenduję

Wydzielić **wersjonowaną definicję rezerwacji po stronie serwera** i stosować ją w całym cyklu życia. Zacząć wewnątrz `@akariworks/reserve`. Zostawić jedną bibliotekę, wspólną transakcję z aplikacją i jawnie rejestrowane wtyczki.

Dziś katalog opisuje usługę i zasoby. Plan opisuje konkretny wybór. Brakuje miejsca na wymaganie „ten produkt składa się z konsultacji i badania, które musi rozpocząć się w ciągu 15 minut od końca konsultacji”. Można je zapisać osobno w zapytaniu planera i w polityce aplikacji. Po zmianie limitu trzeba pamiętać o obu miejscach, także gdy klient przenosi wizytę sprzed zmiany.

Rozróżniłbym trzy rzeczy.

| Informacja | Kto ją ustala | Przykład | Co dzieje się przy zapisie |
| --- | --- | --- | --- |
| Definicja rezerwacji | Serwer dla danego zakresu danych | Oba etapy obowiązkowe, odstęp 0–15 min, wymagany kalendarz | Silnik rozwiązuje właściwą wersję i sprawdza cały plan |
| Preferencje wyszukiwania | Klient | Najlepiej rano, odstęp do 5 min, najpierw Anna | Mogą zawęzić wyniki. Klient może zmienić zdanie |
| Konkretny plan | Klient proponuje, silnik weryfikuje | Anna o 09:00, badanie o 10:10 | Silnik wylicza alokacje, sprawdza bieżącą dostępność i zapisuje wybór |

**Test rozstrzygający** — jeżeli aplikacja ma odrzucić poprawny technicznie plan przesłany bez wcześniejszego wyszukiwania, dana zasada musi być dostępna przy zapisie. W szczególności nie wystarczy identyfikator etapu nadany przez klienta.

## Sześć obserwacji z działającego API

Próby wykonano osobno na `memoryStorage` z ustalonym zegarem. Kod do powtórzenia znajduje się na końcu. Część wyników odpowiada wprost [udokumentowanym obowiązkom aplikacji](../../packages/integration.md). Pokazują koszt integracji i granice gwarancji.

| Priorytet | Co się wydarzyło | Skąd wynika zachowanie | Wniosek |
| --- | --- | --- | --- |
| Wysoki, jeśli sprzedajemy pakiety | Planer z limitem 15 min wybrał 09:00–10:00 i 10:00–11:00. Po przesunięciu drugiego etapu na 13:00 ocena oraz zapis przeszły. | [Planer](../../packages/engine/src/planner.ts) interpretuje zależności jako parametry wyszukiwania. [Create](../../packages/contracts/index.ts) zawiera klucz i plan. | Kryterium obowiązkowe powinno pochodzić z serwera. Opcjonalny filtr klienta nadal może zniknąć. |
| Wysoki przed płatnościami | Wizytę na 09:00 zablokowano o 07:59 do 08:04. Przy 60 min wyprzedzenia konwersja o 08:01 zwróciła `policy_denied`. Zasób pozostał zajęty. | [Cykl życia](../../packages/engine/src/lifecycle.ts) wyznacza TTL, [komenda](../../packages/engine/src/commands.ts) ponownie sprawdza [okno rezerwacji](../../packages/engine/src/domain/bookingWindow.ts). | Ustalić, do kiedy można rozpocząć zakup i do kiedy można go zakończyć. |
| Wysoki dla wymaganych kalendarzy | Z danymi kalendarza termin był zajęty. Pominięcie źródła w drugim kontekście tego samego zakresu dało dostępność. | [Dane wejściowe](../../packages/engine/src/index.ts) domyślnie zawierają pustą listę. [Kontrola świeżości](../../packages/engine/src/facts.ts) obejmuje dostarczone źródła. | Definicja musi określać wymagane źródła. Brak danych i pusty kalendarz wymagają różnych odpowiedzi. |
| Średni, na granicy czasu | Podczas odczytu zajętości minął termin na przeniesienie wizyty. `evaluate` z wykluczeniem zwróciło dostępność, a `previewReschedule` zwróciło `notice_required`. | [Wykluczenie](../../packages/engine/src/ranges.ts) sprawdza termin przed odczytem. [Ocena](../../packages/engine/src/facts.ts) ustala czas po odczycie. | Dostępność i zgoda na przeniesienie to osobne wyniki. Reguły czasowe dotyczące tej samej decyzji powinny dostać ten sam czas. |
| Średni przy migracji | Dwa równoległe etapy zużyły poprawnie dwie jednostki wspólnej puli. Po odwzorowaniu na format historyczny import zwrócił `duplicate_allocation`. | [Import](../../packages/engine/src/import.ts) identyfikuje duplikat przez zasób i początek. Format historyczny pomija tożsamość etapu. | Zachować ostrożność importera dla starych danych. Do przenoszenia nowych rezerwacji potrzebny jest format z ID etapów. |
| Średni przy wielu odbiorcach | Pierwszy odbiorca zakończył pracę, drugi zawiódł. Ponowienie całego zdarzenia wywołało pierwszego ponownie z tym samym `deliveryId`. | [Dispatcher](../../packages/engine/src/events.ts) wykonuje pętlę po odbiorcach. Trwałe potwierdzenia należą do aplikacji. | Przy wymaganej niezależności odbiorców przechowywać stan każdego doręczenia, zachować deduplikację. |

## Jak ma działać definicja

Przykładowy kształt danych dla dwóch etapów. Na początek wystarczy niemutowalna konfiguracja TypeScript w aplikacji, walidowana przy starcie.

```ts
const definition = {
  id: 'consultation-with-scan',
  version: 3,
  steps: [
    { key: 'exam', serviceId: 'visit' },
    { key: 'scan', serviceId: 'other', after: 'exam', maxGapMinutes: 15 },
  ],
  requiredCalendars: ['clinic'],
}
```

- **Wybór definicji.** Aplikacja wiąże dozwoloną ofertę ze zweryfikowanym zakresem i uprawnieniami. Może udostępnić np. `api.forOffering('consultation-with-scan')`. Serwer wybiera aktywną wersję dla nowej sprzedaży. Klient może podać oczekiwaną wersję w celu wykrycia nieaktualnej oferty. Nie może wybrać starszej, łagodniejszej wersji ani ominąć wymagań ogólną ścieżką `bookings.create`. Prosta usługa otrzymuje jednoetapową definicję. Ogólne API dla swobodnych planów wymaga jawnego uprawnienia.
- **Powiązanie etapów.** Serwer sprawdza kompletność, krotność, przypisanie usług i dopuszczalne zasoby. Klucz pozycji definicji jest odrębny od ID etapu klienta. Odstępy liczymy na rzeczywistych końcach usług. Bufory dotyczą zajętości zasobu.
- **Wersjonowanie.** Zapisać referencję do definicji i powiązania etapów na `Claim`. Wersje używane przez żywe rezerwacje muszą pozostać dostępne. Dla konwersji i przesunięcia tej samej wizyty zachować warunki produktu. Zmiana produktu wymaga jawnej ponownej kwalifikacji. Bieżące uprawnienia, wyłączenia zasobów, pojemność i świeżość danych pozostają obowiązujące. Anulowanie i zwolnienie blokady nie powinny zależeć od dostępności kalendarza.
- **Ponowienia.** W znormalizowanej intencji uwzględnić wskazaną ofertę oraz ewentualną oczekiwaną wersję. Po autoryzacji i zablokowaniu klucza najpierw rozpoznać ponowienie. Nie obliczać tożsamości poprzedniej komendy z dzisiejszej aktywnej wersji. Identyczny zakup ponowiony po wdrożeniu wersji 4 nadal dostaje potwierdzenie wersji 3.
- **Dane wymagane.** Strefa grafiku i lista wymaganych źródeł wynikają z konfiguracji placówki oraz oferty. Host dostarcza lokalne kopie kalendarzy. Silnik sprawdza ich obecność, wiek i pokrycie przedziału razem z buforami. Dzisiejszy `CalendarSnapshot` wymagałby jawnego zakresu lub deklaracji kompletności. Świeża kopia nadal nie zapewnia wyłączności zapisu w obcym systemie.

## Jeden zestaw reguł, różne sposoby wykonania

```text
Definicja serwera + preferencje → kandydaci z search / findPlans ─┐
Konkretny plan z API lub poprzedniej rezerwacji ──────────────────┤
                                                                 ↓
    Powiązanie etapów → rozwinięcie planu → ocena z faktami i czasem
                                             ├─ oferta / podgląd
                                             └─ decyzja pod blokadami → zapis → outbox
```

[Planowanie](../../packages/engine/src/planning.ts) i [ocena](../../packages/engine/src/decision.ts) już współdzielą sporą część logiki. Warto rozwinąć te moduły. Proponuję trzy granice wewnętrzne.

1. **Definicja i plan.** Raz przetłumaczyć wymagania na ograniczenia, których używają generator i walidator kompletnego planu. Generator może wcześniej odrzucić niemożliwą kombinację. Polityki wymagające pełnej wizyty działają dopiero na całym planie. Zachować wyspecjalizowaną ścieżkę `prepareFixed` i porównywać ją testami z oceną pełną. Nie wykonywać odczytów magazynu dla każdego terminu.
2. **Decyzja.** Oddzielić pobieranie danych od funkcji, która dostaje operację, poprzedni stan, plan, wymagane fakty i jeden `nowMs`. Sprawdzić właściciela przed odczytem z wykluczeniem. Po ostatnim odczycie sprawdzić termin wykluczenia według czasu decyzji. Zachować osobną semantykę `availability.evaluate` i `previewReschedule`. Pierwsza ocenia zasoby, druga także przejście. Wewnętrznie zachować kod odmawiającej polityki zwracany przez [deniedBy](../../packages/engine/src/policies.ts). Publicznie zwracać bezpieczną przyczynę.
3. **Zapis.** [Wykonawca komend](../../packages/engine/src/commands.ts) odpowiada za klucz ponowienia, blokady, odczyt pod blokadami i atomowy zapis. Decyzja zwraca proponowany stan i alokacje. Adapter utrwala je wraz z potwierdzeniem i zdarzeniem. Podgląd nie autoryzuje późniejszego zapisu. Zmiana danych między żądaniami może zmienić wynik.

Dla reguły minimalnego wyprzedzenia rekomenduję na początek skrócić ważność blokady do najbliższego znanego terminu utraty prawa do zakupu. Jeśli polityka dopuszcza dokładnie 08:00:00.000, a `expiresAt` jest granicą wyłączną, pierwszą niedopuszczalną milisekundą jest 08:00:00.001. Jeżeli biznes chce dać pełne pięć minut na płatność, trzeba jawnie ustalić, że minimalne wyprzedzenie obowiązuje przy rozpoczęciu zakupu. Pozostałe warunki nadal podlegają kontroli. Aplikacja powinna mieć procedurę wycofania autoryzacji płatności po odmowie konwersji.
## Gdzie kończą się wtyczki

| Potrzeba | Właściwe miejsce | Uzasadnienie |
| --- | --- | --- |
| Kolejność usług, role, obowiązkowa sala, maksymalny odstęp | Definicja i istniejący katalog | Planer może ograniczyć liczbę kombinacji, zapis może odtworzyć regułę |
| Dodatkowa odmowa na podstawie dostępnych danych | Obecne `BookingPolicy` i `TransitionPolicy` | Funkcja synchroniczna, bez własnych odczytów i skutków ubocznych |
| Najwyżej trzy aktywne wizyty pacjenta | Rozszerzenie protokołu transakcji | Dwie komendy na różne sale mogą wspólnie naruszyć limit |
| Wiadomości i integracje po zatwierdzeniu | Osobny proces obsługujący outbox | Zawodna sieć, ponowienia i trwałe potwierdzenia nie wymagają trzymania blokad rezerwacji |

**Limit pacjenta jako test architektury.** Przy dwóch zajętych miejscach i limicie trzech dwie równoległe próby na różne zasoby mogą obie zobaczyć wolne miejsce. Zwykła polityka nie wystarczy. Gdy pojawi się pierwszy taki wymóg, rozszerzyć [Transaction](../../packages/engine/src/types.ts) o jawne klucze blokad i odczyt zajętości limitu. Zdefiniować, czy blokada czasowa liczy się do limitu i kiedy wizyta przestaje się liczyć. Używać właściciela, także gdy zapis wykonuje recepcjonista.

Proponowana kolejność to klucz komendy, klucze limitów, zasoby, usługi. W każdej grupie stosować stały porządek i uwzględniać stare oraz nowe klucze. Po uzyskaniu blokad powtórzyć odczyt i przerwać próbę, jeżeli wymagany zbiór się rozszerzył. Zmiana terminu zastępuje wcześniejszy wkład. Konwersja nie nalicza tej samej wizyty dwa razy. Wygaśnięcie działa bez procesu sprzątającego. Każdy zapis zmieniający limit, w tym import online, musi respektować ten sam protokół. Pierwszą implementację sprawdzić w PostgreSQL na oddzielnych połączeniach. Dopiero drugi przypadek użycia pokaże, jaka część powinna stać się publicznym kontraktem rozszerzeń.

Doręczanie można rozwijać niezależnie. Dla pary zdarzenie–odbiorca zapisać stan pod kluczem `(scope, eventId, consumerName)`, czas dzierżawy i termin ponowienia. Potwierdzać każdego odbiorcę osobno. Awaria po wysyłce przed zapisem sukcesu nadal pozwala na powtórzenie, dlatego odbiorca potrzebuje stabilnego `deliveryId`.

## Kolejność wdrażania i kryteria odbioru

1. **Jeden pakiet kliniki od wyszukania po zmianę terminu.** Wprowadzić definicję w konfiguracji i powiązanie z rezerwacją. Sprawdzić przez silnik i HTTP zamianę usługi, usunięcie etapu, duplikat, przesunięcie o 16 minut oraz przesłanie planu bez wyszukiwania. Dopilnować, żeby nie dało się ominąć reguły przez zwykłe utworzenie rezerwacji lub blokady. Zachować trzy zbiorcze odczyty dla typowego `findPlans` bez wykluczenia.
2. **Czas i wymagane dane.** Sprawdzić brak, niepełny zakres i przeterminowanie źródła, przekroczenie terminu w trakcie odczytu, moment wygaśnięcia blokady oraz zmianę wersji pomiędzy blokadą, konwersją i ponowieniem. Odmowa pod blokadami nie zostawia częściowego zapisu. Zwolnienie zasobu działa podczas awarii kalendarza.
3. **Testy zgodności w każdej zmianie.** Przy stałych danych, zegarze, operacji i uprawnieniach oferta z obu wyszukiwarek powinna przejść pełną ocenę i próbę utworzenia na niezależnej kopii stanu. Uwzględnić zmiany czasu, bufory, zasoby współdzielone i alternatywy. Porównać koszt z [benchmarkiem dostępności](../../packages/contract/availability-benchmark.js). Rozszerzyć [test granic](../../packages/contract/boundaries.test.js) o zakaz zależności czystych reguł od magazynu i transportu.
4. **Przed kolejnym wdrożeniem wymagającym limitów, migracji lub niezależnych doręczeń** dodać odpowiednio test dwóch klientów PostgreSQL o ostatnie miejsce pacjenta, próbę eksportu i importu dwóch równoległych etapów lub awarię drugiego odbiorcy po sukcesie pierwszego. Każde z tych rozszerzeń ma osobną granicę odpowiedzialności.

**Koszt i alternatywy.** Dla pojedynczego formularza wystarcza istniejąca polityka oraz plan przechowywany po stronie aplikacji. Wspólna definicja opłaca się przy wielu kanałach sprzedaży lub rozbudowanych produktach i wymaga obsługi starych wersji. Na start wystarczy jeden model danych oraz funkcje TypeScript. Uniwersalny język reguł, magistrala komend, event sourcing i osobna usługa zwiększyłyby liczbę kontraktów przed ustaleniem semantyki produktu. Wydzielenie usługi ma sens, kiedy kilka aplikacji potrzebuje jednego właściciela wspólnej puli i akceptuje koszt rozdzielenia transakcji zakupu.

## Powtórzenie obserwacji

Na rewizji `ac228f5` po zbudowaniu pakietów (`cd packages && npm run build`) uruchomić poniższy kod w katalogu `packages` przez `node --input-type=module` ze standardowego wejścia. Asercje opisują stan 0.7.0. Nie są wymaganiem utrzymania tych wyników w nowym modelu.

<details>
<summary>Sześć prób na magazynie w pamięci</summary>

```js
import assert from 'node:assert/strict'
import { createReserve } from '@akariworks/reserve'
import { importClaims } from '@akariworks/reserve/admin'
import { bookingWindowPolicy } from '@akariworks/reserve/extensions'
import { memoryStorage } from '@akariworks/reserve-testing'
import { catalog, clock, query, stage, visits } from './contract/fixtures.js'

const identity = { scope: 'clinic', principal: 'patient' }
const at = time => Date.parse('2032-01-05T' + time + 'Z')
const visit = visits([stage])
function setup(seed = catalog(), config = {}) {
  const store = memoryStorage(seed)
  const reserve = createReserve({ storage: () => store, clock, ...config })
  return { reserve, store, api: reserve.forRequest(identity) }
}

// 1. Odstęp w wyszukiwarce
{
  const { api } = setup()
  const [{ plan }] = await api.availability.findPlans({
    range: query.range, limit: 1,
    steps: [
      { id: 'exam', serviceId: 'visit', resources: { allOf: ['staff0'] } },
      { id: 'scan', serviceId: 'other', resources: { allOf: ['staff1'] }, maxGapMinutes: 15 },
    ],
  })
  assert.deepEqual(plan.steps.map(s => Date.parse(s.startTime)), [at('09:00'), at('10:00')])
  plan.steps[1].startTime = '2032-01-05T13:00Z'
  plan.steps[1].endTime = '2032-01-05T14:00Z'
  assert.equal((await api.availability.evaluate({ plan })).available, true)
  assert.equal((await api.bookings.create({ plan, key: 'book' })).status, 'pending')
}

// 2. Ważność blokady i czas konwersji
{
  let now = at('07:59')
  const { api, store } = setup(catalog(), {
    clock: () => now, policies: { booking: [bookingWindowPolicy({ minimumNoticeMinutes: 60 })] },
  })
  const { id, revision, expiresAt } = await api.holds.create({ key: 'hold', plan: visit })
  assert.equal(expiresAt, at('08:04'))
  now = at('08:01')
  await assert.rejects(api.holds.convert({ id, revision, key: 'convert' }), { code: 'policy_denied' })
  assert.equal((await store.claim(id)).status, 'held')
}

// 3. Brak źródła
{
  const { reserve, api } = setup()
  const providers = [{
    code: 'clinic', version: '1', asOf: clock(), maxAgeMs: 1000,
    intervals: [{ resource: 'staff0', blockedStart: at('09:00'), blockedEnd: at('10:00') }],
  }]
  const other = reserve.forRequest({ ...identity, providers })
  assert.equal((await other.availability.evaluate({ plan: visit })).reason, 'slot_taken')
  assert.equal((await api.availability.evaluate({ plan: visit })).available, true)
}

// 4. Termin przeniesienia mija podczas odczytu
{
  let now = at('07:59:59')
  let advance = false
  const { api } = setup({
    ...catalog(),
    onRead(name) { if (advance && name === 'busy') now = at('08:00:01') },
  }, { clock: () => now, rules: { rescheduleNoticeMinutes: 60 } })
  const { id, revision } = await api.bookings.create({ plan: visit, key: 'book' })
  advance = true
  const plan = visits([{ ...stage, startTime: '2032-01-05T11:00Z' }])
  const result = await api.availability.evaluate({ plan, excludeReservationId: id })
  assert.equal(now, at('08:00:01'))
  assert.equal(result.available, true)
  await assert.rejects(api.bookings.previewReschedule({ id, revision, plan }), { code: 'notice_required' })
}

// 5. Utrata informacji w formacie historycznym
{
  const seed = catalog()
  seed.resources.at(-1).quantity = 2
  const { api, store } = setup(seed)
  const plan = visits([stage, { ...stage, resource: 'staff1' }])
  const receipt = await api.bookings.create({ plan, key: 'team' })
  const { actor, id, lines, status } = await store.claim(receipt.id)
  const legacy = lines.map(({ stepId, required, role, ...line }) => line)
  await assert.rejects(importClaims(memoryStorage(seed), {
    clock, claims: [{ id, actor, status, lines: legacy }], pendingUntil: 'end',
  }), { code: 'duplicate_allocation' })
}

// 6. Ponowienie po częściowym sukcesie
{
  const seen = []
  const consumers = [
    { name: 'a', deliver(_, ctx) { seen.push(ctx.deliveryId) } },
    { name: 'b', deliver() { throw new Error('offline') } },
  ]
  const { reserve, api, store } = setup(catalog(), { plugins: [{ name: 'both', consumers }] })
  await api.bookings.create({ plan: visit, key: 'book' })
  const event = store.inspect().events[0]
  for (let i = 0; i < 2; i++) {
    await assert.rejects(reserve.outbox.dispatch({ scope: identity.scope, event }), /offline/)
  }
  assert.equal(seen.length, 2)
  assert.equal(new Set(seen).size, 1)
}
```

</details>
