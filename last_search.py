"""Zapamiętane wyszukiwania: zapis do last_search.json i przywracanie przy starcie okna.

Plik leży w katalogu projektu (w .gitignore). Logika przywracania jest w search.restore_search;
tu jest tylko plik i pobieranie aktualnych list przez wątek roboczy.

Słownictwo: GLOSSARY.md.
"""
from __future__ import annotations

import json
import os
import tempfile
from concurrent.futures import TimeoutError as FutureTimeout
from pathlib import Path
from typing import Callable, Optional, Sequence, Tuple

import bot
from search import FilterOptions, RestoredList, Search, restore_search
from worker import LoginRequired

PATH = bot.BASE / "last_search.json"
OPTIONS_TIMEOUT = 60  # s na każde pytanie o listy; jak w app.OPTIONS_TIMEOUT


def save(searches: Sequence[Search], path: Optional[Path] = None):
    """Zapisuje listę wyszukiwań atomowo (plik tymczasowy + os.replace). Błąd tylko loguje."""
    path = Path(path or PATH)
    tmp = None
    try:
        fd, tmp = tempfile.mkstemp(prefix=".last_search.", suffix=".tmp", dir=str(path.parent))
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"searches": [s.to_dict() for s in searches]}, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
        tmp = None
    except Exception as e:  # noqa: BLE001
        bot.log(f"Nie udało się zapisać ostatniego wyszukiwania: {e}")
    finally:
        if tmp:
            try:
                os.unlink(tmp)
            except OSError:
                pass


def load(worker, path: Optional[Path] = None, timeout: float = OPTIONS_TIMEOUT) -> Optional[RestoredList]:
    """Przywraca wyszukiwania z pliku względem aktualnych list z Medicover.

    Brak pliku albo uszkodzony plik -> None (puste okno). Błąd pobierania list kończy
    przywracanie: zostaje to, co się udało, plus ostrzeżenie dla okna. Nigdy nie rzuca wyjątku.
    """
    path = Path(path or PATH)
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as e:
        bot.log(f"Pominięto uszkodzony {path.name}: {e}")
        return None
    if isinstance(saved, dict) and "searches" in saved:
        items = saved["searches"] if isinstance(saved["searches"], list) else []
    else:
        items = [saved]  # starszy format: pojedyncze wyszukiwanie

    cache: dict = {}  # wyszukiwania z tego samego miasta pytają o te same listy

    def options_for(region_id: Optional[str], specialty_id: Optional[str],
                    clinic_ids: Tuple[str, ...]) -> FilterOptions:
        key = (region_id, specialty_id, clinic_ids)
        if key not in cache:
            cache[key] = worker.load_options(*key).result(timeout=timeout)
        return cache[key]

    searches: list = []
    warnings: list = []
    for number, item in enumerate(items, 1):
        prefix = f"Wyszukiwanie {number}: " if len(items) > 1 else ""
        try:
            restored = restore_search(item, options_for)
        except Exception as e:  # noqa: BLE001
            message = f"Nie udało się przywrócić ostatniego wyszukiwania: {_reason(e)}"
            bot.log(message)
            warnings.append(message)
            break  # kolejne pytania skończyłyby się tak samo (np. brak sesji)
        if restored.search is not None:
            searches.append(restored.search)
        warnings += [prefix + w for w in restored.warnings]
    if not searches and not warnings:
        return None  # plik w niepoprawnym formacie
    return RestoredList(tuple(searches), tuple(warnings))


def _reason(e: Exception) -> str:
    if isinstance(e, FutureTimeout):
        return "Medicover nie odpowiedział na czas"
    if isinstance(e, LoginRequired):
        return "wymagane logowanie"
    return str(e) or type(e).__name__


def restorer(worker, path: Optional[Path] = None) -> Callable[[], Optional[RestoredList]]:
    """Funkcja dla create_app(..., restore_saved=...)."""
    return lambda: load(worker, path)
