# Płatności, depozyty i anulowanie wizyt w Reserve 1.6

Szkic do przeglądu. Wersja 1.5.0 nie pobiera opłat. Proponowany pierwszy
scenariusz obejmuje jedną wizytę, jedną walutę i jedną autoryzację kwoty
wyliczonej przez hosta. Pełna przedpłata i depozyt różnią się kwotą.
Rozliczenie pozostałej części ceny wymaga odrębnej decyzji hosta.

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

## Przebieg i odzyskiwanie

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
   wynik z potwierdzenia komendy. Pracownik w tle ponawia zlecenie z tym
   samym kluczem. Nie utrzymuj blokady bazy podczas połączeń z operatorem.
6. W pierwszym wariancie po pobraniu środków host potwierdza wizytę
   `pending`. Jeśli potwierdzenie stało się niemożliwe, zleca zwrot.
   Przy trwałej odmowie pobrania anuluje oczekującą wizytę zgodnie z polityką.
   Konflikt rewizji wymaga odczytu bieżącego stanu. Nierozstrzygnięte przypadki
   trafiają do kolejki obsługi ręcznej.

## Anulowanie

[Okno anulowania](../../packages/engine/src/constraints.ts) określa, czy
wolno anulować wizytę. Osobna, zapisana przy zakupie reguła określa kwotę
zwrotu. Dla przykładowego progu 24 godzin host zwraca cały depozyt przy
co najmniej 24 godzinach do wizyty, a poniżej progu zatrzymuje go, o ile
tak skonfigurowano tę ofertę. Porównanie dotyczy chwil w czasie.
Przed pobraniem środków wystarczy zwolnić autoryzację. Po pobraniu suma
zwrotów wykonanych i zleconych nie może przekraczać pobranej kwoty.

## Próby przed pierwszym RC

| Sytuacja | Oczekiwany wynik |
| --- | --- |
| Dwa procesy przyjmują tę samą autoryzację | Jedna wizyta i jedno pobranie |
| Autoryzacja dokładnie w chwili wygaśnięcia | Brak nowej konwersji i zwolnienie autoryzacji |
| Utrata odpowiedzi po konwersji lub pobraniu | Ten sam wynik po odtworzeniu, bez drugiego obciążenia |
| Anulowanie podczas pobierania | Po ustaleniu wyniku jedno zwolnienie albo jeden zwrot |
| Anulowanie tuż przed progiem, na progu i tuż po nim | Kwota zgodna z zapisaną regułą również w dniu zmiany czasu |
| Błędna kwota, waluta lub konto operatora | Brak konwersji i wpis do wyjaśnienia |
| Przywrócenie kopii po pobraniu | Uzgodnienie z operatorem przed wznowieniem zleceń |

Do decyzji przed implementacją pozostają obsługa ręcznego potwierdzenia wizyty,
zmiana ceny po przeniesieniu terminu i rozliczanie serii. Pierwsze testy
powinny używać symulatora operatora z kontrolowanym zegarem i awariami.
