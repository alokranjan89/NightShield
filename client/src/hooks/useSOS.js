import { useCallback, useEffect, useRef, useState } from "react";
import {
  buildSOSPayload,
  isGuestUserId,
  resolveAlert,
  resolveSOSSession,
  saveUserLocation,
  sendSOS,
} from "../services/api.js";
import { unlockAlarmAudio } from "../utils/alarm.js";
import { SOS_STATUS } from "../utils/constants.js";
import useLocation from "./useLocation.js";

export default function useSOS({
  setAlerts,
  contacts,
  settings,
  user,
  getToken,
}) {
  const { location, error: locationError, isFetchingLocation, requestLocation, clearLocation } =
    useLocation(user?.id);
  const [status, setStatus] = useState(SOS_STATUS.idle);
  const [error, setError] = useState("");
  const [isSOSActive, setIsSOSActive] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [incomingAlert, setIncomingAlert] = useState(null);
  const [activeAlert, setActiveAlert] = useState(null);
  const [stateUserId, setStateUserId] = useState(user?.id);
  const userIdRef = useRef(user?.id);
  const operationEpochRef = useRef(0);
  userIdRef.current = user?.id;
  const isCurrentOperation = useCallback(
    (requestUserId, requestEpoch) =>
      userIdRef.current === requestUserId &&
      operationEpochRef.current === requestEpoch,
    []
  );

  useEffect(() => {
    operationEpochRef.current += 1;
    setStateUserId(user?.id);
    setStatus(SOS_STATUS.idle);
    setError("");
    setIsSOSActive(false);
    setIsSending(false);
    setIncomingAlert(null);
    setActiveAlert(null);
    clearLocation();
  }, [clearLocation, user?.id]);

  const setIncomingAlertForUser = useCallback(
    (nextAlert) => {
      const requestUserId = user?.id;
      if (userIdRef.current !== requestUserId) {
        return;
      }

      setIncomingAlert((currentAlert) => {
        if (userIdRef.current !== requestUserId) {
          return currentAlert;
        }

        return typeof nextAlert === "function"
          ? nextAlert(currentAlert)
          : nextAlert;
      });
    },
    [user?.id]
  );

  const syncUserLocation = useCallback(async () => {
    const requestUserId = user?.id;
    const requestEpoch = operationEpochRef.current;
    if (isGuestUserId(requestUserId) || !settings.locationEnabled) {
      return false;
    }

    try {
      const nextLocation = await requestLocation();
      if (!isCurrentOperation(requestUserId, requestEpoch)) {
        return false;
      }

      await saveUserLocation({
        userId: requestUserId,
        location: nextLocation,
        getToken,
      });
      return isCurrentOperation(requestUserId, requestEpoch);
    } catch {
      return false;
    }
  }, [
    getToken,
    isCurrentOperation,
    requestLocation,
    settings.locationEnabled,
    user?.id,
  ]);

  useEffect(() => {
    let isCancelled = false;

    async function runSync() {
      if (isCancelled) {
        return;
      }

      await syncUserLocation();
    }

    void runSync();

    const intervalId = window.setInterval(() => {
      void runSync();
    }, 30000);

    const handleWindowFocus = () => {
      void runSync();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void runSync();
      }
    };

    window.addEventListener("focus", handleWindowFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      isCancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", handleWindowFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [syncUserLocation]);

  function beginHold() {
    const requestUserId = user?.id;
    if (userIdRef.current !== requestUserId) {
      return;
    }

    if (isSending || isSOSActive) {
      return;
    }

    void unlockAlarmAudio();
    setError("");
    setStatus(SOS_STATUS.holding);
  }

  function stopHold() {
    if (userIdRef.current !== user?.id) {
      return;
    }

    if (status === SOS_STATUS.holding) {
      setStatus(SOS_STATUS.idle);
    }
  }

  async function retryLocation() {
    const requestUserId = user?.id;
    const requestEpoch = operationEpochRef.current;
    setError("");
    const nextLocation = await requestLocation();
    if (!isCurrentOperation(requestUserId, requestEpoch)) {
      return null;
    }

    if (!isGuestUserId(requestUserId)) {
      await saveUserLocation({
        userId: requestUserId,
        location: nextLocation,
        getToken,
      });
    }
    if (!isCurrentOperation(requestUserId, requestEpoch)) {
      return null;
    }

    if (!isSOSActive && status === SOS_STATUS.error) {
      setStatus(SOS_STATUS.idle);
    }
    return nextLocation;
  }

  async function triggerSOS(options = {}) {
    const requestUserId = user?.id;
    const requestEpoch = operationEpochRef.current + 1;
    operationEpochRef.current = requestEpoch;
    if (!isCurrentOperation(requestUserId, requestEpoch)) {
      return null;
    }

    setError("");
    setIsSending(true);
    setIsSOSActive(true);
    setStatus(SOS_STATUS.sending);

    try {
      if (settings.soundEnabled) {
        await unlockAlarmAudio();
      }

      if (!isCurrentOperation(requestUserId, requestEpoch)) {
        return null;
      }

      let nextLocation = null;
      let nextLocationError = "";

      if (settings.locationEnabled) {
        try {
          nextLocation = await requestLocation();
          if (!isCurrentOperation(requestUserId, requestEpoch)) {
            return null;
          }

          if (!isGuestUserId(requestUserId)) {
            await saveUserLocation({
              userId: requestUserId,
              location: nextLocation,
              getToken,
            });
          }
          if (!isCurrentOperation(requestUserId, requestEpoch)) {
            return null;
          }
        } catch (locationRequestError) {
          if (!isCurrentOperation(requestUserId, requestEpoch)) {
            return null;
          }

          nextLocationError =
            locationRequestError.message || "Location could not be fetched.";
        }
      }

      const payload = buildSOSPayload({
        user,
        contacts,
        location: nextLocation,
        locationError: nextLocationError,
        settings,
        source: options.source || "manual",
        targetContact: options.targetContact || null,
      });

      const alert = await sendSOS(payload, getToken);
      if (!isCurrentOperation(requestUserId, requestEpoch)) {
        return null;
      }

      setActiveAlert(alert);
      setAlerts((current) => [alert, ...current]);
      setStatus(SOS_STATUS.sent);

      if (nextLocationError) {
        setError("SOS sent without live location.");
      }

      return alert;
    } catch (requestError) {
      if (!isCurrentOperation(requestUserId, requestEpoch)) {
        return null;
      }

      setError(requestError.message || "Unable to send SOS.");
      setStatus(SOS_STATUS.error);
      setIsSOSActive(false);
      setActiveAlert(null);
      throw requestError;
    } finally {
      if (isCurrentOperation(requestUserId, requestEpoch)) {
        setIsSending(false);
      }
    }
  }

  function cancelSOS() {
    const requestUserId = user?.id;
    if (userIdRef.current !== requestUserId) {
      return;
    }

    operationEpochRef.current += 1;
    setIsSOSActive(false);
    setActiveAlert(null);
    setStatus(SOS_STATUS.idle);
    setError("");
  }

  async function resolveSOS(alertId) {
    const requestUserId = user?.id;
    const requestEpoch = operationEpochRef.current;
    try {
      await resolveSOSSession(alertId, getToken);
    } catch {
      // Keep local cleanup even if the resolve request fails.
    }

    if (!isCurrentOperation(requestUserId, requestEpoch)) {
      return;
    }

    setAlerts((current) => resolveAlert(current, alertId, requestUserId));
    setIsSOSActive(false);
    setActiveAlert(null);
    setStatus(SOS_STATUS.idle);
    setError("");
  }

  function dismissIncomingAlert() {
    setIncomingAlertForUser(null);
  }

  const resetSOSState = useCallback(() => {
    operationEpochRef.current += 1;
    setActiveAlert(null);
    setIsSOSActive(false);
    setIsSending(false);
    setStatus(SOS_STATUS.idle);
    setError("");
    setIncomingAlert(null);
    clearLocation();
  }, [clearLocation]);

  const friendlyLocationError = locationError
    ? "Location access is off right now. You can still send an alert and update permissions later."
    : "";
  const hasCurrentState = stateUserId === user?.id;

  return {
    status: hasCurrentState ? status : SOS_STATUS.idle,
    error: hasCurrentState ? error || friendlyLocationError : "",
    isSOSActive: hasCurrentState && isSOSActive,
    isSending: hasCurrentState && isSending,
    location,
    isFetchingLocation: hasCurrentState && isFetchingLocation,
    incomingAlert: hasCurrentState ? incomingAlert : null,
    setIncomingAlert: setIncomingAlertForUser,
    activeAlert: hasCurrentState ? activeAlert : null,
    beginHold,
    stopHold,
    retryLocation,
    triggerSOS,
    cancelSOS,
    resolveSOS,
    resetSOSState,
    dismissIncomingAlert,
  };
}
