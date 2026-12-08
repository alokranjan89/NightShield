function normalizeConfiguredOrigin(origin) {
  let parsedOrigin;

  try {
    parsedOrigin = new URL(origin);
  } catch {
    throw new Error("CORS origins must be valid HTTP or HTTPS origins.");
  }

  if (
    !["http:", "https:"].includes(parsedOrigin.protocol) ||
    parsedOrigin.origin !== origin
  ) {
    throw new Error("CORS origins must not include paths, wildcards, or non-HTTP protocols.");
  }

  return parsedOrigin.origin;
}

export function buildAllowedOrigins(env = process.env) {
  const configuredOrigins = [
    ...(env.CORS_ORIGIN || "").split(","),
    ...(env.CLIENT_URL || "").split(","),
  ]
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map(normalizeConfiguredOrigin);

  return [...new Set(configuredOrigins)];
}

export function isAllowedOrigin(origin, allowedOrigins) {
  return typeof origin === "string" && allowedOrigins.includes(origin);
}

export function createOriginValidator(allowedOrigins) {
  return (origin, callback) => {
    if (origin === undefined) {
      return callback(null, false);
    }

    if (isAllowedOrigin(origin, allowedOrigins)) {
      return callback(null, true);
    }

    return callback(new Error("CORS origin not allowed"));
  };
}