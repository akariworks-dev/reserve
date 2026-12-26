# Co musi zachować nowa baza Reserve 2.0.0-rc.3

Analiza kodu [e197828](https://github.com/akariworks-dev/reserve/commit/e197828434e13c89dda476854ad4aa68818ed3ca). Opisuję bibliotekę i jej adaptery. Repozytorium nie określa, którego adaptera, skali danych ani proporcji odczytów i zapisów używa konkretne wdrożenie. [Pomiary i rekomendacja](README.md) dotyczą danych syntetycznych.

## Gdzie kończy się przenośność

[Silnik](../../engine/src/types.ts) definiuje trzy poziomy dostępu. `Reader` dostarcza fakty o zasobach, usługach, zajętości i właścicielach. `BookingStorage` umożliwia zapis rezerwacji i blokad czasowych w transakcji. Pełny `Storage` obsługuje również administrację katalogiem i pracowników kolejki. Planowanie, zasady biznesowe, strefy czasowe, wybór wykonawcy i kontrola dostępności działają w TypeScript. Szybszy SQL może skrócić dostarczenie danych. Nie usuwa kosztu przeszukiwania wielu kombinacji.

[Ścieżka zapisu](../../engine/src/write.ts) narzuca następującą kolejność.

1. Zablokuj tożsamość polecenia w obrębie `scope`, zlecającego i klucza, również przed pierwszym zapisem. [Dziennik](../../engine/src/journal.ts) zwraca oryginalną odpowiedź także po zmianie lub anulowaniu. Inna intencja pod tym samym kluczem powoduje `key_reused`.
2. Gdy obowiązuje limit, zablokuj właściciela. Może nim być pacjent, choć polecenie wysyła recepcja. Zablokowanie wyłącznie lekarza nie chroni tego limitu.
3. [Wyznacz zbiór zasobów](../../engine/src/locking.ts) ze starego i nowego planu oraz kandydatów przy automatycznym wyborze. Zablokuj zasoby przed usługami. Ponownie odczytaj dane po oczekiwaniu, sprawdź zgodność planu, dostępność, polityki i rewizję. Dwa nowe zapisy na ostatnie miejsce mają różne identyfikatory, więc sam warunek na numer rewizji ich nie zatrzyma.
4. Zapisz w jednej transakcji aktualny stan, alokacje, wynik polecenia, zdarzenie i zadania dostaw. Dopiero po zatwierdzeniu można polegać na wyniku. Wywołania zewnętrzne wykonuje osobny proces, który musi tolerować ponowne dostarczenie.

| Obiekt | Co chroni | Co mogłoby się zepsuć |
| --- | --- | --- |
| `catalog` | Wersję usługi, harmonogramu i zasobu | Edycja bufora podczas zapisu zmienia zajęty przedział |
| `claims` | Stan rezerwacji, właściciela, plan, powiązania i rewizję | Utrata historii wyniku po zmianie, jeśli tym stanem zastąpić dziennik |
| `allocations` | Jednostki każdej linii na każdym zasobie w przedziale [początek, koniec) wraz z buforem | Unikalność początku lub zakaz wszystkich przecięć złamie pojemność większą od 1 i rezerwacje wieloetapowe |
| `commands` | Oryginalny wynik i intencję | Ponowienie po utracie odpowiedzi może utworzyć kolejny zapis |
| `events` i `deliveries` | Niezmienny fakt oraz osobny stan doręczenia każdemu odbiorcy | Zmiana kolejności rewizji, utrata prób, przejęcia dzierżawy lub wznowienia po błędzie |

[Wygaśnięcie](../../engine/src/domain/claimStatus.ts) działa w chwili decyzji, także przed sprzątaniem wierszy. Okres sprzątania sali może zajmować zasób dłużej niż trwa wizyta liczona do limitu właściciela. W PostgreSQL funkcja `owner_activity_upper_bound_v1` i indeks częściowy redukują zbiór kandydatów. Ostatecznej oceny dokonuje silnik. Same zdarzenia nie odtworzą importów historycznych, samoczynnego wygaśnięcia ani odpowiedzi na wszystkie ponowienia.

## Co wiąże projekt z PostgreSQL

| Obszar | Implementacja RC3 | Warunek przeniesienia do MySQL |
| --- | --- | --- |
| [Schemat](../../postgres/src/schema.ts) i [zapis](../../postgres/src/queries.ts) | JSONB, indeksy wyrażeń i częściowe, CTE modyfikujące dane, `RETURNING`, `jsonb_to_recordset` | Prototyp używa JSON, kolumn pomocniczych, `JSON_TABLE` i kilku instrukcji w jednej transakcji. Wymaga kontroli spójności projekcji i limitów długości kluczy |
| [Blokady](../../postgres/src/locking.ts) | Doradcze do końca transakcji i wierszowe, z opcją dni UTC | InnoDB, `READ COMMITTED`, uporządkowane odczyty kluczy głównych i wiersze synchronizacji. Potrzebny plan ich retencji. Sesyjne `GET_LOCK` ma inny czas życia niż transakcja |
| [Transakcje hosta](../../postgres/src/checkout.ts) | `withPostgresScope` odróżnia zatwierdzenie, wycofanie, brak rozpoczęcia i wynik nieznany | Prototyp ma tylko samodzielny zapis. Należy odtworzyć dołączanie do transakcji, ochronę przed przechwyconym błędem oraz testy awarii połączenia i utraconego COMMIT |
| [Kolejka](../../postgres/src/outbox.ts) | Wspólne blokady, grupowe dodawanie odbiorców, pierwsza niezakończona rewizja, statystyki SQL | Prototyp obsługuje ścieżkę pojedynczych dostaw. Liczy statystyki po stronie Node, co może obciążyć duże kolejki |
| [Serie](../../recurrence/src/recurrence-postgres.ts) | Osobne dzienniki utworzeń i zmian, migawka podglądu, operacje grupowe i `DISTINCT ON` | Potrzebny odpowiednik `SeriesJournal`, całej transakcji i masowego zapisu. Test wykluczenia wielu wizyt w czytniku obejmuje tylko fragment |
| [Lista oczekujących](../../waitlist/src/index.ts) | Własne wpisy, dziennik, kolejka i tokeny pracowników w tej samej transakcji co hold | Zaimplementować [Journal](../../waitlist/src/adapter.ts), kolejność promocji i odzyskiwanie dzierżaw |
| [Kalendarze](../../calendar/postgres.ts) | Trwałe migawki, generacje wiązania, próby i publikacje | Potrzebna ochrona przed spóźnioną publikacją po zmianie źródła i analogiczne testy wieloprocesowe |
| [Payload](../../payload/src/storage.ts) | Transakcja żądania CMS, odrębne kolekcje, indeksowane alokacje albo odczyty z dokumentów. Kod dopuszcza PostgreSQL i SQLite | Samo dodanie natywnego adaptera MySQL nie daje tej integracji. Dla innego silnika ścieżka blokad zgłasza `lock_unavailable` |

### Wybór dla danego wdrożenia

- **Natywny PostgreSQL** obejmuje cały obecny zestaw integracji natywnych. Pozwala połączyć SQL aplikacji i rezerwację w jednym zatwierdzeniu. Wymaga utrzymania specyficznego schematu oraz pilnowania rozmiaru indeksów, puli i blokad.
- **Payload z PostgreSQL** zachowuje jedną transakcję CMS, obsługę żądań i kolekcji. Wariant [indexed](../../payload/src/occupancy.ts) filtruje po zasobie i czasie. Wariant embedded wymaga przetwarzania dokumentów z obejmującego zakresu. Przejście na natywny magazyn wymaga migracji i ponownego zdefiniowania granicy transakcji. Oba magazyny w tym samym serwerze PostgreSQL mają różne tabele i protokoły. Nie wolno skierować do nich równocześnie zapisów tej samej puli zasobów.
- **Payload z SQLite** jest użyteczny w małych instalacjach z pojedynczym serializowanym procesem zapisującym. Wymaga koordynacji procesów, w tym pracowników. [Druga część](continuation.md) porównuje tryby DELETE i WAL na dysku oraz odtwarzanie po przerwaniu procesu.
- **Pamięć procesu** jest przydatna jako punkt odniesienia dla reguł i do testów. Po restarcie dziennik znika, a wiele procesów nie dzieli stanu.
- **MySQL** daje możliwość wdrożenia w organizacji wymagającej InnoDB. Testy potwierdzają wykonalność podstawowego protokołu. Długoterminowy koszt to drugi dialekt SQL, migracje, kontrola izolacji i macierz testów wszystkich rozszerzeń.
- **Redis, replika odczytowa lub dodatkowy widok** mogą ograniczyć odczyty popularnych wyszukiwań. To hipoteza bez pomiarów w tej próbie. Klucz musi uwzględniać zakres, konfigurację, uprawnienia, kalendarze, limity i czas wygaśnięcia. Opóźniona kopia może pokazać zajęty termin jako wolny. Zapis musi podjąć decyzję w bazie głównej pod blokadą. Jeśli wymagamy identycznej świeżości wyników, ten wariant odpada bez protokołu unieważniania i dowodu zgodności.

## Gdyby MySQL stał się wymogiem

1. Ustalić używane pakiety i gwarancje integracyjne. Domknąć brakujące adaptery przed migracją. Dodać sprawdzanie kluczy Unicode, wielkości liter, końcowych spacji i długości po zakodowaniu. Prototyp używa `utf8mb4_0900_bin` i ograniczonych `VARCHAR`. Osobno zbadać maksymalne rozmiary JSON, liczbę parametrów i zakresy liczb.
2. Przetestować rywalizację wielu procesów, utratę połączenia, zakleszczenia i niejednoznaczny wynik zatwierdzenia. Po utracie odpowiedzi odzyskiwać wynik oryginalnym kluczem. Ponawiać wyłącznie całą bezpieczną transakcję. Przygotować politykę dla rosnącej tabeli synchronizacji i migrowanych kolejek.
3. Przećwiczyć migrację offline na kopii. Zatrzymać zapisy i pracowników, rozliczyć trwające dostawy, wykonać spójny eksport i sprawdzić odtworzenie. Zachować identyfikatory, wersje, terminy, intencje, oryginalne odpowiedzi, powiązania serii, priorytety, tokeny, generacje i kolejność. Odtworzyć projekcje z bieżących stanów zgodnie z regułami RC3.
4. Porównać dla każdego zakresu liczności i zawartość, dostępność w tych samych chwilach, limity, wyniki planowania i ponowień, kolejki i blokady. Uruchomić najpierw porównanie odczytów. Włączyć jednego właściciela zapisów dopiero po uzyskaniu zgodności.
5. Przed pierwszym zapisem w nowym systemie powrót polega na przywróceniu poprzedniego ruchu. Potem potrzebna jest synchronizacja zmian wstecz lub ponowna migracja z przerwą. Samo przełączenie adresu połączenia utraciłoby nowe operacje.
