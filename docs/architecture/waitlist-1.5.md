# Listy oczekujących w Reserve 1.5

Propozycja dla opcjonalnego pakietu `@akariworks/reserve-waitlist`. Nazwy operacji są robocze. Wersja 1.4.0 nie udostępnia tego API.

## Stan prototypu

[Implementacja dla PostgreSQL i Payload](../../packages/waitlist/README.md) obsługuje konkretny plan lub przedział rozpoczęcia wizyty dla jednej usługi i wybranych wykonawców. Czas rozpoczęcia musi należeć do przedziału `[from, to)`. Host określa strefę czasową grafiku, a klient przekazuje chwile z przesunięciem UTC. Host wywołuje `poll` okresowo lub po zmianie dostępności. Priorytet obowiązuje w obrębie identycznego planu lub zestawu preferencji. Odmowa i wygaśnięcie kończą wpis. Nowe zgłoszenie zajmuje nowe miejsce w kolejce.

[Testy integracyjne](../../packages/contract/waitlist.test.js) obejmują między innymi wyścigi o ofertę, wycofanie transakcji po błędzie zapisu zdarzenia oraz zwolnienie miejsca przez anulowanie wizyty z serii. Pięć operacji HTTP obsługuje moduł `@akariworks/reserve-sdk/waitlist`. Host uruchamia `drain` do wysyłania podpisanych webhooków. [Próba odtworzenia](../../packages/contract/waitlist-recovery.js) sprawdza wznowienie dostaw, zajętość i awans kolejnej osoby. Wersja próbna 1.5.0-rc.1 wymaga zgodnych wersji wszystkich używanych pakietów Reserve. [Pomiary współbieżności](../../packages/benchmarks.md#waitlist-contention-on-postgresql) obejmują 1, 8 i 16 klientów.

## Przykład

Anna i Jan czekają na tę samą wizytę w piątek. Po anulowaniu wizyty z serii proces obsługujący kolejkę sprawdza aktualny grafik i zajętość. Anna ma pierwszeństwo. Silnik blokuje dla niej lekarza i gabinet do 10:05. O 10:05 oferta jest już nieważna. Jeśli Anna jej nie przyjęła, proces ponownie sprawdza dostępność przed złożeniem oferty Janowi. Jeśli Anna przyjęła ofertę o 10:04, ponowienie jej żądania o 10:06 zwraca poprzedni wynik.

## Proponowany kontrakt

| Operacja | Kto ją wywołuje | Wynik |
| --- | --- | --- |
| `join` | Klient | Wpis z preferencjami czasu, strefą IANA, usługą, liczbą osób i opcjonalnym wykonawcą |
| `get` | Właściciel | Stan wpisu, rewizja i ewentualna oferta z terminem ważności |
| `leave` | Właściciel | Wycofanie wpisu i zwolnienie aktywnej blokady |
| `accept` | Właściciel | Wynik konwersji blokady na wizytę według polityki potwierdzania hosta |
| `decline` | Właściciel | Zamknięcie oferty i zwolnienie blokady |
| `poll` | Proces hosta | Wygaszenie wpisów i przegląd kolejnej strony kolejek |
| `drain` | Proces hosta | Dostarczenie oczekujących webhooków |
| `match` | Proces hosta | Wyszukanie kandydatów i utworzenie ofert dla dostępnej pojemności |
| `expire` | Proces hosta | Zamknięcie przeterminowanych ofert i ponowne sprawdzenie kolejki |

Host ustala klienta, zakres danych i priorytet. W ramach jednego zakresu i zgodnych preferencji pierwszeństwo ma wyższy priorytet, następnie wcześniejsza data zgłoszenia i identyfikator wpisu. Klient nie może odczytać danych innych oczekujących. Zmiany wymagają klucza idempotencji, a zmiany istniejącego wpisu także oczekiwanej rewizji.

## Zapis i obsługa konfliktów

1. Anulowanie, przeniesienie lub zwolnienie blokady uruchamia ponowną ocenę. Okresowy przegląd uwzględnia wygaśnięcia bez zdarzenia i zmiany kalendarza. Powtórzone zdarzenie nie może utworzyć kolejnej aktywnej oferty dla tego samego wpisu.
2. Proces wybiera wpis, sprawdza jego rewizję i uruchamia istniejący planer. W jednej transakcji zapisuje wynik `holds.create`, ofertę i zdarzenie outbox. Oferta przechowuje identyfikator i rewizję blokady oraz jej `expiresAt`. Jedna blokada obejmuje wszystkie etapy wizyty.
3. Przyjęcie najpierw sprawdza zapisany wynik żądania w zakresie właściciela. Dla nowej komendy weryfikuje aktywną ofertę, rewizję i czas serwera. `holds.convert`, zmiana wpisu, potwierdzenie komendy i zdarzenie muszą zatwierdzić się razem. Obowiązuje granica `now < expiresAt`.
4. Odrzucenie, wycofanie i wygaśnięcie konkurują z przyjęciem o tę samą rewizję. Aktywną blokadę zwalnia `holds.release`. Wygasła blokada nie powinna wymagać udanej konwersji ani opóźniać zwolnienia pojemności.
5. Webhooki po zatwierdzeniu przekazują identyfikatory wpisu i oferty, rewizję, rodzaj zdarzenia i czas ważności. Odbiorca usuwa duplikaty według identyfikatora dostawy. Przed wysłaniem powiadomienia sprawdza, czy oferta nadal obowiązuje.

## Integracja z seriami

Pierwszy scenariusz obejmuje pojedyncze miejsce zwolnione przez zmianę serii. Anulowanie kilku wizyt może uruchomić kilka dopasowań po zatwierdzeniu całej transakcji. Wycofana transakcja nie uruchamia ofert. Nowa wizyta ma własnego właściciela i nie ujawnia danych poprzedniej serii. Oczekiwanie na cały cykl wymaga osobnej decyzji o atomowej blokadzie wszystkich wystąpień.

## Próby przed pierwszym RC

- Dwa procesy dopasowujące, dwa wpisy i jedno miejsce dają jedną aktywną ofertę. Powtórzyć dla pojemności większej od jedności oraz wspólnego gabinetu.
- Przyjęcie w dwóch sesjach, wycofanie, odrzucenie i wygaśnięcie na granicy czasu dają jeden końcowy wynik. Ponowienie po utracie odpowiedzi zwraca ten sam identyfikator wizyty.
- Zmiana grafiku, zewnętrzna zajętość, wyjątki serii i zmiana czasu w Warszawie wymuszają ponowną ocenę planu.
- Awaria zapisu zdarzenia wycofuje ofertę i blokadę. Odtworzenie kopii zachowuje kolejność, blokady, wyniki komend i niedostarczone zdarzenia.
- Sprawdzić izolację właścicieli i zakresów, kolejność blokad z silnikiem oraz brak zagłodzenia przy stałym napływie wpisów.

Przed wydaniem trzeba ocenić, czy host powinien móc automatycznie ponawiać zgłoszenia i czy może rezerwować pierwszeństwo kolejki przed osobami spoza niej. Dopóki blokada nie powstanie, zwykła rezerwacja może zająć termin.
