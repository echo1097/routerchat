from __future__ import annotations

import json
from typing import Any

from backend.core.database import getDb
from backend.core.utils import utcNow


def readAppSettings(*keys: str) -> dict[str, Any]:
    placeholders = ", ".join("?" for _ in keys)
    with getDb() as conn:
        rows = conn.execute(
            f"SELECT key, value_json FROM app_settings WHERE key IN ({placeholders})", keys
        )
        return {row["key"]: json.loads(row["value_json"]) for row in rows}


def readAppSetting(key: str) -> Any:
    return readAppSettings(key).get(key)


def writeAppSettings(updates: dict[str, Any]) -> None:
    if not updates:
        return
    now = utcNow()
    with getDb() as conn:
        conn.executemany(
            """
            INSERT INTO app_settings (key, value_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
              value_json = excluded.value_json,
              updated_at = excluded.updated_at
            """,
            [(key, json.dumps(value), now) for key, value in updates.items()],
        )


def writeAppSetting(key: str, value: Any) -> None:
    writeAppSettings({key: value})


def globalChatSystemPrompt() -> str:
    return str(readAppSetting("chat_system_prompt") or "")
