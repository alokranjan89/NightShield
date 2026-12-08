function normalizeLocation(location) {
  if (!location) {
    return null;
  }

  const lat = location.lat ?? location.latitude;
  const lng = location.lng ?? location.longitude;

  if (typeof lat !== "number" || typeof lng !== "number") {
    return null;
  }

  return { lat, lng };
}

export function getAlertLocation(alert) {
  return normalizeLocation(alert?.location);
}

export function getAlertTitle(alert, isSender) {
  if (isSender) {
    return alert?.payload?.user?.name || "Your SOS";
  }

  return alert?.sender || "Nearby SOS";
}

export function getReceiverDetails(alert) {
  return {
    senderName: alert?.sender || "Unknown sender",
    source: alert?.source || "manual",
  };
}
