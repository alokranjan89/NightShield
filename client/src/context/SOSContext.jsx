/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { useAuth, useUser } from "@clerk/react";
import useSOS from "../hooks/useSOS.js";
import {
  clearAccountStorage,
  clearLegacyStorage,
  fetchContacts,
  fetchSOSHistory,
  getInitialData,
  getStorageScope,
  isGuestUserId,
  saveAlerts,
  saveContacts,
  saveSettings,
  syncContactsToServer,
} from "../services/api.js";
import { createAccountScopeGuard, getVisibleAccountData } from "../utils/accountScope.js";
import { DEFAULT_SETTINGS } from "../utils/constants.js";

export const SOSContext = createContext(null);

function getGuestUserId() {
  if (typeof window === "undefined") {
    return "guest-user";
  }

  const storageKey = "nightshield-guest-id";
  const existingId = window.localStorage.getItem(storageKey);

  if (existingId) {
    return existingId;
  }

  const nextId = `guest-${crypto.randomUUID()}`;
  window.localStorage.setItem(storageKey, nextId);
  return nextId;
}

export function SOSProvider({ children }) {
  const { isLoaded, isSignedIn, signOut, getToken } = useAuth();
  const { user } = useUser();
  const guestUserId = useMemo(() => getGuestUserId(), []);
  const isAuthenticatedAccount = Boolean(isLoaded && isSignedIn && user?.id);
  const accountUserId = isAuthenticatedAccount ? user.id : guestUserId;
  const scope = getStorageScope(accountUserId);
  const scopeGuard = useMemo(() => createAccountScopeGuard(), []);

  useLayoutEffect(() => {
    scopeGuard.setCurrentScope(scope);
  }, [scope, scopeGuard]);

  const [accountData, setAccountData] = useState(() => ({
    scope,
    ...getInitialData(accountUserId),
  }));
  const visibleData = getVisibleAccountData(accountData, scope);

  const updateDataForScope = useCallback(
    (expectedScope, update) => {
      if (!scopeGuard.isCurrent(expectedScope)) {
        return;
      }

      setAccountData((current) => {
        if (
          !scopeGuard.isCurrent(expectedScope) ||
          current.scope !== expectedScope
        ) {
          return current;
        }

        return typeof update === "function" ? update(current) : update;
      });
    },
    [scopeGuard]
  );

  const setScopedAlerts = useCallback(
    (nextAlerts) => {
      updateDataForScope(scope, (current) => ({
        ...current,
        alerts:
          typeof nextAlerts === "function"
            ? nextAlerts(current.alerts)
            : nextAlerts,
      }));
    },
    [scope, updateDataForScope]
  );

  const mergedUser = useMemo(
    () => ({
      id: accountUserId,
      name:
        user?.fullName ||
        user?.primaryEmailAddress?.emailAddress ||
        "Guest User",
      email: user?.primaryEmailAddress?.emailAddress || "",
    }),
    [accountUserId, user]
  );

  const sos = useSOS({
    setAlerts: setScopedAlerts,
    contacts: visibleData.contacts,
    settings: visibleData.settings,
    user: mergedUser,
    getToken,
  });

  useEffect(() => {
    clearLegacyStorage();
  }, []);

  useEffect(() => {
    let isCancelled = false;

    if (!isAuthenticatedAccount) {
      return () => {
        isCancelled = true;
      };
    }

    async function hydrateAccountData() {
      const [contactsResult, historyResult] = await Promise.allSettled([
        fetchContacts(accountUserId, getToken),
        fetchSOSHistory(accountUserId, getToken),
      ]);

      if (isCancelled || !scopeGuard.isCurrent(scope)) {
        return;
      }

      if (contactsResult.status === "rejected") {
        console.error("Failed to fetch emergency contacts", contactsResult.reason);
      }
      if (historyResult.status === "rejected") {
        console.error("Failed to fetch SOS history", historyResult.reason);
      }

      updateDataForScope(scope, (current) => {
        const baseData =
          current.scope === scope
            ? current
            : { scope, ...getInitialData(accountUserId) };
        return {
          ...baseData,
          contacts:
            contactsResult.status === "fulfilled"
              ? contactsResult.value
              : baseData.contacts,
          alerts:
            historyResult.status === "fulfilled"
              ? historyResult.value
              : baseData.alerts,
        };
      });
    }

    void hydrateAccountData();

    return () => {
      isCancelled = true;
    };
  }, [
    accountUserId,
    getToken,
    isAuthenticatedAccount,
    scope,
    scopeGuard,
    updateDataForScope,
  ]);

  useEffect(() => {
    if (accountData.scope !== scope) {
      return;
    }

    saveContacts(accountData.contacts, accountUserId);
    saveSettings(accountData.settings, accountUserId);
    saveAlerts(accountData.alerts, accountUserId);
  }, [accountData, accountUserId, scope]);

  const syncServerContacts = useCallback(
    async (nextContacts, expectedScope) => {
      if (
        !isAuthenticatedAccount ||
        !scopeGuard.isCurrent(expectedScope)
      ) {
        return;
      }

      try {
        await syncContactsToServer({
          userId: accountUserId,
          contacts: nextContacts,
          getToken,
        });
      } catch (error) {
        console.error("Failed to sync contacts to server", error);
      }
    },
    [
      accountUserId,
      getToken,
      isAuthenticatedAccount,
      scopeGuard,
    ]
  );

  const addContact = useCallback(
    (contact) => {
      if (!scopeGuard.isCurrent(scope)) {
        return;
      }

      const nextContacts = [
        {
          id: crypto.randomUUID(),
          isPrimary: visibleData.contacts.length === 0,
          ...contact,
        },
        ...visibleData.contacts,
      ];
      updateDataForScope(scope, (current) => ({
        ...current,
        contacts: nextContacts,
      }));
      void syncServerContacts(nextContacts, scope);
    },
    [
      scope,
      scopeGuard,
      syncServerContacts,
      updateDataForScope,
      visibleData.contacts,
    ]
  );

  const deleteContact = useCallback(
    (contactId) => {
      if (!scopeGuard.isCurrent(scope)) {
        return;
      }

      const nextContacts = visibleData.contacts.filter(
        (contact) => contact.id !== contactId
      );
      updateDataForScope(scope, (current) => ({
        ...current,
        contacts: nextContacts,
      }));
      void syncServerContacts(nextContacts, scope);
    },
    [
      scope,
      scopeGuard,
      syncServerContacts,
      updateDataForScope,
      visibleData.contacts,
    ]
  );

  const markPrimary = useCallback(
    (contactId) => {
      if (!scopeGuard.isCurrent(scope)) {
        return;
      }

      const nextContacts = visibleData.contacts.map((contact) => ({
        ...contact,
        isPrimary: contact.id === contactId,
      }));
      updateDataForScope(scope, (current) => ({
        ...current,
        contacts: nextContacts,
      }));
      void syncServerContacts(nextContacts, scope);
    },
    [
      scope,
      scopeGuard,
      syncServerContacts,
      updateDataForScope,
      visibleData.contacts,
    ]
  );

  const updateSettings = useCallback(
    (partialSettings) => {
      updateDataForScope(scope, (current) => ({
        ...current,
        settings: { ...current.settings, ...partialSettings },
      }));
    },
    [scope, updateDataForScope]
  );

  const logout = useCallback(async () => {
    const logoutUserId = accountUserId;
    const logoutScope = scope;

    if (!isGuestUserId(logoutUserId)) {
      clearAccountStorage(logoutUserId);
    }

    sos.resetSOSState();
    updateDataForScope(logoutScope, {
      scope: "logged-out",
      contacts: [],
      settings: { ...DEFAULT_SETTINGS },
      alerts: [],
    });

    await signOut({ redirectUrl: "/login" });
  }, [accountUserId, scope, signOut, sos, updateDataForScope]);

  const value = useMemo(
    () => ({
      contacts: visibleData.contacts,
      settings: visibleData.settings,
      alerts: visibleData.alerts,
      user: mergedUser,
      isLoaded,
      isSignedIn,
      addContact,
      deleteContact,
      markPrimary,
      updateSettings,
      logout,
      ...sos,
    }),
    [
      addContact,
      deleteContact,
      isLoaded,
      isSignedIn,
      logout,
      markPrimary,
      mergedUser,
      sos,
      updateSettings,
      visibleData,
    ]
  );

  return <SOSContext.Provider value={value}>{children}</SOSContext.Provider>;
}
