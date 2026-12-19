import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { providerApi } from "./providerApi.js";

export function useModels({ providers, currentProviderId, usesActiveProvider, setStatus }) {
  const [catalog, setCatalog] = useState(null);
  const [knownModels, setKnownModels] = useState([]);
  const latestRequestRef = useRef(0);

  const loadModels = useCallback(async () => {
    const requestId = ++latestRequestRef.current;
    try {
      const models = await providerApi.listModels(usesActiveProvider ? undefined : currentProviderId);
      if (requestId === latestRequestRef.current) setCatalog({ providerId: currentProviderId, models });
    } catch (error) {
      if (requestId !== latestRequestRef.current) return;
      setCatalog(null);
      setStatus(error.message);
    }
  }, [currentProviderId, usesActiveProvider]);

  useEffect(() => {
    loadModels();
  }, [loadModels]);

  // History can contain other providers. The current catalog is already loaded above.
  useEffect(() => {
    let cancelled = false;
    const others = providers.filter(({ id, hasKey }) => hasKey && id !== currentProviderId);
    Promise.all(others.map(({ id }) => providerApi.listModels(id).catch(() => []))).then((lists) => {
      if (!cancelled) setKnownModels(lists.flat());
    });
    return () => { cancelled = true; };
  }, [currentProviderId, providers]);

  const models = useMemo(
    () => catalog?.providerId === currentProviderId ? catalog.models : [],
    [catalog, currentProviderId],
  );
  const chatModels = useMemo(() => [...models, ...knownModels], [models, knownModels]);
  return { models, chatModels, loadModels };
}
