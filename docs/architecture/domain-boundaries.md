# Granice odpowiedzialności Reserve

Propozycja dla 1.6. Reserve rozstrzyga, kto i kiedy może zająć zasób
oraz jak długo zajęcie pozostaje ważne. Host to aplikacja korzystająca
z silnika. To ona ustala, jakie zobowiązania handlowe wynikają z wizyty.

| Decyzja | Właściciel | Co trafia do Reserve |
| --- | --- | --- |
| Dostępność, wykonawca, kolizje, serie i kolejki | Reserve | Plan, zasoby, zakres i czas |
| Ważność blokady i dopuszczalność zmiany wizyty | Reserve | Identyfikator, rewizja, komenda i kontekst uprawnień |
| Kto może uruchomić komendę w aplikacji | Host | Tożsamość ustalona po stronie serwera |
| Wysokość ceny, depozytu, rabatu i należnego zwrotu | Host lub system sprzedaży | Wyłącznie decyzja o odpowiedniej komendzie |
| Stan autoryzacji, pobrania i zwrotu | Operator i integracja płatności hosta | Bez danych karty, kwot i kluczy operatora |
| Związek zakupu z wizytą i reakcja na awarie | Koordynator w aplikacji hosta | Komendy ze stałymi kluczami i odczyt stanu |
| Dostarczenie zdarzenia na adres hosta | Rozszerzenie webhooków Reserve | Zdarzenie z outbox |
| Wiadomości dla klienta, faktury i CRM | Systemy hosta | Bez szablonów, faktur i profili klientów |

## Przykład graniczny

Przy anulowaniu 12 godzin przed wizytą silnik sprawdza okno anulowania.
Dopiero po potwierdzonym anulowaniu przez klienta host wylicza zwrot według
zapisanych warunków. Operator potwierdza jego wykonanie. Odmowa zwrotu
wymaga wyjaśnienia finansowego. Automatyczne odtworzenie wizyty mogłoby
zabrać miejsce kolejnej osobie.

## Kiedy zmieniać rdzeń

1. Czy reguła dotyczy zajętości lub legalnego przejścia stanu wizyty?
2. Czy można ją opisać bez konkretnego operatora, waluty i modelu sprzedaży?
3. Czy test pokazuje, że obecne komendy, uprawnienia hosta i polityki
   przejść nie wystarczają do zachowania spójności?

Kandydatem do zmiany jest krótsza ważność oczekującej wizyty, potrzebna
także przy akceptacji przez pracownika. Osobny status `paid` mieszałby
stan finansowy z zajętością. Zwrot części opłaty nie zmienia terminu.

## Zależności

Host może uruchomić koordynator w tym samym procesie i w tej samej bazie.
Koordynator zależy od publicznych komend Reserve i adaptera płatności.
Rdzeń, kontrakty, SDK i adaptery baz pozostają użyteczne bez płatności.
Przykład integracji powinien działać bez Payload. Nazwa
`@akariworks/reserve-payments` pozostaje robocza do czasu powtórnego
wykorzystania kodu. [Rekonesans](./ecosystem.md) opisuje alternatywy.
