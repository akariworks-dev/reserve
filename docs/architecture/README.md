# Architektura Reservation Engine

## Propozycje dla 1.6

[Lokalna próba 1.6.0-rc.1](./rc-1.6-rehearsal.md) obejmuje archiwa npm, zgodność z 1.5.0 i powrót do starszego adaptera.

[Wyniki porównania Stripe, PayFanout i Prism](./payment-experiment.md) zawierają decyzję po prototypie.

1. [Rekonesans bibliotek](./ecosystem.md) porównuje gotowe rozwiązania dla płatności i pozostałych domen.
2. [Granice odpowiedzialności](./domain-boundaries.md) rozdzielają decyzje silnika i aplikacji.
3. [Procesy zewnętrzne](./external-workflows.md) opisują uprawnienia, ponowienia i odzyskiwanie.
4. [Projekt płatności](./payments-1.6.md) obejmuje depozyty, dwa tryby pobrania i anulowanie.

## Dotychczasowe wydania

[Weryfikacja wydania 1.5.0](./final-review-1.5.md) obejmuje zgodność z RC2, zmianę tagu, aktualizację i odtworzenie bazy.

[Projekt list oczekujących w 1.5](./waitlist-1.5.md) opisuje kolejkę, czasowe oferty i współpracę z seriami wizyt.

[Weryfikacja wydania 1.4.0](./final-review-1.4.md) obejmuje zgodność z RC3 i 1.3.0, odtwarzanie danych oraz pomiary blokad.

[Serie wizyt w 1.4.0](./recurrence-1.4.md) obejmują podgląd dostępności i zapis całej serii w transakcji PostgreSQL.

[Kalendarze 1.3.0-rc.5](./calendar-1.3.md) opisują eksport rezerwacji, Outlook, Google FreeBusy oraz magazyny w pamięci i w PostgreSQL.

[Samodzielny silnik 1.2.0](./standalone.md) opisuje aktualny model rezerwacji, granice modułów, blokady, rozszerzenia i obsługę zdarzeń. [Instrukcja integracji](../../packages/integration.md) zawiera przykłady API i migracji.

[Weryfikacja wydania 1.2.0](./final-review-1.2.md) obejmuje porównanie archiwów z RC4, zamrożenie API i zgodność z wcześniejszymi wersjami.

[Audyt po 1.2.0-rc.3](./audit-1.2.md) obejmuje automatyczny przydział, koszty blokad PostgreSQL i poprawkę granicy lokalnej doby.

[Przegląd końcowy przed 1.0.0](./final-review-1.0.md) opisuje zamrożenie API RC2, próby z pięcioma wersjami SDK i warunki wdrożenia.

[Audyt przed 1.0.0](./audit-1.0.md) obejmuje zgodność API, wyniki prób aktualizacji i warunki wdrożenia.

## Materiały historyczne

Poniższe analizy dotyczą wcześniejszych wersji. Wyniki pomiarów odnoszą się do opisanych w nich konfiguracji.

- [Projekt definicji ofert w 0.7.0](./booking-definitions.md)
- [Archiwum analiz starej wtyczki Payload 3](https://github.com/akariworks-dev/reserve/tree/legacy/payload3-v5/docs/architecture)
