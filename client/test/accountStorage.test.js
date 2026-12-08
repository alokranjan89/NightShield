import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createAccountScopeGuard,
  getVisibleAccountData,
} from "../src/utils/accountScope.js";

const processEnvironment = globalThis.process.env;
const previousApiBaseUrl = processEnvironment.VITE_API_BASE_URL;
processEnvironment.VITE_API_BASE_URL = "http://localhost:5000";
const {
  clearAccountStorage,
  clearLegacyStorage,
  fetchContacts,
  getInitialData,
  saveAlerts,
  saveContacts,
  saveSettings,
  syncContactsToServer,
} = await import("../src/services/api.js");
if (previousApiBaseUrl === undefined) {
  delete processEnvironment.VITE_API_BASE_URL;
} else {
  processEnvironment.VITE_API_BASE_URL = previousApiBaseUrl;
}

function installBrowserStorage(t) {
  const previousWindow = globalThis.window;
  const values = new Map();
  globalThis.window = {
    localStorage: {
      getItem(key) {
        return values.has(key) ? values.get(key) : null;
      },
      setItem(key, value) {
        values.set(key, value);
      },
      removeItem(key) {
        values.delete(key);
      },
      key(index) {
        return [...values.keys()][index] || null;
      },
      get length() {
        return values.size;
      },
    },
  };
  t.after(() => {
    if (previousWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = previousWindow;
    }
  });
  return values;
}

function jsonResponse(body) {
  return {
    ok: true,
    headers: { get: () => "application/json" },
    json: async () => body,
  };
}

test("authenticated contacts come from the account-scoped backend, not browser storage", async (t) => {
  installBrowserStorage(t);
  const previousFetch = globalThis.fetch;
  const backendContacts = new Map();
  globalThis.fetch = async (url, options = {}) => {
    const userId = decodeURIComponent(new URL(url).pathname.split("/").pop());
    if (options.method === "PUT") {
      const body = JSON.parse(options.body);
      backendContacts.set(userId, body.contacts);
    }
    return jsonResponse(
      (backendContacts.get(userId) || []).map((contact, index) => ({
        ...contact,
        _id: contact.id || `${userId}-contact-${index}`,
        userId,
      }))
    );
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
  });

  const contactsA = [{ id: "a1", name: "User A contact", phone: "111" }];
  const contactsB = [{ id: "b1", name: "User B contact", phone: "222" }];
  await syncContactsToServer({
    userId: "user_A",
    contacts: contactsA,
    getToken: async () => "token-A",
  });
  assert.deepEqual(
    (await fetchContacts("user_A", async () => "token-A")).map(
      ({ id, name, phone }) => ({ id, name, phone })
    ),
    contactsA
  );
  saveContacts(contactsA, "user_A");
  saveAlerts([{ id: "alert-A", status: "Active" }], "user_A");
  clearAccountStorage("user_A");

  assert.deepEqual(await fetchContacts("user_B", async () => "token-B"), []);
  await syncContactsToServer({
    userId: "user_B",
    contacts: contactsB,
    getToken: async () => "token-B",
  });
  assert.deepEqual(await fetchContacts("user_B", async () => "token-B"), [
    {
      ...contactsB[0],
      contactUserId: "",
      relation: "",
      isPrimary: false,
    },
  ]);
  assert.deepEqual(getInitialData("user_B").contacts, []);
  assert.deepEqual(getInitialData("user_B").alerts, []);
});

test("guest data stays separate and persisted guest alerts omit sensitive fields", (t) => {
  const values = installBrowserStorage(t);
  const guestContacts = [{ id: "g1", name: "Guest contact", phone: "333" }];

  saveContacts(guestContacts, "guest-device-1");
  saveSettings({ soundEnabled: false }, "guest-device-1");
  saveAlerts(
    [{
      id: "guest-alert",
      status: "Active",
      location: { lat: 1.2, lng: 3.4 },
      evidence: [{ url: "private-evidence-url" }],
      payload: { contacts: guestContacts },
    }],
    "guest-device-1"
  );

  const guestData = getInitialData("guest-device-1");
  assert.deepEqual(guestData.contacts, guestContacts);
  assert.equal(guestData.alerts[0].id, "guest-alert");
  assert.equal("location" in guestData.alerts[0], false);
  assert.equal("evidence" in guestData.alerts[0], false);
  assert.equal("payload" in guestData.alerts[0], false);
  assert.deepEqual(getInitialData("user_A").contacts, []);
  assert.deepEqual(getInitialData("user_A").alerts, []);
  assert.ok([...values.keys()].every((key) => key.startsWith("nightshield:v2:guest:")));
});

test("logout cleanup removes only the authenticated account's cached data", (t) => {
  installBrowserStorage(t);
  saveSettings({ soundEnabled: false }, "user_A");
  saveSettings({ soundEnabled: true }, "user_B");
  saveContacts([{ id: "guest-contact" }], "guest-device-1");

  clearAccountStorage("user_A");

  assert.equal(getInitialData("user_A").settings.soundEnabled, true);
  assert.equal(getInitialData("user_B").settings.soundEnabled, true);
  assert.deepEqual(getInitialData("guest-device-1").contacts, [
    { id: "guest-contact" },
  ]);
});

test("legacy unscoped caches are discarded instead of assigned to an account", (t) => {
  const values = installBrowserStorage(t);
  values.set("nightshield-contacts", JSON.stringify([{ name: "Old account" }]));
  values.set("nightshield-settings", JSON.stringify({ soundEnabled: false }));
  values.set("nightshield-alerts", JSON.stringify([{ id: "old-alert" }]));

  clearLegacyStorage();

  assert.equal(values.size, 0);
});

test("account switches hide stale UI state and reject delayed previous-scope results", async () => {
  const stateA = {
    scope: "user:user_A",
    contacts: [{ name: "A private contact" }],
    settings: { soundEnabled: false },
    alerts: [{ id: "A private alert" }],
  };
  const visibleForB = getVisibleAccountData(stateA, "user:user_B");
  assert.deepEqual(visibleForB.contacts, []);
  assert.deepEqual(visibleForB.alerts, []);
  assert.equal(visibleForB.settings.soundEnabled, true);

  const scopeGuard = createAccountScopeGuard("user:user_A");
  let resolveResponse;
  let appliedResponse;
  const delayedResponse = new Promise((resolve) => {
    resolveResponse = resolve;
  }).then((response) => {
    if (scopeGuard.isCurrent("user:user_A")) {
      appliedResponse = response;
    }
  });

  scopeGuard.setCurrentScope("user:user_B");
  resolveResponse([{ id: "A private alert" }]);
  await delayedResponse;

  assert.equal(appliedResponse, undefined);
});
