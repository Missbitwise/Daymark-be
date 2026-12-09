export const PRODUCTION_BACKEND_ORIGIN = "https://daymark-be.onrender.com";
export const OWNER_EMAIL = "urmilarajapurkar953@gmail.com";

export function isOwnerEmail(email: string | null | undefined): boolean {
  return typeof email === "string" && email.trim().toLowerCase() === OWNER_EMAIL;
}

export function validateApiOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Enter a valid backend URL");
  }
  const localHost = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localHost)) {
    throw new Error("Use HTTPS for the backend URL (HTTP is allowed for localhost)");
  }
  if (!url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Enter a backend origin without credentials, a path, query, or fragment");
  }
  return url.origin;
}

export interface TargetResolution {
  apiOrigin: string;
  clearOwnerOrigin: boolean;
}

export function resolveTargetOriginForLogin(
  email: string,
  ownerApiOrigin: string | null,
  defaultOrigin: string,
): TargetResolution {
  if (!isOwnerEmail(email)) {
    return {
      apiOrigin: defaultOrigin,
      clearOwnerOrigin: ownerApiOrigin !== null,
    };
  }
  return {
    apiOrigin: ownerApiOrigin ?? defaultOrigin,
    clearOwnerOrigin: false,
  };
}

export interface RestoredTargetResolution extends TargetResolution {
  valid: boolean;
}

export function resolveTargetOriginForRestoredSession(
  userEmail: string,
  storedApiOrigin: string | undefined,
  ownerApiOrigin: string | null,
  defaultOrigin: string,
): RestoredTargetResolution {
  if (!isOwnerEmail(userEmail)) {
    return {
      valid: !storedApiOrigin || storedApiOrigin === defaultOrigin,
      apiOrigin: defaultOrigin,
      clearOwnerOrigin: ownerApiOrigin !== null,
    };
  }

  const targetOrigin = ownerApiOrigin ?? defaultOrigin;
  return {
    valid: !storedApiOrigin || storedApiOrigin === targetOrigin,
    apiOrigin: targetOrigin,
    clearOwnerOrigin: false,
  };
}
