# Weryfikacja Reserve 1.5.0

15 grudnia 2026 r. [wydanie 1.5.0](https://github.com/akariworks-dev/reserve/releases/tag/reserve-v1.5.0)
trafiło do kanału `latest` we wszystkich 11 pakietach. Kanał `next` wskazywał wtedy na 1.5.0-rc.2.
[Publikacja i audyt](https://github.com/akariworks-dev/reserve/actions/runs/49524324886)
potwierdziły zgodność archiwów GitHub i npm. Rejestr wskazywał poświadczenia pochodzenia dla każdego pakietu.

## Źródła i archiwa

Pierwsza próba zatrzymała się przed publikacją, ponieważ po scaleniu wydania
do głównej gałęzi dodano raportowanie rozmiaru pakietów w CI. Po ponownej
kompilacji wszystkie sumy SHA-256 pozostały identyczne. Tag `reserve-v1.5.0`
przeniesiono z `bbc0aec` na `f038bca` przed utworzeniem wydania GitHub.
Wcześniejsze kopie tagu mogą wskazywać poprzedni commit.

[Porównanie z RC2](../../packages/contract/compare-rc.js) potwierdziło
zgodność 86 plików JavaScript i 69 deklaracji TypeScript bajt po bajcie.
Zmiany w paczkach ograniczono do dokumentacji i wersji w manifestach.

## Aktualizacja i powrót do 1.4.0

[Próba aktualizacji](../../packages/contract/upgrade.js) na PostgreSQL 16.16
objęła 22 punkty wejścia, 94 eksporty, 13 podstawowych tras i 480 porównań
planera. Sprawdzono osiem ponowień, ponowienie po powrocie do 1.4.0 oraz
dziewięć dostaw. Starszy adapter nie obsługuje nowych wpisów list oczekujących.

Po instalacji z npm przeszło 76 testów PostgreSQL, serii i kolejek.
[Odtworzenie kopii](../../packages/contract/restore.js) zachowało blokady,
wyniki operacji, kolejność dostaw, wyjątki serii i awans kolejnej osoby.
W przypadku natywnego PostgreSQL kopia powinna obejmować schematy
`reserve_core`, `reserve_waitlist` i używany opcjonalnie `reserve_series`.

## Granice prób

[Pomiary współbieżności](../../packages/benchmarks.md#waitlist-contention-on-postgresql)
dotyczą lokalnej bazy. Testy powiadomień używały kontrolowanych odpowiedzi HTTP.
Nie weryfikowano rzeczywistych kont kalendarzy ani czasu dostarczenia wiadomości do klienta.
