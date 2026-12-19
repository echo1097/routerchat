import { useEffect, useState } from "react";
import { api } from "../api.js";
import { readLocalAppSettings, writeLocalAppSettings } from "../localStorage.js";
import { parseRoute } from "../routing.js";
import { checkForUpdate, clearUpdateCheck } from "../updates/updateCheck.js";
import { DEFAULT_MODEL } from "./settingsDefaults.js";

const messages = {
  generate_chat_name: ["Chat name generation off", "Chat names will be generated"],
  hide_free_models: ["Free models shown", "Free models hidden"],
  hide_batch_models: ["Batch models shown", "Batch models hidden"],
  disable_prompt_caching: ["Prompt caching enabled", "Prompt caching disabled"],
  hour_prompt_cache: ["Cache kept for 5 minutes", "Cache kept for 1 hour"],
  update_checks: ["Update checks disabled", "Update checks enabled"],
  nitro_mode: ["Turbo disabled", "Turbo enabled"],
  cheapest_mode: ["Cheapest first disabled", "Cheapest first enabled"],
  privacy_mode: ["Privacy mode disabled", "Privacy mode enabled"],
  zdr_mode: ["Zero data retention disabled", "Zero data retention enabled"],
  smooth_streaming: ["Smooth text disabled", "Smooth text enabled"],
  show_prompt_navigation_rail: ["Nav bar hidden", "Nav bar shown"],
};

function readPreferences(payload = {}) {
  const local = readLocalAppSettings();
  const preferences = {};
  for (const key of Object.keys(messages)) {
    const enabledByDefault = ["hour_prompt_cache", "update_checks", "show_prompt_navigation_rail"].includes(key);
    const fallback = enabledByDefault ? local[key] !== false : Boolean(local[key]);
    preferences[key] = typeof payload[key] === "boolean" ? payload[key] : fallback;
  }
  return preferences;
}

function patchSettings(changes) {
  return api("/api/settings", { method: "PATCH", body: JSON.stringify(changes) });
}

export function useAppSettings({ setSettings, setStatus, showToast }) {
  const [preferences, setPreferences] = useState(readPreferences);
  const [chatSystemPrompt, setChatSystemPrompt] = useState("");
  const [defaultModel, setDefaultModel] = useState(DEFAULT_MODEL);

  function applyPreferences(changes) {
    setPreferences((current) => ({ ...current, ...changes }));
    writeLocalAppSettings(changes);
    if ("nitro_mode" in changes) {
      setSettings((current) => ({ ...current, nitro_mode: changes.nitro_mode }));
    }
    if ("update_checks" in changes) {
      if (changes.update_checks) checkForUpdate();
      else clearUpdateCheck();
    }
  }

  async function loadAppSettings(initial = false) {
    try {
      const payload = await api("/api/settings");
      const model = payload.default_model || DEFAULT_MODEL;
      setDefaultModel(model);
      setChatSystemPrompt(typeof payload.chat_system_prompt === "string" ? payload.chat_system_prompt : "");
      applyPreferences(readPreferences(payload));
      if (initial && parseRoute().page === "home") {
        setSettings((current) => ({ ...current, model }));
      }
    } catch (error) {
      setStatus(error.message);
    }
  }

  useEffect(() => {
    loadAppSettings(true);
  }, []);

  async function updatePreference(key, value) {
    const changes = { [key]: value };
    if (key === "nitro_mode" && value) changes.cheapest_mode = false;
    if (key === "cheapest_mode" && value) changes.nitro_mode = false;
    applyPreferences(changes);

    try {
      if (key !== "show_prompt_navigation_rail") {
        const payload = await patchSettings({ [key]: value });
        if (key === "generate_chat_name" && typeof payload[key] !== "boolean") {
          setStatus("Saved locally. Restart the server to use generated chat names.");
          return;
        }
        // Only reconcile the changed fields. Other toggles may have been edited in flight.
        const confirmed = {};
        for (const field of Object.keys(changes)) {
          if (typeof payload[field] === "boolean" && payload[field] !== changes[field]) {
            confirmed[field] = payload[field];
          }
        }
        if (Object.keys(confirmed).length) applyPreferences(confirmed);
      }
      showToast(messages[key][value ? 1 : 0]);
    } catch (error) {
      setStatus(`Saved locally. Restart the server to sync this setting. ${error.message}`);
    }
  }

  async function updateDefaultModel(modelId, applyToSelection) {
    try {
      const payload = await patchSettings({ default_model: modelId });
      const model = payload.default_model || modelId;
      setDefaultModel(model);
      if (applyToSelection) setSettings((current) => ({ ...current, model }));
      showToast("Default model updated");
    } catch (error) {
      setStatus(error.message);
    }
  }

  async function saveChatSystemPrompt(systemPrompt) {
    try {
      const payload = await patchSettings({ chat_system_prompt: systemPrompt });
      if (payload.chat_system_prompt !== systemPrompt) {
        throw new Error("Chat system prompt did not save. Restart the backend and try again.");
      }
      setChatSystemPrompt(payload.chat_system_prompt);
    } catch (error) {
      setStatus(error.message);
      throw error;
    }
  }

  return {
    preferences, updatePreference, loadAppSettings, defaultModel, updateDefaultModel,
    chatSystemPrompt, saveChatSystemPrompt,
  };
}
