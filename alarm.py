"""Alarm tylko dla nowych terminów.

`Alarm` podpina się pod `Worker`: `on_search_start=alarm.reset`, `on_check=alarm.on_check`.
Dla każdego wyszukiwania osobno pamięta klucze terminów z poprzedniego sprawdzenia
i woła `bot.alert` tylko wtedy, gdy sprawdzenie znalazło termin, którego wcześniej nie było. Sprawdzanie trwa dalej.

Słownictwo: GLOSSARY.md.
"""
from __future__ import annotations

import bot
from search import Search, Slot, format_slots, new_slots


class Alarm:
    """Stan alarmu dla aktywnych wyszukiwań. Wołany tylko z wątku roboczego."""

    def __init__(self):
        self._previous_keys: dict[Search, set] = {}

    def reset(self, searches: tuple = ()):
        """Nowy start (także z tymi samymi filtrami): pierwsze sprawdzenie każdego
        wyszukiwania traktuje wszystkie terminy jako nowe."""
        self._previous_keys = {}

    def on_check(self, search: Search, slots: list[Slot]):
        """Wynik sprawdzenia: alarm, jeśli są terminy nieobecne w poprzednim sprawdzeniu."""
        fresh = new_slots(slots, self._previous_keys.get(search, set()))
        self._previous_keys[search] = {s.key for s in slots}
        if fresh:
            bot.alert(subject(search, len(fresh)), body(fresh, slots))


def subject(search: Search, count: int) -> str:
    return f"Nowe terminy: {search.specialty.name}, {search.region.name} ({count})"


def body(fresh: list[Slot], slots: list[Slot]) -> str:
    return (
        f"Nowe terminy:\n{format_slots(fresh)}\n\n"
        f"Wszystkie aktualne terminy:\n{format_slots(slots)}\n\n"
        f"{bot.APP_URL}"
    )
