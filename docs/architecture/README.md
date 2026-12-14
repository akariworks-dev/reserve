# Architektura Reservation Engine

[Projekt serii wizyt w 1.4](./recurrence-1.4.md) opisuje prototyp reguł cyklicznych i proponowany zapis transakcyjny.

[Kalendarze 1.3.0-rc.5](./calendar-1.3.md) opisują eksport rezerwacji, Outlook, Google FreeBusy oraz magazyny w pamięci i w PostgreSQL.

[Samodzielny silnik 1.2.0](./standalone.md) opisuje aktualny model rezerwacji, granice modułów, blokady, rozszerzenia i obsługę zdarzeń. [Instrukcja integracji](../../packages/integration.md) zawiera przykłady API i migracji.

[Weryfikacja wydania 1.2.0](./final-review-1.2.md) obejmuje porównanie archiwów z RC4, zamrożenie API i zgodność z wcześniejszymi wersjami.

[Audyt po 1.2.0-rc.3](./audit-1.2.md) obejmuje automatyczny przydział, koszty blokad PostgreSQL i poprawkę granicy lokalnej doby.

[Przegląd końcowy przed 1.0.0](./final-review-1.0.md) opisuje zamrożenie API RC2, próby z pięcioma wersjami SDK i warunki wdrożenia.

[Audyt przed 1.0.0](./audit-1.0.md) obejmuje zgodność API, wyniki prób aktualizacji i warunki wdrożenia.

## Materiały historyczne

Poniższe analizy dotyczą wcześniejszych wersji. Wyniki pomiarów odnoszą się do opisanych w nich konfiguracji.

- [Projekt definicji ofert w 0.7.0](./booking-definitions.md)
- [Analiza wtyczki Payload 3](./history.md) i [pomiary początkowe](./baseline.md)
- [Przegląd jakości](./quality.md), [ochrona zapisów](./hardening.md) i [plan wdrożenia](./rollout.md)
- [Audyt wtyczki z czerwca 2026](../reviews/2026-06-10-full-plugin-review.md)
