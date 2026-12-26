# Odtworzenie badania

Katalog jest eksperymentem poza publikowanymi pakietami. Nie importować adaptera do aplikacji. Polecenia dotyczą wyłącznie jednorazowych lokalnych baz. Tworzą schematy, indeksy i dane. Payload korzysta z synchronizacji schematu. Skrypty używają na stałe adresu 127.0.0.1, portów 25432 i 23306 oraz bazy `reserve_contract`. Przed kolejnym pełnym pomiarem użyć nowych kontenerów. Dane z kolejnych uruchomień kumulują się pomimo losowych identyfikatorów zakresów.

## Środowisko

Uruchomić z katalogu `packages` wersji RC3 z tym katalogiem eksperymentu. Potrzebne są Node 26.13.1, npm oraz Docker. W badaniu użyto czterech vCPU, limitu RAM 16 GiB, systemu Linux x86-64, lokalnych kontenerów ze standardowymi woluminami Dockera i połączeń TCP przez porty publikowane na localhost. Obrazy odpowiadały PostgreSQL 17.12 i MySQL Community 8.4.13. Hasła poniżej służą wyłącznie do odtworzenia lokalnego testu.

```sh
npm ci
npm run check
npm ci --prefix experiments/storage-rc3 --ignore-scripts
docker run --rm -d --name rc3-pg -p 127.0.0.1:25432:5432 \
  -e POSTGRES_DB=reserve_contract -e POSTGRES_PASSWORD=local \
  postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57
docker run --rm -d --name rc3-mysql -p 127.0.0.1:23306:3306 \
  -e MYSQL_DATABASE=reserve_contract -e MYSQL_USER=reserve \
  -e MYSQL_PASSWORD=local -e MYSQL_RANDOM_ROOT_PASSWORD=yes \
  mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea
until docker exec rc3-pg pg_isready -h 127.0.0.1 -U postgres -d reserve_contract; do sleep 2; done
until docker exec rc3-mysql mysqladmin ping -h 127.0.0.1 --silent; do sleep 2; done
docker exec rc3-mysql cat /var/lib/mysql/public_key.pem > experiments/storage-rc3/mysql-public.pem
```

Skrypt mysql2 korzysta z klucza publicznego tego kontenera. Zmiana kontenera wymaga ponownego skopiowania klucza. Plik PEM jest ignorowany przez Git.

## Testy i pomiary

```sh
unset RESERVE_TEST_PG
node --test contract/*.test.js contract/*.test.ts
export RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:25432/reserve_contract
npm run test:postgres
node --test contract/payload.test.js
cd experiments/storage-rc3
mkdir -p run
node check.mjs > run/check.txt
node load.mjs > run/native.jsonl
node ../../contract/interval-index.ts 1000000 > run/indexes.jsonl
node load.mjs payload > run/payload.log
node load.mjs sqlite > run/sqlite.log
grep '^{' run/payload.log > run/payload.jsonl
grep '^{' run/sqlite.log > run/sqlite.jsonl
node load.mjs locks > run/locks.jsonl
node windows.mjs > run/windows.jsonl
# Pierwsze uruchomienie pozostawia osobny zakres 400 tys. alokacji, tak jak kalibracja.
node dense.mjs > run/warm-dense.jsonl
node dense.mjs > run/dense.jsonl
node --import ./trial.mjs --test --test-concurrency=1 \
  ../../contract/postgres.test.js ../../contract/recurrence-postgres.test.js \
  ../../contract/waitlist.test.js ../../contract/waitlist-diagnostics.test.js
node calls.mjs > run/calls.log
grep '^{' run/calls.log > run/calls.jsonl
node summarize.mjs run/native.jsonl run/payload.jsonl run/sqlite.jsonl > run/summary.csv
node summarize.mjs run/locks.jsonl > run/locks.csv
docker stop rc3-pg rc3-mysql
```

`trial.mjs` zmienia zachowanie klienta pg w procesie testowym przez preload. Obejmuje parametryzowane zapytania z `reserve_core.` i rozdziela odczyt zajętości na dwa zakresy. Nie dodawać go do globalnych opcji Node. `dense.mjs` dodaje próbny indeks do tabeli alokacji, więc uruchamiać go po zwykłych próbach zapisu.

## Jak czytać wyniki

- `native.jsonl`, `payload.jsonl`, `sqlite.jsonl` i `locks.jsonl` zawierają wyniki poszczególnych serii. `ok` liczy udane wywołania, również odtworzone. `rps` obejmuje wszystkie próby wraz z oczekiwanymi konfliktami. `counts` podaje kolejno stany, alokacje, komendy, zdarzenia, dostawy i w MySQL także wiersze synchronizacji. Obejmuje rozgrzewkę. Przy odczytach i przez Payload te liczniki nie są zbierane.
- `pg` oznacza natywny PostgreSQL, `days` włącza blokady dni, `prepared` nadaje nazwy powtarzanym zapytaniom pg, `combined` łączy obie opcje. `mysql` i `mysqlDays` to dwa tryby prototypu. `payload` i `sqlite` oznaczają Payload 4.0.0-beta.15 z układem indexed na PostgreSQL i SQLite w pamięci.
- Wszystkie scenariusze zaczynają z nowym zakresem. Klienci wysyłają żądania falami, kolejna fala czeka na najwolniejsze żądanie poprzedniej. Test mierzy lokalne wywołania API biblioteki, bez sieci HTTP i bez wysyłania powiadomień. Pula natywna ma limit 12 połączeń. Dla każdego wariantu i rundy odrzucamy pierwsze 24 operacje. Trzy rundy zawierają po 160 operacji na wariant natywny, 80 dla Payload i 256 w oddzielnej próbie blokad. W tabelach są mediany z trzech wyników, także dla percentyli. Percentyl w serii wyznacza element o pozycji `ceil(p × n)`. Porównywać także minimum i maksimum RPS w CSV.
- `independent` tworzy rezerwacje na różnych zasobach, `spread` na tym samym w różnych dniach, `packed` w kolejnych godzinach jednego dnia, `race` w tym samym terminie. `rich` zajmuje pracownika i wspólną pulę o pojemności 8, włącza limit 1000 aktywnych wizyt na właściciela oraz zapis dwóch dostaw. `replay` ponawia jedno polecenie tego samego użytkownika. `day` sprawdza 29 dostępnych godzin rozpoczęcia. `plan` zwraca 10 planów równoległych.
- `indexes.jsonl` to zewnętrzny względem tego katalogu [test repozytorium](../../contract/interval-index.ts). Mierzy czas wykonania SQL na serwerze i rozmiar indeksów. `windows.jsonl` zawiera czasy wraz z transportem oraz opis planów. `dense.jsonl` mierzy API na dużym zakresie. Te trzy serie mają różne zbiory danych i jednostki pracy.

## Rozszerzenie eksperymentu dla CMS i SQLite na dysku

Dla próby CMS użyć nowego tymczasowego PostgreSQL z pierwszego polecenia Dockera na porcie 25432 po zakończeniu głównej serii. Nazwa kontenera w tym przykładzie to `rc3-pg`. Wymagany jest build z `npm run check` wykonany w `packages`. Poniższe polecenia działają w `packages/experiments/storage-rc3`. Pliki `run/*.db` są tymczasowymi bazami testowymi. Każde uruchomienie tworzy nowe pliki.

```sh
export RESERVE_TEST_PG=postgres://postgres:local@127.0.0.1:25432/reserve_contract
mkdir -p run
RESERVE_CMS_TRIAL=both node --import ./cms-preload.mjs --test ../../contract/payload.test.js
node --import ./cms-preload.mjs cms-load.mjs > run/cms.log
grep '^{"round"' run/cms.log > run/cms.jsonl
node cms-summary.mjs run/cms.jsonl > run/cms.csv
node --import ./cms-preload.mjs cms-check.mjs
docker stop rc3-pg
unset RESERVE_TEST_PG
node sqlite-restart.mjs
node load.mjs delete > run/delete.log
node load.mjs wal > run/wal.log
grep '^{' run/delete.log > run/delete.jsonl
grep '^{' run/wal.log > run/wal.jsonl
node summarize.mjs run/delete.jsonl run/wal.jsonl > run/disk.csv
```

Skrypt `cms-preload.mjs` podmienia w pamięci ściśle określone fragmenty skompilowanego adaptera dla testów w Node 26. Nie modyfikuje plików dystrybucyjnych. Zmienna `RESERVE_CMS_TRIAL` służy wyłącznie do uruchomienia istniejących testów z opcjami próbnymi. Benchmark wymaga jej braku, aby zawsze mieć kontrolę RC3. Wykonać testy kontraktowe przed `cms-load.mjs`, bo benchmark dodaje dwa zestawy kolekcji z oddzielnymi prefiksami.

`sqlite-restart.mjs` korzysta z osobnych procesów Node dla każdej fazy. Kod wyjścia 77 pierwszego procesu jest zamierzoną przerwą przed zatwierdzeniem drugiej rezerwacji i jest sprawdzany przez proces nadrzędny. Drugi proces otwiera tę samą bazę bez ponownego tworzenia schematu. Skrypty dyskowe nie wymagają PostgreSQL ani MySQL.

## Pełny cykl natywny i praca kolejki

Ponownie uruchomić dwa kontenery z początku instrukcji, poczekać na gotowość i odświeżyć plik klucza MySQL. Zaczynamy od pustych schematów natywnych bez indeksów eksperymentalnych. W badaniu użyto tego samego serwera PostgreSQL co w próbie CMS z osobnymi tabelami i nowego kontenera MySQL. Polecenia z katalogu eksperymentu wykonują dwie kolejne serie na tej samej parze baz.

```sh
node journey.mjs > run/journey.jsonl
node journey.mjs --repeat > run/repeat.jsonl
node journey-summary.mjs run/repeat.jsonl > run/journey.csv
docker stop rc3-pg rc3-mysql
```

Każdy proces zaczyna od 8 cykli rozgrzewki na wariant. Potem na wariant przypada 40 cykli i 400 dostaw w każdej rundzie. Pierwszy proces mierzy trzy rundy, drugi dwanaście z dwukrotnym użyciem każdej z sześciu kolejności adapterów. Klient zaczyna nowy cykl bez oczekiwania na resztę grupy. Pomiary dostaw zaczynają się po ukończeniu wszystkich cykli danej serii. Plik CSV podaje mediany wyników rund oraz liczbę wygranych w porównaniu z PostgreSQL RC3 w obrębie rundy. Agregacja liczy medianę z parzystej liczby obserwacji jako średnią dwóch środkowych wartości.
