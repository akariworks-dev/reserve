# Odtworzenie audytu

Źródłem jest Reserve `e197828434e13c89dda476854ad4aa68818ed3ca`, wersja 2.0.0-rc.3. Użyłem Node 26.13.1, npm 11.19.1 i PostgreSQL 17.12. Skrypty zakładają katalog `packages/experiments/architecture-rc3` w tym wydaniu. Potrzebują skompilowanych pakietów repozytorium. Wszystkie dane wejściowe są syntetyczne. Plików z eksperymentu nie importować do aplikacji.

## Bez serwera

W katalogu `packages` zainstalować zależności i skompilować projekt. Zestaw ogólny zawiera również testy uruchamiające lokalne serwery i procesy potomne.

```sh
npm ci
npm run check
unset RESERVE_TEST_PG
node --test --test-reporter=spec contract/*.test.js contract/*.test.ts
cd experiments/architecture-rc3
node paths.mjs
node window.mjs
node surface.mjs
bash packaging.sh
```

- `paths.mjs` sprawdza aktualne zachowanie RC3. Zawiera próbę literówki w regule, atrapę interfejsu listowania Payload, odrzucanie propozycji i porównanie wyszukiwania z regułą minimalnego wyprzedzenia. Czasy pojedynczych wywołań są pomocnicze. Najważniejsze są liczniki pracy i zwrócony wynik.
- `window.mjs` porównuje pełne odpowiedzi przy zamrożonym zegarze dla 3 dat, 3 typów usług, 3 przesunięć granicy o milisekundę, 2 wariantów wejściowego `notBefore` i 7 projekcji. Obejmuje obie zmiany czasu w Warszawie. To 378 porównań z użyciem publicznego API.
- `surface.mjs` porównuje nazwane importy TS z katalogu serii z eksportami uruchomionego modułu `series-support` oraz odczytuje konfigurację kompilacji.
- `packaging.sh` działa na Linuksie w osobnej kopii z zależnościami, którą pozostawia do inspekcji. Zakłada lokalny npm i GNU coreutils. Kopiuje pliki, dodaje znaczniki symulujące usunięty moduł, wykonuje build i wywołuje lokalny pakowacz offline. Nie publikuje paczek. Zawartość kontrolnej paczki SDK jest celowo zmodyfikowana i nie nadaje się do dystrybucji.

## Próby PostgreSQL

Uruchamiać **wyłącznie na jednorazowej, pustej bazie**. Testy tworzą schematy, inicjalizują dane i mogą zmieniać stan tabel. Przykład od katalogu `packages` po kompilacji. Port 25432 musi być wolny. Hasło jest lokalnym ustawieniem próbnego kontenera.

```sh
docker run --rm -d --name rc3-arch -p 127.0.0.1:25432:5432 \
  -e POSTGRES_DB=reserve_contract -e POSTGRES_PASSWORD=local \
  postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57
until docker exec rc3-arch pg_isready -h 127.0.0.1 -U postgres -d reserve_contract; do sleep 2; done
export RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:25432/reserve_contract
unset RC3_QUOTA_MODE
cd experiments/architecture-rc3
node --import ./quota-trial.mjs quota.mjs > measured.jsonl
node summarize.mjs measured.jsonl
node --import ./quota-trial.mjs --test --test-concurrency=1 ../../contract/recurrence-postgres.test.js
node --import ./quota-trial.mjs scenarios.mjs
cd ../..
npm run test:postgres
node --test contract/payload.test.js
cd experiments/architecture-rc3
node --import ./quota-trial.mjs quota.mjs --time > timed.jsonl
node summarize.mjs timed.jsonl
docker stop rc3-arch
```

`quota-trial.mjs` podmienia w pamięci fragment skompilowanego pliku wyłącznie w procesie testowym. Weryfikuje połączenie i dopasowanie źródła. Nie zmienia plików wydania. `rc3` oznacza dotychczasowe zachowanie, `project` przekazuje dostępny odczyt `ownerActivity`, a `local` dodatkowo zapamiętuje odczyt w transakcji tworzenia jednej serii. Gdy nie ustawiono trybu, moduł testowy wybiera `local`. Bez parametru Node `--import` kod projektu pozostaje oryginalny.

Każdy wariant rozpoczyna od serii pięciu wizyt i próby przekroczenia limitu z wycofaniem. W każdym pomiarze powstaje nowy zakres z katalogiem, jednym właścicielem, dwoma odbiorcami i limitem równym łącznej liczbie wizyt. Każdy zapis wytwarza dwie alokacje. Po pomiarze sprawdzamy ponowienie polecenia i liczby zapisanych obiektów. Kolejność wariantów rotuje, co trzy rundy odwracamy ją. Pomiary sekwencyjne dotyczą jednego lokalnego klienta.

Pierwsza seria zlicza także rozmiar tablic wynikowych po ponownej serializacji JSON w Node. To przybliżenie rozmiaru danych, obejmujące koszt dodatkowej instrumentacji. W drugiej serii wyłączyłem pomiar bajtów. Wariant z historią najpierw tworzy 50 wizyt o 13.00 tego samego właściciela, poza pomiarem. Pełne surowe wyniki to `quota.jsonl`, `timing.jsonl`, `scenarios.jsonl`, `paths.jsonl`, `window.json`, `surface.json` i `packaging.txt`. Podsumowania można odtworzyć poleceniami `node summarize.mjs quota.jsonl` i `node summarize.mjs timing.jsonl`.

Po naprawieniu opisanych rozbieżności asercje dokumentujące zachowanie RC3 należy zmienić na oczekiwane zachowanie nowej wersji. Nie należy utrwalać błędów jako wymagań zgodności.
