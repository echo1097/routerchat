from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Response

from backend.core.appSettings import readAppSetting, readAppSettings, writeAppSettings
from backend.core.utils import patchUpdates
from backend.providers.registry import getActiveProvider, getProvider
from backend.settings.settingsModels import AppSettingsPatchRequest

router = APIRouter()


BOOLEAN_SETTINGS = (
    "generate_chat_name", "hide_free_models", "hide_batch_models",
    "disable_prompt_caching", "nitro_mode", "cheapest_mode",
    "privacy_mode", "zdr_mode", "smooth_streaming",
)


def appSettingsPayload() -> dict[str, Any]:
    saved = readAppSettings(
        *BOOLEAN_SETTINGS, "transcription_model", "chat_system_prompt", "hour_prompt_cache", "update_checks"
    )
    return {
        **{key: bool(saved.get(key)) for key in BOOLEAN_SETTINGS},
        "transcription_model": saved.get("transcription_model") or "openai/whisper-1",
        "default_model": getActiveProvider().defaultModelId(),
        "chat_system_prompt": str(saved.get("chat_system_prompt") or ""),
        "hour_prompt_cache": saved.get("hour_prompt_cache") is not False,
        "update_checks": saved.get("update_checks") is not False,
    }


@router.get("/api/settings/key-status")
async def keyStatus() -> dict[str, Any]:
    return await getActiveProvider().keyStatus()


@router.get("/api/settings")
def getAppSettings() -> dict[str, Any]:
    return appSettingsPayload()


@router.patch("/api/settings")
def updateAppSettings(payload: AppSettingsPatchRequest) -> dict[str, Any]:
    updates = patchUpdates(payload)
    if payload.transcription_model is not None:
        modelId = payload.transcription_model.strip()
        modelIds = {model["id"] for model in (readAppSetting("transcription_models") or [])}
        if not modelId or modelId not in modelIds | {"openai/whisper-1"}:
            raise HTTPException(400, "Choose an available transcription model.")
        updates["transcription_model"] = modelId
    if payload.default_model is not None:
        model_id = payload.default_model.strip()
        provider = getActiveProvider()
        ids = {model["id"] for model in provider.cachedModels() if model.get("id")}
        if ids and model_id not in ids:
            raise HTTPException(status_code=400, detail="Unknown model.")
        del updates["default_model"]
        updates[provider.defaultModelSetting] = model_id
    if payload.nitro_mode:
        updates.setdefault("cheapest_mode", False)
    if payload.cheapest_mode:
        updates.setdefault("nitro_mode", False)
    writeAppSettings(updates)
    return appSettingsPayload()


@router.get("/api/models")
async def getModels(response: Response, provider: str | None = None) -> dict[str, Any]:
    response.headers["Cache-Control"] = "no-store"
    provider = getProvider(provider or "") or getActiveProvider()
    api_key = provider.readKey()
    if not api_key:
        models = provider.cachedModels()
        if models:
            return {"models": models, "cached": True}
        raise HTTPException(status_code=401, detail=provider.missingKeyMessage)

    try:
        models = await provider.listModels(api_key)
        provider.cacheModels(models)
        return {"models": models, "cached": False}
    except HTTPException:
        models = provider.cachedModels()
        if models:
            return {"models": models, "cached": True}
        raise
