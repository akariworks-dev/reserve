# Gotowe biblioteki dla Reserve i aplikacji integrujących

Po rekonesansie wykonaliśmy [próby integracji i awarii](./payment-experiment.md). Poniżej opisano etap wstępny.

Rekonesans z 15 grudnia 2026 r. Punktem odniesienia jest Reserve 1.5.0
(`383c125`). Rekomendacja do prototypu, bez wyboru zależności produkcyjnej.

**Na razie nie zakładajmy projektu Akari Payments.** Istnieją biblioteki
wielu operatorów. Największa luka dotyczy ustalenia, co zrobić z konkretną
wizytą po niepewnym wyniku płatności. Ten fragment zależy od semantyki
Reserve i wymaga [testów integracji](./external-workflows.md).

## Jak ocenialiśmy kandydatów

Szukaliśmy biblioteki serwerowej dla Node.js i TypeScript, którą można osadzić
bez narzucania CMS, bazy i interfejsu klienta. Ważne są też wymienne adaptery,
jawne ograniczenia metod, obsługa bez danych karty, odczyt stanu, klucze
operacji, weryfikacja zdarzeń i testy kontraktu.

Daty i wersje pochodzą z metadanych npm. Linki w tabelach prowadzą do
projektów i konkretnych wydań. Dla PayFanout, Medusy Payment i Orvacon
sprawdziliśmy też wybrane pliki archiwów npm. To przegląd statyczny.
Nie uruchamialiśmy kodu dostawców, ich testów ani kont testowych operatorów.
Data publikacji i liczba opiekunów npm są sygnałami utrzymania. Nie mierzą
czasu reakcji na błędy ani liczby aktywnych autorów.

## Płatności

| Kandydat | Wydanie npm i data | Co daje i gdzie jest granica |
| --- | --- | --- |
| [Stripe Node](https://github.com/stripe/stripe-node), MIT | [23.3.0](https://registry.npmjs.org/stripe/23.3.0), 08.12.2026 | Oficjalny SDK jednego operatora, historia npm od 2011 r. Punkt odniesienia do próby z kartą i płatnością natychmiastową. Host utrwala przebieg zakupu. |
| [PayFanout](https://github.com/donapulse/payfanout), MIT | [core 4.5.0](https://registry.npmjs.org/@payfanout/core/4.5.0), 30.09.2026, [Stripe 3.0.2](https://registry.npmjs.org/@payfanout/adapter-stripe-server/3.0.2), 01.10.2026 | Najlepszy kandydat do porównania w TypeScript. Osobne adaptery serwerowe, kontrakt możliwości i testy. Krótka historia od lipca 2026, jeden opiekun npm. |
| [Hyperswitch Prism](https://github.com/juspay/connector-service), Apache-2.0 | [0.8.0](https://registry.npmjs.org/hyperswitch-prism/0.8.0), 24.11.2026 | Bezstanowa warstwa wielu operatorów. Dwa konta opiekunów npm, kod natywny, ok. 538 MiB po rozpakowaniu. Wymaga sprawdzenia platformy, zakresów Node i obsługi tokenów dla każdego operatora. Bez własnego mechanizmu ponowień. |
| [Medusa Payment](https://github.com/medusajs/medusa/tree/develop/packages/modules/payment), MIT | [2.24.0](https://registry.npmjs.org/@medusajs/payment/2.24.0), 14.12.2026 | Model sesji, pobrań i zwrotów. Warto użyć w aplikacji z Medusą. Serwis korzysta z jej frameworka i transakcji. |
| [Orvacon](https://github.com/orvacon/orvacon), MIT | [0.3.0](https://registry.npmjs.org/@orvacon/paykit/0.3.0), 22.06.2026 | Ciekawy podział możliwości operatora w `dist/connector.d.ts`. Cztery wydania w ciągu trzech dni, wczesny interfejs, udokumentowane próby głównie z Iyzico. |
| [Payments SDK](https://github.com/aashahin/payments-sdk), MIT | [0.8.0](https://registry.npmjs.org/@abshahin/payments-sdk/0.8.0), 02.08.2026 | Obsługuje m.in. PayPal i Stripe. Kwoty jako liczby w jednostkach głównych wymagają konwersji. Deduplikacja zdarzeń po stronie hosta. |

### Co wynika z kodu

- W [adapterze Stripe](https://unpkg.com/@payfanout/adapter-stripe-server@3.0.2/src/adapter.ts)
  domyślne pobranie jest automatyczne. Dla autoryzacji trzeba jawnie ustawić
  `captureMethod: "manual"`. Adapter przekazuje klucze do Stripe i udostępnia
  odczyt płatności. Wymaga `stripe ^22.6.2`, więc porównanie z bezpośrednim
  SDK 23 wymaga osobnego sprawdzenia zgodności wersji.
- [Testy serwerowe PayFanout](https://unpkg.com/@payfanout/conformance@3.1.0/src/server.ts)
  obejmują m.in. powtórzenie klucza i zmiany w podpisanej treści. Zakres zależy
  od danych testowych adaptera. Nadal trzeba zasymulować utratę odpowiedzi
  po wykonaniu operacji oraz awarię między zapisem wizyty i zleceniem pobrania.
  Adapter Adyen według projektu otrzymuje wynik przez webhook. Wspólny
  interfejs nie może zakładać, że zawsze da się odpytać operatora.
- W [Medusie](https://unpkg.com/@medusajs/payment@2.24.0/dist/services/payment-module.js)
  warto prześledzić `refundPayment_`. Serwis serializuje zwroty, porównuje
  kwotę przy powtórzeniu klucza i oddziela zapis od wywołania operatora.
  To dobry wzorzec testów także dla hosta bez Medusy.

[PayKit](https://github.com/getpaykit/paykit) skupia się na rozliczeniach
Stripe, subskrypcjach i uprawnieniach. Pełny [Hyperswitch](https://github.com/juspay/hyperswitch)
to opcja dla hosta, który chce osobnej platformy płatniczej. Oba rozwiązania
mają szerszy zakres wdrożeniowy niż adapter potrzebny do jednej wizyty.

### Polska i dostępność metod

W Stripe [BLIK](https://docs.stripe.com/payments/blik) i
[Przelewy24](https://docs.stripe.com/payments/p24) nie obsługują ręcznego
pobrania. W [PayU Europe](https://developers.payu.com/europe/pl/docs/payment-flows/capture-and-cancel/)
odbiór zależy m.in. od konfiguracji punktu płatności i statusu zamówienia.
Nie przenośmy założeń między operatorami. Spośród sprawdzonych bibliotek
[payu-pl 0.0.3](https://registry.npmjs.org/payu-pl/0.0.3) pochodzi z 2015 r.,
a [SDK Przelewy24](https://github.com/zagi/przelewy24-ts-sdk) ma w npm
[jedno wydanie](https://registry.npmjs.org/@zagi_14/przelewy24-ts-sdk) z maja 2026 r.
Brakuje podstaw, aby uznać je za długoterminową zależność Reserve.

## Pozostałe domeny

| Potrzeba | Kandydat | Rekomendacja dla hosta |
| --- | --- | --- |
| Arytmetyka kwot | [Dinero.js](https://dinerojs.com/) [2.0.2](https://registry.npmjs.org/dinero.js/2.0.2), MIT, 13.03.2026 | Przydatne do podziałów i zaokrągleń. Przy jednej ustalonej kwocie wystarczy kontrola waluty i bezpiecznej liczby całkowitej. |
| Cenniki | [Medusa Pricing](https://docs.medusajs.com/resources/commerce-modules/pricing) [2.24.0](https://registry.npmjs.org/@medusajs/pricing/2.24.0), MIT, 14.12.2026 | Wykorzystać istniejące listy cen i reguły w sklepach z Medusą. Dla gabinetu wystarczy wersjonowana wycena hosta. |
| Powiadomienia | [Novu](https://github.com/novuhq/novu), [SDK 3.22.0](https://registry.npmjs.org/@novu/api/3.22.0), 14.12.2026 | Odbiorca zdarzeń Reserve przy wielu kanałach. Wymaga usługi lub własnego wdrożenia. Rdzeń MIT, część funkcji komercyjna. |
| Zadania w tle | [pg-boss](https://github.com/timgit/pg-boss) [12.42.1](https://registry.npmjs.org/pg-boss/12.42.1), MIT, 15.12.2026 | Opcjonalna kolejka hosta korzystającego z PostgreSQL. Ponowienie zadania nadal wymaga klucza operacji u operatora. |
| Trwałe procesy | [DBOS](https://github.com/dbos-inc/dbos-transact-ts) [5.7.0](https://registry.npmjs.org/@dbos-inc/dbos-sdk/5.7.0), MIT, 24.11.2026 | Rozważyć przy wielu długich procesach. Dla jednej wizyty zacząć od dziennika i istniejącego mechanizmu pracy w tle hosta. |

## Decyzja po prototypie

Porównać bezpośredni SDK i PayFanout na tych samych scenariuszach, najpierw
z symulatorem, potem w środowisku testowym operatora. Wybrać PayFanout,
jeśli przejdzie próby i drugi wymagany operator skorzysta z tego samego
kontraktu bez utraty danych potrzebnych do odzyskiwania. Przy jednym
operatorze preferować oficjalny SDK. Jeśli host już obsługuje płatności,
najpierw podłączyć jego istniejącą usługę.

Osobną bibliotekę Akari Works rozważyć dopiero po wykazaniu powtarzalnej
luki także poza rezerwacjami. Do wydzielenia integracji Reserve wystarczy
wykazanie, że dwa niezależne wdrożenia powielają tę samą koordynację wizyt.
