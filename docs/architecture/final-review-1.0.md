# Przegląd końcowy przed 1.0.0

13 grudnia 2026 r. · Punkt odniesienia [1.0.0-rc.2](https://github.com/akariworks-dev/reserve/commit/7f71719ce2a696e1e9305637183dfcae3c3329ac)

**Rekomendacja — zachować API RC2 dla rdzenia, kontraktów, SDK i natywnego PostgreSQL.** Po uproszczeniu importów sygnatury i wyniki prób zgodności pozostały takie same. Przed wdrożeniem produkcyjnym pozostaje próba obciążenia i odtworzenia całej aplikacji na docelowej infrastrukturze. Numer wersji pakietów pozostał bez zmian.

## Które granice zachować

| Obszar | Decyzja i uzasadnienie |
| --- | --- |
| Serwer | Dla typowej aplikacji używać `createReserve` i wiązać tożsamość w `forRequest`. Dla transakcji aplikacji używać raz skonfigurowanego `createReserveFactory`. Ten sam zestaw reguł obsłuży odczyty i zapisy na różnych połączeniach. Zachować `createReservationEngine` dla kodu z instancją magazynu i jawnym aktorem. |
| Administracja | Pozostawić `forAdmin` poza interfejsem klienta. Aplikacja sprawdza uprawnienie do konkretnego zakresu przed przekazaniem `manageCatalog: true`. [Przykład](../../packages/integration.md#check-the-catalog) zawiera teraz jawne sprawdzenie uprawnienia. |
| Przeglądarka | Utrzymać `@reserve/contracts` bez zależności serwerowych. SDK udostępnia w JavaScript `createReserveClient` i `ReserveApiError`. Typy kontraktów można importować również z SDK. Walidatory w czasie wykonania pochodzą z kontraktów. |
| Rozszerzenia | Zachować `/extensions` dla reguł i odbiorców. Reguły są synchroniczne i dostają dane tylko do odczytu. Odbiorcy działają po zatwierdzeniu i deduplikują po `deliveryId`. Uzgodnić retencję kluczy z okresem ponowień, ręcznych wznowień i odtwarzania kopii. |
| Magazyn | Utrzymać `/storage`, atomowość operacji, kolejność blokad i wynik `Transaction.lock` dopuszczający `void` lub katalog. Dla każdej implementacji uruchamiać `verifyStorage` na odizolowanych danych. |
| Zakres dodatkowy | Obie wtyczki i narzędzia testowe podlegają kontroli zmian. Adapter Payload 4 pozostaje eksperymentalny. Wtyczka Payload 3 w katalogu głównym ma osobny cykl wydawniczy. |

[Przewodnik wyboru API](../../packages/integration.md#choose-an-entry-point) rozróżnia fabrykę magazynów od instancji magazynu. [Test kompilacji](../../packages/contract/consumer.ts) sprawdza też, czy TypeScript odrzuca błędne powiązanie transakcji i niezweryfikowane uprawnienie.

## Uproszczenia w silniku

Usunięto wewnętrzny moduł `input.ts`. Walidatory i typy planu trafiają do modułów bezpośrednio z kontraktów. [Operacja przesunięcia planu](../../packages/engine/src/plan.ts) znajduje się teraz obok porównania kształtu rezerwacji. Wyszukiwanie i planer pobierają czas trwania z tego samego modułu. Usunięto też pośredni eksport wyboru zasobów przez `ranges.ts`.

Zachowano osobne [wiązanie operacji](../../packages/engine/src/execution.ts) i [reguły poleceń](../../packages/engine/src/commands.ts). Pierwsze gwarantuje wspólną obsługę blokad, powtórzeń, zapisu i kolejki dla siedmiu komend. Drugie ocenia stan rezerwacji i zmianę planu. Ich połączenie utrudniłoby sprawdzanie, czy zapytania działają bez transakcji zapisu.

## Jak wykrywać zmiany publicznego API

- [Wzorzec](../../packages/contract/public-api.txt) sprawdzono względem oryginalnych ośmiu archiwów RC2 po weryfikacji SHA-256. Obejmuje 11 ścieżek, 56 eksportów JavaScript i 220 nazw widocznych w deklaracjach TypeScript. Liczby uwzględniają ponowne eksporty na każdej ścieżce.
- [Test granic](../../packages/contract/boundaries.test.js) porównuje nazwy eksportów, rodzaje wartości JavaScript i deklaracje własnych typów osiągalnych z publicznego API. Tekst deklaracji uwzględnia też pomocnicze typy prywatne. Zmiana formatowania deklaracji przez TypeScript lub nazwy parametru może wymagać przeglądu różnicy mimo zachowania zgodności.
- [Test HTTP](../../packages/contract/protocol.test.js) ma osobną listę operacji, pól wejściowych i kodów sukcesu. Sprawdza ścieżki, metodę POST, serializację SDK i odrzucanie pól z innych operacji oraz `scope` i `principal`. Walidację wartości i zagnieżdżonych danych sprawdzają testy funkcjonalne.
- W oddzielnej kopii dodano wymagane pole do pomocniczego typu zapytania, dodatkowy eksport SDK i zmieniono kod utworzenia z 201 na 202. Testy zgłosiły wszystkie trzy różnice.

[Procedura przeglądu](../../packages/README.md#review-a-public-api-change) wymaga oceny różnic. W linii 1.x zachować dotychczasowe importy, wywołania, statusy, kody błędów i możliwość ponowienia operacji. Rozszerzenia API sprawdzać również ze starszym klientem. Nowe pola żądań wdrażać najpierw po stronie serwera. Zmianę łamiącą zgodność zaplanować na następną wersję główną.

## Weryfikacja

Próby wykonano lokalnie na Node 24.22.3, TypeScript 5.9.3 i PostgreSQL 17.12. [Próba natywna](../../packages/contract/upgrade.js) rozpoczynała się na pustej bazie dla każdej wersji. [Próba HTTP](../../packages/contract/upgrade-http.js) uruchamiała poprzednie SDK przez lokalny serwer z bieżącymi procedurami Payload 4 i PostgreSQL. Bieżący SDK ponawiał zapisy w tym samym zakresie, z tym samym użytkownikiem i kluczem operacji.

| Wersja źródłowa | Porównania planów | Powtórzenia natywne | Odczyt po powrocie do starszego kodu | Operacje HTTP | Powtórzenia przez obecny SDK |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0.17.0 | 480/480 | 8/8 | 1/1 | 13/13 | 8/8 |
| 0.18.0 | 480/480 | 8/8 | 1/1 | 13/13 | 8/8 |
| 0.19.0 | 480/480 | 8/8 | 1/1 | 13/13 | 8/8 |
| 1.0.0-rc.1 | 480/480 | 8/8 | 1/1 | 13/13 | 8/8 |
| 1.0.0-rc.2 | 480/480 | 8/8 | 1/1 | 13/13 | 8/8 |

Każdy przebieg natywny zawierał 272 niepuste wyniki planera. Po ponowieniu operacji porównano sześć tabel, po nowym zapisie sprawdzono powrót do starszej wersji i dostarczono dziewięć zdarzeń. Każdy starszy SDK odczytał także `not_found` z HTTP 404. Próbę HTTP dla RC2 powtórzono na SQLite.

[Przywrócenie kopii](../../packages/contract/restore.js) objęło dane silnika i kliniki, zajętość, sesje oraz wznowienie dostaw. Test 1000 jednoczesnych prób i 100 ponowień pozostawił jedną rezerwację, jedno potwierdzenie i jedno zdarzenie. Liczby zapytań katalogowych dla utworzenia, ponowienia, przeniesienia i anulowania wyniosły odpowiednio 3, 0, 3 i 1 w każdym z trzech wariantów magazynu.

### Obciążenie kliniki

[Scenariusz](../../packages/contract/clinic-soak.js) obejmował czterech klientów, wyszukiwanie, zakup, wyświetlenie i anulowanie wizyty. Każda seria miała pięć sekund rozgrzewki i dziesięć okien po 60 sekund. Procesy korzystały z oddzielnych lokalnych klastrów PostgreSQL, częściowo równolegle na jednej maszynie z innymi testami. Wyniki służą ocenie spójności danych. Różnice czasów nie pozwalają wnioskować o zmianie wydajności.

| Seria | Pełne cykle | Żądania HTTP | Zatwierdzone transakcje | Dostawy | Najwyższe p95 zakupu (ms) | Najwyższe p99 zakupu (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| RC2 | 9004 | 36016 | 18192 | 36384 | 284,21 | 367,47 |
| Po uproszczeniu | 8708 | 34832 | 17568 | 35136 | 266,28 | 439,58 |

Cykle i żądania dotyczą wyłącznie dziesięciu okien. Liczniki transakcji i dostaw obejmują też rozgrzewkę. Podane percentyle to najwyższe wartości z pojedynczych okien. W obu seriach liczba nieudanych zapisów wyniosła zero. Każde zamówienie zakończyło się anulowaniem w rewizji 4. Po ostatnim cyklu nie pozostały aktywne przydziały ani zaległe dostawy.

### Przed wdrożeniem

1. Na docelowej infrastrukturze uzgodnić limity p95 i p99 oraz dopuszczalny czas oczekiwania na połączenie i dostawę zdarzeń. Powtórzyć dłuższą próbę z docelowym mechanizmem autoryzacji, siecią i procesem obsługi kolejki. Lokalny test używa danych syntetycznych i opróżnia kolejkę po każdej grupie operacji.
2. Przywrócić wspólną kopię danych aplikacji i silnika z rolami, uprawnieniami i stanem odbiorców. Zmierzyć czas odzyskania oraz możliwą utratę danych. Sprawdzić ponowienie zapisu po utracie odpowiedzi i wznowienie dostaw.
3. Dla Payload 4.0.0-beta.14 ponowić ocenę po ustabilizowaniu API sesji. Pełne sprawdzenie deklaracji z przykładami klientów CMS wykazało 67 błędów w `payload` i jeden w `@payloadcms/translations`. Osobne kompilacje klientów natywnych, przykładów PostgreSQL i administratora oraz deklaracji własnych pakietów przeszły. [Wcześniejszy audyt](./audit-1.0.md) opisuje ograniczenia integracji z CMS.
