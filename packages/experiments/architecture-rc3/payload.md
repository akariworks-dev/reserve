# Adapter Payload po poprawkach w Reserve 2.0.0-rc.3

## Odczyt serii

W pierwszej próbie test widoku trzech wizyt zliczył trzy zapytania do dokumentów rezerwacji. Po zmianie zlicza jedno. [Test regresji](../../contract/payload-series.js) sprawdza też, czy włączenie hooka odczytu w trakcie tej samej transakcji wyłącza użycie wcześniej pobranych dokumentów.

Dla 100 wizyt porównałem dwie ścieżki tej samej kompilacji na PostgreSQL 17 z Payload 4.0.0-beta.15. [Skrypt](payload-series-reads.mjs) odczytuje te same identyfikatory w tej samej transakcji, następnie weryfikuje przez SDK kolejność całej serii.

| Układ | Pojedyncze odczyty używane przy edycji | Widok tylko do odczytu |
| --- | ---: | ---: |
| indexed | 100 | 1 |
| embedded | 100 | 1 |

Licznik obejmuje wywołania Drizzle SELECT pobierające treść rezerwacji. Pomija dziennik serii i obsługę transakcji. Wynik nie określa czasu odpowiedzi. Przy edycji trzeba ponownie odczytać bieżące dane po uzyskaniu blokad. Własne hooki mogą zmienić wynik każdej wizyty. Dlatego grupowanie obejmuje tylko widoki standardowych kolekcji z 2–100 wizytami.

## Zgodność odczytów i transakcji

- Zapis mógł zaakceptować zasób wyłączony przez hook odczytu. Po zablokowaniu wierszy adapter pobiera zmodyfikowane dokumenty z Local API. Własne kolekcje mogą wymagać dodatkowego zapytania pod blokadą.
- Zmiana właściciela przez hook mogła ominąć limit wizyt. Przy takich hookach adapter odczytuje kandydatów z przyszłym końcem w obrębie danego zakresu i filtruje właściciela po wykonaniu hooków. Na dużych kalendarzach warto przechowywać właściwego właściciela bezpośrednio w dokumencie i unikać zmian tożsamości przy odczycie.
- Ponowne użycie identyfikatora sesji mogło przekierować operację do innej transakcji. Adapter sprawdza także wpis sesji i połączenie. W razie podmiany zgłasza `transaction_lost`. Aplikacja odpowiada za wycofanie udostępnionej przez siebie transakcji.

[Scenariusze testowe](../../contract/payload.test.js) obejmują Payload 3.97.0 oraz 4.0.0-beta.15. Na każdej wersji przeszło 76 testów z PostgreSQL i 64 z SQLite.

## Odtworzenie pomiaru

Uruchom w katalogu `packages` z zainstalowanymi zależnościami. Ustaw `RESERVE_TEST_PG` na jednorazową bazę `reserve_contract` na `127.0.0.1`. Payload synchronizuje schemat, więc test wymaga osobnej bazy bez danych użytkowników.

```sh
npm run check
node experiments/architecture-rc3/payload-series-reads.mjs
```
