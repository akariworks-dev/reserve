# Audyt przed 1.0.0

13 grudnia 2026 r. · Punkt odniesienia [0.19.0](https://github.com/akariworks-dev/reserve/commit/e68f5adf8ab469f42c184a80c7c115894224ff4b) · Osiem prywatnych pakietów `@reserve/*`

**Rekomendacja — przygotować kandydata do wydania rdzenia z PostgreSQL.** Przed zamrożeniem API trzeba określić zakres wsparcia dla adapterów, ustalić zasady zmian typów i sprawdzić odtworzenie bazy w środowisku docelowym. Dla integracji z Payload 4 zalecam utrzymanie statusu eksperymentalnego do czasu weryfikacji stabilnej wersji zależności.

## Co obejmuje proponowana gwarancja zgodności

| Obszar | Co zachować w ramach 1.x | Co wymaga decyzji |
| --- | --- | --- |
| `@reserve/contracts`, `@reserve/sdk` | 13 metod, ścieżki POST, kody odpowiedzi, kształt planu, wyniku i potwierdzenia, obsługa anulowania żądania | Nowe pola wejścia wymagają najpierw aktualizacji serwera. Starsze serwery odrzucają nieznane pola. |
| `@reserve/engine` i `/admin` | Wiązanie kontekstu przez `createReserve` i `createReserveFactory`, uprawnienia, rewizje, idempotencja, zmiany katalogu | Główny moduł eksportuje też niskopoziomowe `createReservationEngine`, walidatory i funkcje pomocnicze. Zachować istniejące importy lub jawnie ogłosić ich wycofanie przed 1.0. |
| `@reserve/engine/extensions` i obie wtyczki | Konteksty tylko do odczytu, synchroniczne reguły, kolejność rewizji, stały `deliveryId` przy ponowieniu | Udokumentować okres przechowywania identyfikatorów u odbiorcy odpowiednio do czasu ponowień i ręcznego wznawiania. |
| `@reserve/engine/storage`, `@reserve/postgres`, `@reserve/testing` | Kontrakt transakcji, blokad, atomowego zapisu i odczytu potwierdzeń. Wymagać [testu magazynu](../../packages/testing/storage.js) dla nowych adapterów. | Ustalić wsparcie dla starszych implementacji i kodu wywołującego metody adaptera. Zmiana typu wyniku może wymagać poprawek po stronie wywołującego. |
| `@reserve/payload` | Zgodność tras i kontekstu autoryzacji z SDK | Określić wspierane wersje CMS i adapterów SQL. [Implementacja](../../packages/payload/src/storage.ts) korzysta z `payload.db.sessions[id].db`, więc zmiana obsługi sesji przez CMS może przerwać transakcje. |

Nazwy plików w `dist`, kolejność zapytań SQL i wewnętrzne klasy planera pozostają szczegółami implementacji. Publiczne ścieżki importu wyznacza pole `exports` każdego pakietu. W ramach testów sprawdzono 11 takich ścieżek i 56 eksportów dostępnych w JavaScript, licząc ponowne eksporty na każdej ścieżce.

## Wyniki prób aktualizacji

Na Node 24.22.3 i PostgreSQL 17.12 uruchomiono [test aktualizacji](../../packages/contract/upgrade.js) osobno dla każdego zestawu archiwów. Poprzedni adapter zakładał schemat i zapisywał dane w pustej bazie. Bieżący kod otwierał bazę, ponawiał polecenia i porównywał plany. Po tych operacjach zawartość sześciu tabel w badanym zakresie była identyczna.

| Wersja źródłowa | Trasy HTTP | Plany | Potwierdzenia | Ponowienie po powrocie do starszego kodu | Zdarzenia dostarczone |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0.17.0 | 13/13 | 480/480 | 8/8 | 1/1 | 9/9 |
| 0.18.0 | 13/13 | 480/480 | 8/8 | 1/1 | 9/9 |
| 0.19.0 | 13/13 | 480/480 | 8/8 | 1/1 | 9/9 |

- Każda seria obejmowała 272 niepuste wyniki planera. Porównano również kolejność propozycji. Sprawdzono od jednego do czterech zasobów, różne liczby gości, godziny, limity oraz wyłączenie istniejącej rezerwacji.
- Bieżący silnik potwierdził aktywną rezerwację. Poprzedni silnik i adapter zwróciły to samo potwierdzenie i zobaczyły nowy stan. Po opróżnieniu kolejki starszy kod odczytał zero oczekujących zadań. Próba dotyczyła wspólnego schematu PostgreSQL. Zmiana schematu wymaga osobnego testu migracji.
- Porównanie HTTP obejmowało nazwę operacji, ścieżkę i kod sukcesu. [Testy operacji](../../packages/contract/execution.test.js) sprawdzają też działanie SDK i obsługi żądań w bieżącym Payload. Próby między wersjami nie obejmowały migracji instalacji CMS ani wtyczki Payload 3.

[Instrukcja powtórzenia testu](../../packages/README.md#check-a-postgresql-upgrade) wymaga osobnej instalacji poprzedniej wersji i pustej lokalnej bazy. Zestaw archiwów musi pochodzić z zaufanego źródła. Test uruchamia ich kod.

## Zgodność typów i błędów

**SDK.** Odpowiedź HTTP z obiektem w polu `error` powodowała, że `ReserveApiError.code` był obiektem mimo deklaracji `string`. Test regresji odtworzył to na 0.19.0. Po poprawce SDK zachowuje status HTTP i tekstowe kody serwera. Dla pozostałych wartości i błędnego JSON zwraca `request_failed`. Poprawka wchodzi do następnej kompilacji SDK. Wcześniejsze archiwa pozostają bez zmian.

**Adaptery.** Przykładowe aplikacje TypeScript z 0.17.0 i 0.18.0 skompilowały się z bieżącymi deklaracjami. Od 0.18.0 metoda `Transaction.lock` może zwrócić `LockedCatalog`. Starszy adapter zwracający `Promise<void>` nadal działa. Funkcja deklarująca `Promise<void>` i wykonująca `return tx.lock([id], [])` kompiluje się w 0.17.0, ale w 0.18.0 i 0.19.0 zgłasza TS2322. Jeśli funkcja potrzebuje tylko blokady, rozwiązaniem jest jawne oczekiwanie na zakończenie operacji.

```ts
import type { Transaction } from '@reserve/engine/storage'

async function lockOne(tx: Transaction, id: string): Promise<void> {
  await tx.lock([id], [])
}
```

**Deklaracje.** [Test granic pakietów](../../packages/contract/boundaries.test.js) uruchamia pełną kontrolę własnych deklaracji osiągalnych z publicznych ścieżek. Wszystkie przeszły. [Pakowanie](../../packages/pack-local.js) sprawdza obecność plików JS i deklaracji dla każdej ścieżki.

Pełne polecenie `npx tsc -p contract --skipLibCheck false` w katalogu `packages/` z TypeScript 5.9.3 wykazało 68 błędów w zależnościach, w tym 67 w `payload` i jeden w `@payloadcms/translations`. Dotyczą m.in. brakujących typów React i ograniczeń typów generycznych. Wynik dotyczy tego zestawu zależności z Payload 4.0.0-beta.14. Przed objęciem CMS pełnym wsparciem trzeba powtórzyć kompilację w aplikacji z zależnościami panelu administracyjnego i zweryfikować pozostałe błędy.

## Przed wdrożeniem

1. **Powtarzalna kompilacja.** [CI samodzielnych pakietów](../../.github/workflows/standalone.yml) uruchamia `npm install` bez wersjonowanego pliku blokady w `packages/`. Dla kandydata do wydania zapisać dokładne wersje zależności, zweryfikować czystą instalację i zachować sumy archiwów.
2. **Odtworzenie danych.** W środowisku docelowym przywrócić kopię do oddzielnej bazy, sprawdzić zajętość, potwierdzenia, zadania w toku i kolejność zdarzeń. Zmierzyć czas odtworzenia i możliwą utratę danych. Test powrotu do wcześniejszego kodu w tej samej bazie tego nie mierzy.
3. **Obciążenie.** [Pomiary 0.19.0](../../packages/benchmarks.md#sustained-http-writes) obejmowały czterech klientów i 10 500 żądań HTTP lokalnie. Ustalić limity p95 i p99 dla docelowego ruchu, powtórzyć dłuższą próbę z rzeczywistą autoryzacją i monitorować oczekiwanie na połączenia oraz zaległe dostawy.
4. **Obsługa awarii.** Zweryfikować u odbiorcy deduplikację po `deliveryId` i procedurę wznawiania zatrzymanych zadań. [Testy awarii](../../packages/contract/postgres-faults.js) obejmują przerwanie sesji i zakleszczenie w PostgreSQL oraz symulowaną utratę odpowiedzi po zatwierdzeniu i awarię zapisu potwierdzenia dostawy.
