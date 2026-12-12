# Wyniki i odtwarzanie pomiarów

[Projekt architektury](./README.md) · [Plan wdrożenia](./rollout.md)

Pomiar z 12.12.2026 dla `f76231630ceef8e3a4343dc6250c11ad3eb645b8`. Node 22.24.0, pnpm 9.15.9, Payload i adaptery 3.86.0, Vitest 4.0.18. Dane testowe, jedna maszyna, bez zewnętrznego ruchu. Próby architektoniczne uruchomiono tymczasowo poza stałym zestawem testów. W drzewie aplikacji nie zmieniono zależności, kodu ani testów.

## Istniejące testy

| Uruchomienie | Zaliczone | Niezaliczone | Pominięte |
| --- | ---: | ---: | ---: |
| Domyślna konfiguracja Vitest, MongoDB 7.0.14 replica set, w tym testy jednostkowe i komponenty | 843 | 0 | 0 |
| PostgreSQL 18.7, trzy pliki dotyczące współbieżności, holdów i ponowień | 21 | 0 | 0 |
| SQLite w pamięci, `transactionOptions: {}`, te same trzy pliki | 18 | 3 | 0 |

W SQLite obie próby jednoczesnego zajęcia trzech jednostek dały po jednej skutecznej operacji zamiast trzech. W trzecim przypadku jedna rezerwacja się udała, a pięciu pozostałych klientów dostało HTTP 500. To przypadki z [opisu współbieżności](../concurrency.md). Dokumentacja wskazuje na utratę kodu sterownika w adapterze Drizzle. Ten pomiar potwierdza objawy. Nie dowodzi bezpieczeństwa każdej konfiguracji ani przewagi wydajnościowej jednej bazy.

Pełny przebieg obejmował 70 plików Vitest. W przypadku SQL uruchomiono wskazany podzbiór. Część pozostałych testów tworzy własne połączenie MongoDB, np. [availabilityReasonPayload](../../dev/helpers/availabilityReasonPayload.ts). Nie testowano Playwright, usług produkcyjnych, zewnętrznego operatora płatności ani przyszłych wersji Payload.

### Polecenia

Uruchamiać z katalogu projektu po `pnpm install --frozen-lockfile`. Korzystać wyłącznie z izolowanych baz testowych. [Konfiguracja dev](../../dev/payload.config.ts) używa automatycznego tworzenia schematu i danych. Usunąć z otoczenia wiązania prowadzące do rzeczywistych baz. Domyślne testy potrzebują binariów MongoDB Memory Server.

```bash
unset PG_URL SQLITE SQLITE_URL DATABASE_URL MEMORY_DB_URI
pnpm test:int run --maxWorkers=3

suites=(dev/concurrency.int.spec.ts dev/bookingRetry.int.spec.ts dev/holds.int.spec.ts)
PG_URL="${TEST_PG_URL:?set a disposable PostgreSQL database URL}" CI=true pnpm test:int run "${suites[@]}"
SQLITE=1 pnpm test:int run "${suites[@]}"
```

W pomiarze PostgreSQL działał tymczasowo na lokalnym gnieździe Unix, z uwierzytelnianiem systemowym. Użyto serwera PostgreSQL 18.7 z pakietu `@embedded-postgres/linux-x64@18.7.0-beta.19` zainstalowanego poza repozytorium. Po pomiarze serwer został zatrzymany.

## Zgodność oferty z zapisem i liczba odczytów

Próba wykonuje rzeczywiste funkcje endpointów z uproszczonym obiektem żądania i prawdziwym Payload. Obejmuje hooki kolekcji. Pomija serwer HTTP, middleware, przeglądarkę oraz uwierzytelnianie. Domyślna strefa UTC, poniedziałek 8 kwietnia 2030, zerowe bufory poza wskazanym holdem. Po tej dacie wybrać inny przyszły poniedziałek.

Wyniki były takie same dla trzech adapterów.

| Obserwacja | Odczyt | Zapis gościa przez handler `/reserve/book` |
| --- | --- | --- |
| `day` | Początek 09:00, koniec 17:00 | 201, koniec 23:59:59.999 |
| `buffer` | Brak 11:00 po holdzie z buforem do 11:30 | 201, zapis 11:00–12:00 |
| `closure` | 0 terminów, powód `empty_intersection` | 201, zapis 14:00–15:00 |

Poniżej sumy wywołań `payload.find`, `payload.findByID` oraz `payload.count` zliczonych przez `vi.spyOn`. Jedna usługa wymaga zasobu głównego i odpowiednio 0, 4 lub 9 dodatkowych zasobów. Każdy ma jeden grafik. Odczyty podczas przygotowania danych są pominięte.

| Zasoby | Oferta (find / findByID / count) | Suma | Rezerwacja (find / findByID / count) | Suma |
| ---: | --- | ---: | --- | ---: |
| 1 | 3 / 5 / 0 | 8 | 5 / 10 / 0 | 15 |
| 5 | 15 / 13 / 0 | 28 | 18 / 34 / 0 | 52 |
| 10 | 30 / 23 / 0 | 53 | 33 / 64 / 0 | 97 |

To pomiar wywołań metod Local API. Pojedyncze wywołanie może korzystać z pamięci podręcznej albo skutkować wieloma zapytaniami. Nie obejmuje bezpośrednich operacji blokowania, kosztu indeksów i rozkładu czasów odpowiedzi.

### Skrypt diagnostyczny

Poniższy blok można tymczasowo zapisać jako `dev/architecture-probe.spec.js` i wykonać przez `pnpm test:int run dev/architecture-probe.spec.js` z tym samym wyborem adaptera co wyżej. Używa ustawień dev bez trybu MT. **Zaliczenie skryptu oznacza odtworzenie przypadku diagnostycznego.** Sprawdza status 201 także w przypadkach, które docelowo mają być odrzucone. Nie dodawać go w tej postaci do stałych testów akceptacyjnych.

```js
import config from '@payload-config'
import { getPayload } from 'payload'
import { test, expect, vi } from 'vitest'
import { resolveConfig } from '../src/defaults.js'
import { createBookingEndpoint } from '../src/endpoints/createBooking.js'
import { createCheckAvailabilityEndpoint } from '../src/endpoints/checkAvailability.js'
import { takeHold } from '../src/services/HoldService.js'

test('observe booking decisions', async () => {
  const payload = await getPayload({ config })
  try {
    const options = resolveConfig({
      allowGuestBooking: true,
      defaultBufferTime: 10,
      slotHolds: { enabled: true },
    })
    const day = '2030-04-08'
    const at = (hour) => day + 'T' + hour + ':00.000Z'
    const req = () => ({ payload, user: null, headers: new Headers() })
    const add = async (collection, data) => (await payload.create({ collection, data })).id
    const newService = (name, props = {}) =>
      add('services', {
        name,
        active: true,
        duration: 60,
        bufferTimeBefore: 0,
        bufferTimeAfter: 0,
        ...props,
      })
    let resource = await add('resources', { name: 'Probe', active: true, quantity: 1 })
    const schedule = (name, exceptions = []) =>
      add('schedules', {
        name,
        resource,
        active: true,
        scheduleType: 'recurring',
        recurringSlots: [{ day: 'mon', startTime: '09:00', endTime: '17:00' }],
        exceptions,
      })
    const book = async (service, hour) => {
      const data = {
        service,
        resource,
        startTime: at(hour),
        guest: { name: 'Example', phone: '+12025550123' },
      }
      const response = await createBookingEndpoint(options).handler({
        ...req(),
        json: async () => data,
      })
      expect(response.status).toBe(201)
      return (await response.json()).endTime
    }
    const available = async (service) => {
      const url =
        'http://localhost/api/reserve/availability?' +
        new URLSearchParams({ resource, service, date: day })
      const response = await createCheckAvailabilityEndpoint(options).handler({ ...req(), url })
      expect(response.status).toBe(200)
      return response.json()
    }
    const plain = await newService('Regular')
    const allDay = await newService('Day', { durationType: 'full-day' })
    const buffered = await newService('Setup', { bufferTimeAfter: 30 })
    await schedule('Normal')
    const dayOffer = (await available(allDay)).slots[0]
    const end = await book(allDay, '09:00')
    console.log('PROBE day:', dayOffer.end, end)
    const r2 = await add('resources', { name: 'Probe 2', active: true, quantity: 1 })
    // Switch to a fresh resource for the remaining scenarios.
    resource = r2
    await schedule('Normal 2')
    const hold = await takeHold({
      config: options,
      req: req(),
      resourceId: resource,
      serviceId: buffered,
      startTime: new Date(at('10:00')),
    })
    expect(hold.ok).toBe(true)
    const offered = (await available(plain)).slots.some((s) => s.start === at('11:00'))
    console.log('PROBE buffer:', offered, await book(plain, '11:00'))
    await schedule('Closure', [{ date: at('00:00') }])
    const closed = await available(plain)
    console.log('PROBE closure:', closed.slots.length, closed.reason, await book(plain, '14:00'))
    const reads = ['find', 'findByID', 'count'].map((k) => vi.spyOn(payload, k))
    const reset = () => reads.forEach((spy) => spy.mockClear())
    const totals = () => reads.map((spy) => spy.mock.calls.length)
    for (const n of [1, 5, 10]) {
      const ids = []
      for (let j = 0; j < n; j++) {
        resource = await add('resources', {
          name: 'Probe ' + n + ' ' + j,
          active: true,
          quantity: 1,
        })
        await schedule('Work ' + n + ' ' + j)
        ids.push(resource)
      }
      const service = await newService('Pack ' + n, { requiredResources: ids.slice(0, -1) })
      reset()
      const slots = await available(service)
      const lookup = totals()
      expect(slots.slots.length).toBeGreaterThan(0)
      reset()
      await book(service, '10:00')
      console.log('PROBE calls:', n, lookup, totals())
    }
  } finally {
    vi.restoreAllMocks()
    await payload.destroy()
  }
})
```

## Próba zgodności Effect

Sprawdziłem `npm view effect dist-tags` i README dystrybucji `effect@4.2.1` oznaczonej wtedy jako `latest`. W odrębnym katalogu poza repozytorium wykonałem minimalną próbę typowanego ponowienia. Kod zasymulował dwa błędy z SQLSTATE 40001, po czym zakończył się wynikiem `ok 3`. Nie korzystał z Payload ani z prawdziwej transakcji.

```ts
import { Effect, Data } from "effect"
class Contention extends Data.TaggedError("Contention")<{}> {}
class StorageError extends Data.TaggedError("StorageError")<{ cause: unknown }> {}
let attempts = 0
const oneTry = Effect.tryPromise({
  try: async () => { if (++attempts < 3) throw { code: '40001' }; return 'ok' },
  catch: cause => (cause as {code?:string})?.code === '40001' ? new Contention() : new StorageError({cause})
})
const run = Effect.retry(oneTry,{times: 2, while: err => err._tag === 'Contention'})
console.log(await Effect.runPromise(run), attempts)
```

Kompilacja jako `check.mts` z `tsc --strict --skipLibCheck --module nodenext --target ES2022 check.mts` na TS 5.9.3 i wykonanie `node check.mjs` na Node 22.24.0 powiodły się. Na TS 5.7.3 przeszedł także sam test typów przykładu z `--noEmit --skipLibCheck`. Tak wąska próba nie rozszerza deklarowanego przez Effect wsparcia dla TypeScript ≥5.9 i Node ≥22.19. Nie mierzono przepustowości ani narzutu biblioteki w aplikacji.
