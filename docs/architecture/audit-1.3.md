# Audyt kalendarzy Reserve 1.3.0-rc.5

## Odporność na awarie

- W RC4 spóźniona odmowa dostępu mogła usunąć nowszy wynik. Magazyn w pamięci i PostgreSQL sprawdzają teraz kolejność publikacji także przy usuwaniu. Jawne wywołanie `revoke` nadal odłącza powiązanie.
- Po przekroczeniu czasu ważności danych importer nie pobiera kolejnej strony. Błąd tymczasowy nie przedłuża ważności poprzednich danych.
- Google FreeBusy wymaga odpowiedzi HTTP 200 bez błędu i pełnego pokrycia zakresu. Przy dokładności większej niż milisekunda adapter rozszerza zajętość i zawęża potwierdzony zakres do pełnych milisekund.
- Limit czasu obejmuje pobieranie tokenu. Aplikacja musi osobno ograniczyć czas działania własnego klienta OAuth. Wyjątki klienta z danymi uwierzytelniającymi nie trafiają do kolejki.
- HTTP 202 nie potwierdza zapisu. Przy ponowieniu konsument ponownie odczytuje zdalne wydarzenia.

## Pomiar lokalny

Po kompilacji uruchom w katalogu packages polecenie `node contract/calendar-load.js`.
Na Node.js 24.22.3 wykonano rozgrzewkę i 15 prób dla 10 przestrzeni klientów,
1000 powiązań i 100 000 przedziałów. Dla każdego powiązania starsze żądanie
kończyło się po nowszym. Test sprawdza wersję, liczbę przedziałów i zasób.

| Mediana dla całego zbioru | RC4 | RC5 |
| --- | ---: | ---: |
| Odświeżanie | 12,31 ms | 12,77 ms |
| Odczyt | 34,86 ms | 1,95 ms |

Magazyn kopiuje pola zakresu i przedziałów przy każdym odczycie. Zmiany w zwróconym obiekcie nie wpływają na następne odczyty. Pomiar pomija sieć, bazę danych i planowanie wizyt. Nie pozwala oszacować przepustowości produkcyjnej.

## Zgodność i granice weryfikacji

Instalacja z archiwów przeszła 33 testy kalendarzy. PostgreSQL i Payload przeszły 42 testy, w tym próbę z dwoma niezależnymi połączeniami do magazynu kalendarzy. Dla wersji 1.2.0 i 1.3.0-rc.4 sprawdzono po 480 porównań planera, 13 tras oraz ponowienia operacji i dostarczanie zdarzeń.

Odpowiedzi Google i Microsoft były symulowane. Przed wdrożeniem na kontach testowych sprawdź odnowienie i cofnięcie zgody, import zajętości oraz utworzenie, przesunięcie i anulowanie wizyty. Zweryfikuj, że prywatna kopia nie blokuje terminu przy następnym imporcie. [Instrukcja integracji i uprawnienia OAuth](../../packages/calendar/README.md).
