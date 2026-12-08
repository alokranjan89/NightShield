import {
  DEFAULT_CONTACTS,
  DEFAULT_SETTINGS,
  MOCK_RECENT_ALERTS,
} from "../utils/constants.js";

const STORAGE_PREFIX = "nightshield:v2";
const STORAGE_DATA_KEYS = ["contacts", "settings", "alerts"];
const LEGACY_STORAGE_KEYS = [
  "nightshield-contacts",
  "nightshield-settings",
  "nightshield-alerts",
];
const clientEnv = import.meta.env || {};
const processEnv = globalThis.process?.env || {};
const configuredApiBaseUrl =
  clientEnv.VITE_API_BASE_URL?.trim() ||
  processEnv.VITE_API_BASE_URL?.trim() ||
  "";
const API_BASE_URL =
  configuredApiBaseUrl || (clientEnv.DEV ? "http://localhost:5000" : "");
const USE_MOCK_API = clientEnv.VITE_USE_MOCK_API === "true";

export function isGuestUserId(userId) {
  return !userId || userId === "guest-user" || String(userId).startsWith("guest-");
}

export function getStorageScope(userId) {
  return isGuestUserId(userId)
    ? "guest"
    : `user:${encodeURIComponent(String(userId))}`;
}

function getStorageKey(userId, key) {
  return `${STORAGE_PREFIX}:${getStorageScope(userId)}:${key}`;
}

function readStorage(userId, key, fallback) {
  if (typeof window === "undefined") {
    return fallback;
  }

  try {
    const stored = window.localStorage.getItem(getStorageKey(userId, key));
    return stored ? JSON.parse(stored) : fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(userId, key, value) {
  if (typeof window === "undefined") {
    return value;
  }

  window.localStorage.setItem(getStorageKey(userId, key), JSON.stringify(value));
  return value;
}

function sanitizePersistedAlert(alert) {
  return {
    id: alert.id,
    type: alert.type,
    status: alert.status,
    createdAt: alert.createdAt,
    source: alert.source,
    nearbyUsers: alert.nearbyUsers || 0,
    contactsNotified: alert.contactsNotified || 0,
  };
}

export function clearLegacyStorage() {
  if (typeof window === "undefined") {
    return;
  }

  LEGACY_STORAGE_KEYS.forEach((key) => window.localStorage.removeItem(key));
}

export function clearAccountStorage(userId) {
  if (typeof window === "undefined" || isGuestUserId(userId)) {
    return;
  }

  STORAGE_DATA_KEYS.forEach((key) => {
    window.localStorage.removeItem(getStorageKey(userId, key));
  });
}

function normalizeAlertResponse(response, payload) {
  return {
    id: response?.id || response?.sos?._id || `alert-${Date.now()}`,
    type: response?.type || "Emergency SOS",
    status: response?.status || "Active",
    createdAt:
      response?.createdAt || response?.sos?.createdAt || new Date().toISOString(),
    message: response?.message || "SOS created and alerts sent",
    payload: response?.payload || payload,
    sos: response?.sos || null,
    contactsNotified: response?.contactsNotified || 0,
    nearbyUsers: response?.nearbyUsers || 0,
    evidence: response?.evidence || response?.sos?.evidence || [],
    location:
      response?.location ||
      response?.sos?.location ||
      payload?.location ||
      null,
  };
}

async function requestJson(path, options = {}) {
  if (!API_BASE_URL) {
    throw new Error("API base URL is not configured.");
  }

  const authToken = options.getToken ? await options.getToken() : "";

  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...options.headers,
    },
    ...options,
  });

  const isJson = response.headers.get("content-type")?.includes("application/json");
  const body = isJson ? await response.json().catch(() => null) : null;

  if (!response.ok) {
    throw new Error(
      body?.message || body?.error || `Request failed with status ${response.status}.`
    );
  }

  return body;
}

export function getInitialData(userId) {
  const isGuest = isGuestUserId(userId);
  const storedAlerts = isGuest
    ? readStorage(userId, "alerts", MOCK_RECENT_ALERTS)
    : [];

  return {
    contacts: isGuest
      ? readStorage(userId, "contacts", DEFAULT_CONTACTS)
      : [],
    settings: readStorage(userId, "settings", DEFAULT_SETTINGS),
    alerts: Array.isArray(storedAlerts)
      ? storedAlerts.map(sanitizePersistedAlert)
      : [],
  };
}

export function buildSOSPayload({
  user,
  contacts,
  location,
  locationError,
  settings,
  source = "manual",
  targetContact = null,
}) {
  return {
    userId: user.id,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
    },
    source,
    createdAt: new Date().toISOString(),
    location,
    locationError,
    settings: {
      sosDelay: settings.sosDelay,
      soundEnabled: settings.soundEnabled,
      cameraEnabled: !isGuestUserId(user.id) && settings.cameraEnabled,
      locationEnabled: settings.locationEnabled,
    },
    contacts: contacts.map((contact) => ({
      id: contact.id,
      contactUserId: contact.contactUserId || "",
      name: contact.name,
      phone: contact.phone,
      relation: contact.relation,
      isPrimary: contact.isPrimary,
    })),
    targetContact: targetContact
      ? {
          id: targetContact.id,
          contactUserId: targetContact.contactUserId || "",
          name: targetContact.name,
          phone: targetContact.phone,
          relation: targetContact.relation,
          isPrimary: targetContact.isPrimary,
        }
      : null,
  };
}

export async function sendSOS(data, getToken) {
  if (!USE_MOCK_API) {
    const response = await requestJson("/api/sos", {
      method: "POST",
      body: JSON.stringify(data),
      getToken,
    });

    return normalizeAlertResponse(response, data);
  }

  await new Promise((resolve) => window.setTimeout(resolve, 1200));

  const currentAlerts = readStorage(data.userId, "alerts", MOCK_RECENT_ALERTS);
  const nextAlert = normalizeAlertResponse(
    {
      id: `alert-${Date.now()}`,
      type: "Emergency SOS",
      status: "Active",
      createdAt: new Date().toISOString(),
      payload: data,
      location: data.location,
    },
    data
  );

  saveAlerts([nextAlert, ...currentAlerts], data.userId);
  return nextAlert;
}

export async function resolveSOSSession(alertId, getToken) {
  if (!API_BASE_URL || !alertId) {
    return null;
  }

  return requestJson(`/api/sos/${alertId}/resolve`, {
    method: "PATCH",
    getToken,
  });
}

export async function fetchSOSHistory(userId, getToken) {
  if (!API_BASE_URL || isGuestUserId(userId)) {
    return [];
  }

  const response = await requestJson(`/api/sos/history/${userId}`, {
    getToken,
  });
  return Array.isArray(response)
    ? response.map((item) => normalizeAlertResponse(item, item.payload || null))
    : [];
}

export async function fetchContacts(userId, getToken) {
  if (!API_BASE_URL || isGuestUserId(userId)) {
    return [];
  }

  const response = await requestJson(
    `/api/contacts/${encodeURIComponent(userId)}`,
    { getToken }
  );
  return Array.isArray(response)
    ? response.map((contact) => ({
        id: contact.id || contact._id,
        contactUserId: contact.contactUserId || "",
        name: contact.name || "",
        phone: contact.phone || "",
        relation: contact.relation || "",
        isPrimary: Boolean(contact.isPrimary),
      }))
    : [];
}

export async function uploadSOSEvidence({
  file,
  userId,
  sosId,
  mediaType,
  captureAt,
  getToken,
}) {
  if (!API_BASE_URL) {
    throw new Error("API base URL is not configured.");
  }

  const authToken = getToken ? await getToken() : "";

  const formData = new FormData();
  formData.append("file", file);
  formData.append("userId", userId);
  formData.append("sosId", sosId || "session");
  formData.append("mediaType", mediaType);
  formData.append("captureAt", captureAt || new Date().toISOString());

  const response = await fetch(`${API_BASE_URL}/api/sos/evidence`, {
    method: "POST",
    headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
    body: formData,
  });

  const isJson = response.headers.get("content-type")?.includes("application/json");
  const body = isJson ? await response.json().catch(() => null) : null;

  if (!response.ok) {
    throw new Error(
      body?.message || body?.error || `Upload failed with status ${response.status}.`
    );
  }

  return body;
}

export async function getSOSEvidenceUrl({ sosId, publicId, getToken }) {
  if (!API_BASE_URL) {
    throw new Error("API base URL is not configured.");
  }
  const authToken = getToken ? await getToken() : "";
  const query = new URLSearchParams({ publicId });
  const response = await fetch(
    `${API_BASE_URL}/api/sos/evidence/${encodeURIComponent(sosId)}/access?${query}`,
    { headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined }
  );
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.url) {
    throw new Error(body?.message || "Unable to open saved evidence. Please retry.");
  }
  return body.url;
}

export async function saveUserLocation({ userId, location, getToken }) {
  if (!API_BASE_URL || isGuestUserId(userId) || !location) {
    return null;
  }

  return requestJson("/api/users/location", {
    method: "POST",
    body: JSON.stringify({
      userId,
      lat: location.lat ?? location.latitude,
      lng: location.lng ?? location.longitude,
    }),
    getToken,
  });
}

export async function syncContactsToServer({ userId, contacts, getToken }) {
  if (!API_BASE_URL || isGuestUserId(userId)) {
    return null;
  }

  return requestJson(`/api/contacts/${userId}`, {
    method: "PUT",
    body: JSON.stringify({ userId, contacts }),
    getToken,
  });
}

export function saveContacts(contacts, userId) {
  if (!isGuestUserId(userId)) {
    return contacts;
  }

  return writeStorage(userId, "contacts", contacts);
}

export function saveSettings(settings, userId) {
  return writeStorage(userId, "settings", settings);
}

export function saveAlerts(alerts, userId) {
  if (isGuestUserId(userId)) {
    writeStorage(userId, "alerts", alerts.map(sanitizePersistedAlert));
  }

  return alerts;
}

export function resolveAlert(alerts, alertId, userId) {
  const nextAlerts = alerts.map((alert) =>
    alert.id === alertId ? { ...alert, status: "Resolved" } : alert
  );

  return saveAlerts(nextAlerts, userId);
}
