import { useCallback, useEffect, useRef, useState } from "react";

const emptyState = (scope) => ({
  scope,
  location: null,
  error: "",
  isFetchingLocation: false,
});

export default function useLocation(scopeId) {
  const [state, setState] = useState(() => emptyState(scopeId));
  const scopeRef = useRef(scopeId);
  scopeRef.current = scopeId;
  const visibleState = state.scope === scopeId ? state : emptyState(scopeId);

  useEffect(() => {
    setState(emptyState(scopeId));
  }, [scopeId]);

  const clearLocation = useCallback(() => {
    setState(emptyState(scopeRef.current));
  }, []);

  const requestLocation = useCallback(async () => {
    const requestScope = scopeId;

    if (!navigator.geolocation) {
      const message = "Location services are not available in this browser.";
      if (scopeRef.current === requestScope) {
        setState((current) => ({
          ...(current.scope === requestScope
            ? current
            : emptyState(requestScope)),
          error: message,
        }));
      }
      throw new Error(message);
    }

    setState((current) => ({
      ...(current.scope === requestScope ? current : emptyState(requestScope)),
      isFetchingLocation: true,
      error: "",
    }));

    try {
      const position = await new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 0,
        });
      });

      const nextLocation = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy,
        capturedAt: new Date().toISOString(),
      };

      if (scopeRef.current === requestScope) {
        setState((current) => ({
          ...(current.scope === requestScope
            ? current
            : emptyState(requestScope)),
          location: nextLocation,
        }));
      }
      return nextLocation;
    } catch (requestError) {
      const message = requestError.message || "Unable to fetch location.";
      if (scopeRef.current === requestScope) {
        setState((current) => ({
          ...(current.scope === requestScope
            ? current
            : emptyState(requestScope)),
          error: message,
        }));
      }
      throw requestError;
    } finally {
      if (scopeRef.current === requestScope) {
        setState((current) => ({
          ...(current.scope === requestScope
            ? current
            : emptyState(requestScope)),
          isFetchingLocation: false,
        }));
      }
    }
  }, [scopeId]);

  return {
    location: visibleState.location,
    error: visibleState.error,
    isFetchingLocation: visibleState.isFetchingLocation,
    requestLocation,
    clearLocation,
  };
}
