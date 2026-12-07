# Spec: kilka wyszukiwań naraz

Status: resolved

Słownictwo: [GLOSSARY.md](../../GLOSSARY.md). Rozszerza [okno wyboru wyszukiwania](../okno-wyszukiwania/spec.md), gdzie aktywne mogło być tylko jedno **Wyszukiwanie**.

## Cel

Bot pilnuje **Terminów** dla kilku wyszukiwań jednocześnie, np. dla dwóch specjalizacji albo dwóch miast.

## Zachowanie

### Lista wyszukiwań
- Formularz dodaje wyszukiwanie do listy. Każde ma własne miasto, specjalizację, placówki, lekarzy i zakres dat.
- Pozycję można edytować i usunąć. Tego samego kompletu filtrów nie da się dodać dwa razy.
- **Start** sprawdza całą listę, a przy pustej liście samo wyszukiwanie z formularza.
- W trakcie sprawdzania listy nie można zmieniać. **Stop** zatrzymuje wszystkie wyszukiwania i lista zostaje do poprawienia.
- Lista zapisuje się w `last_search.json` przy starcie i wraca po ponownym uruchomieniu. Plik w starym formacie (jedno wyszukiwanie) nadal się wczytuje.

### Sprawdzanie
- W każdej rundzie bot robi po jednym **Sprawdzeniu** dla każdego wyszukiwania, po kolei. Odstęp `INTERVAL_MIN`–`INTERVAL_MAX` dzieli rundy.
- Błąd jednego sprawdzenia nie przerywa rundy: okno pokazuje go przy tym wyszukiwaniu i zostawia poprzednie terminy.
- Wymagane logowanie przerywa rundę.

### Wyniki i alarm
- Terminy są pokazane osobno dla każdego wyszukiwania.
- Nowe terminy są liczone osobno dla każdego wyszukiwania, więc każde może włączyć własny **Alarm**.

## Poza zakresem
Limit długości listy, włączanie i wyłączanie pojedynczych pozycji w trakcie sprawdzania, osobny odstęp dla każdego wyszukiwania.

## Answer

Zmiany w `worker.py`, `alarm.py`, `app.py`, `last_search.py`, `search.py` i `static/`. Testy pytest oraz przejście okna w przeglądarce headless z atrapą wątku roboczego. Nie sprawdzone na prawdziwym Medicover.
