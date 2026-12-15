# Płatności, depozyty i anulowanie wizyt w Reserve 1.6

[Prototyp z trzema bibliotekami](./payment-experiment.md) wskazuje bezpośredni SDK Stripe jako punkt odniesienia dla hosta.

Wersja 1.5.0 nie pobiera opłat. Proponowany pierwszy
scenariusz obejmuje jedną wizytę, jedną walutę i jedną kwotę do pobrania
wyliczoną przez hosta. Pełna przedpłata i depozyt różnią się kwotą.
Rozliczenie pozostałej części ceny wymaga odrębnej decyzji hosta.

## Rekomendowany zakres wydania po próbach

Do 1.6.0 proponujemy dwa rozszerzenia publiczne. Opcjonalne `pendingMs`
ogranicza czas oczekiwania na potwierdzenie niezależnie od przyczyny.
`waitlistOwnerInTransaction` pozwala zapisać akceptację oferty razem
z decyzją aplikacji w jednej transakcji PostgreSQL. Oba mechanizmy
przydają się także przy weryfikacji uprawnień lub ręcznej akceptacji.

[Przykład hosta](../../packages/experiments/payments/README.md) pozostaje
prywatny. Cenniki, zasady zwrotów, identyfikatory operatora i decyzje
pracowników zależą od aplikacji. Proponujemy pozostawić 11 pakietów
i dotychczasowe trasy HTTP. Nie planujemy publikacji `reserve-payments`
w tym wydaniu. Integracja z rzeczywistym operatorem wymaga osobnego
sprawdzenia metadanych, stronicowania, terminów ponowień i spójności odczytów.

## Przykład

Wizyta kosztuje 200 PLN. Host ustala depozyt 50 PLN i zapisuje kwotę
5000 groszy, walutę, wersję cennika oraz reguły anulowania. Klient dostaje
identyfikator próby zakupu i termin ważności oferty. Zmiana cennika po
autoryzacji nie zmienia kwoty tej próby.

Jeśli autoryzacja dotrze po wygaśnięciu blokady, host zleca jej zwolnienie.
Nie zajmuje terminu ponownie. Kolejna osoba mogła już przyjąć ofertę.

## Podział odpowiedzialności

- Silnik sprawdza właściciela, rewizję, [ważność blokady](../../packages/engine/src/lifecycle.ts)
  i dostępność. Nie przechowuje danych karty.
- Host zapisuje warunki, identyfikator próby, powiązanie z wizytą i dziennik operacji.
  Wylicza cenę po stronie serwera. Kontroluje uprawnienia do zwrotów.
- Adapter operatora weryfikuje powiadomienia i sprawdza stan transakcji.
  Przekierowanie przeglądarki do aplikacji nie potwierdza płatności.

## Kontrakt integracji

Po [rekonesansie](./ecosystem.md) proponujemy prototyp po stronie hosta.
[Granice domen](./domain-boundaries.md) i [reguły odzyskiwania](./external-workflows.md)
obowiązują w obu wariantach. Tryb ustalamy przed rozpoczęciem próby według
operatora, konta i metody. Odrzucamy nieobsługiwany wariant bez pobierania
środków. Przeglądarka korzysta z formularza operatora lub jego tokenu.

| Operacja adaptera | Oczekiwany wynik |
| --- | --- |
| Rozpoczęcie próby | Identyfikator operatora, ewentualna akcja klienta i stan |
| Odczyt lub uzgodnienie | Dowód stanu i kwoty albo jawny brak rozstrzygnięcia |
| Pobranie lub zwolnienie | Tylko dla odrębnej autoryzacji, z jej identyfikatorem |
| Zwrot | Identyfikator zwrotu, kwota i stan, również oczekujący |
| Weryfikacja powiadomienia | Zweryfikowane zdarzenie z kontem, identyfikatorem i powiązaniem z operacją |

Każda zmiana ma własny trwały klucz. Ten sam klucz z inną treścią to konflikt.
Rozróżniamy wynik oczekujący, sukces, ostateczną odmowę i nieznany skutek
wywołania. Stan wizyty przechowujemy osobno. Po utracie pierwszej odpowiedzi
może brakować identyfikatora operatora. Wtedy korzystamy z klucza lub
referencji hosta w zakresie gwarantowanym przez adapter. Poza tym zakresem
wymagamy uzgodnienia lub obsługi ręcznej. Nie przełączamy operatora w trakcie
nierozstrzygniętej próby. Przykładowo [Stripe API v1](https://docs.stripe.com/api/idempotent_requests)
może usunąć klucz po 24 godzinach. Dotyczy to również wznowienia po odtworzeniu bazy.

## Wariant A — osobna autoryzacja i pobranie

Dostępny dla [wybranych metod](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method).
Termin autoryzacji u operatora i termin blokady zasobu są niezależne.

1. Zapisz próbę i klucze operacji. Utwórz blokadę albo użyj istniejącej oferty
   z listy oczekujących. Nie zakładaj drugiej blokady na tę samą wizytę.
2. Zleć autoryzację poza transakcją bazy. Po utracie odpowiedzi odczytaj wynik
   u operatora przy użyciu zapisanego identyfikatora. Nie twórz drugiej płatności.
3. Zweryfikuj konto operatora, zakres, identyfikator próby, kwotę i walutę.
   Usuń duplikaty według konta operatora i identyfikatora zdarzenia.
   Spóźnione zdarzenie nie może cofnąć potwierdzonego stanu.
4. Dla aktywnej blokady wywołaj `holds.convert`, a dla oferty kolejki
   `accept`. Po niepewnym wyniku ponów tę samą komendę z tym samym kluczem.
   Dopiero potwierdzona odmowa konwersji pozwala zwolnić autoryzację.
5. Zapisz wynik konwersji i zlecenie pobrania środków w jednej lokalnej
   transakcji. Po awarii między konwersją w silniku a tym zapisem odtwórz
   wynik z potwierdzenia komendy. Ponowienie z tym samym kluczem
   jest dozwolone w granicach gwarancji operatora. Nie utrzymuj blokady bazy podczas połączeń z operatorem.
6. W pierwszym wariancie po pobraniu środków host potwierdza wizytę
   `pending`. Jeśli potwierdzenie stało się niemożliwe, zleca zwrot.
   Przy trwałej odmowie pobrania anuluje oczekującą wizytę zgodnie z polityką.
   Konflikt rewizji wymaga odczytu bieżącego stanu. Nierozstrzygnięte przypadki
   trafiają do kolejki obsługi ręcznej.

## Wariant B — płatność bez osobnego pobrania

Przykłady to [BLIK](https://docs.stripe.com/payments/blik) oraz
[Przelewy24](https://docs.stripe.com/payments/p24) w Stripe. Host może
wyłączyć te metody, jeśli nie akceptuje ryzyka zwrotu po utracie terminu.

1. Zapisz próbę i blokadę jak w wariancie A. Uruchom płatność jednorazową.
   Wynik oczekujący nie uprawnia do potwierdzenia ani przedłużenia blokady.
2. Po zweryfikowaniu pobrania i powiązania z próbą wykonaj konwersję
   lub przyjęcie oferty z trwałym kluczem. Nie wysyłaj drugiego pobrania.
3. Jeśli wynik konwersji jest nieznany, odtwórz komendę przed decyzją
   o zwrocie. Przy sukcesie sprawdź bieżący stan i potwierdź właściwą wizytę.
4. Po definitywnej utracie miejsca zleć pełny zwrot pobranej kwoty,
   także dla bezzwrotnego depozytu. To proponowana reguła dla niedoszłej
   rezerwacji. Nie stosuj opłaty za anulowanie przez klienta. Śledź zwrot
   do potwierdzenia lub wyjaśnienia. Nie twórz nowej blokady.

## Anulowanie

[Okno anulowania](../../packages/engine/src/constraints.ts) określa, czy
wolno anulować wizytę. Osobna, zapisana przy zakupie reguła określa kwotę
zwrotu. Dla przykładowego progu 24 godzin host zwraca cały depozyt przy
co najmniej 24 godzinach do wizyty, a poniżej progu zatrzymuje go, o ile
tak skonfigurowano tę ofertę. Porównanie dotyczy chwil w czasie.
Przy potwierdzonej, niewykorzystanej autoryzacji zleć zwolnienie.
Jeżeli pobranie jest w toku, zapisz żądanie anulowania i najpierw ustal
wynik. Po pobraniu suma zwrotów wykonanych i zarezerwowanych nie może
przekraczać pobranej kwoty. Sprawdzenie limitu i zapis zlecenia muszą
być atomowe. Nie zwalniaj limitu po samym przekroczeniu czasu odpowiedzi.

## Próby przed pierwszym RC

| Sytuacja | Oczekiwany wynik |
| --- | --- |
| Płatność natychmiastowa po przyjęciu terminu przez kolejną osobę | Jeden pełny zwrot, brak zmian w nowej wizycie |
| Powtórzone i spóźnione zdarzenia o różnych identyfikatorach | Brak cofnięcia stanu i powielenia skutków |
| Dwa zwroty po 3000 groszy przy pobraniu 5000 groszy | Najwyżej jedno zlecenie przyjęte |
| Utrata pierwszej odpowiedzi i wygaśnięcie klucza operatora | Uzgodnienie lub ręczne wyjaśnienie bez nowej płatności |
| Dwa procesy przyjmują tę samą autoryzację | Jedna wizyta i jedno pobranie |
| Autoryzacja dokładnie w chwili wygaśnięcia | Brak nowej konwersji i zwolnienie autoryzacji |
| Utrata odpowiedzi po konwersji lub pobraniu | Ten sam wynik po odtworzeniu, bez drugiego obciążenia |
| Anulowanie podczas pobierania | Po ustaleniu wyniku jedno zwolnienie albo jeden zwrot |
| Anulowanie tuż przed progiem, na progu i tuż po nim | Kwota zgodna z zapisaną regułą również w dniu zmiany czasu |
| Błędna kwota, waluta lub konto operatora | Brak konwersji i wpis do wyjaśnienia |
| Przywrócenie kopii po pobraniu | Uzgodnienie z operatorem przed wznowieniem zleceń |

Poza zakresem prototypu pozostają ręczne zatwierdzanie wizyty przez personel,
zmiana ceny po przeniesieniu terminu i rozliczanie serii. Wyniki prób opisuje
[raport eksperymentu](./payment-experiment.md).
