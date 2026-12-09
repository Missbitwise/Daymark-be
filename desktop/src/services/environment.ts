import type { DesktopEnvironment } from "../shared.js";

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

export function resolveDevelopmentOrigin(
  configuredDevOrigin: string | null,
  ownerDevOrigin: string | null,
): string | null {
  return ownerDevOrigin ?? configuredDevOrigin ?? null;
}

export interface TargetResolution {
  environment: DesktopEnvironment;
  apiOrigin: string;
  resetOwnerEnvironment: boolean;
}

export function resolveTargetForLogin(
  email: string,
  ownerEnvironment: DesktopEnvironment,
  productionOrigin: string,
  developmentOrigin: string | null,
): TargetResolution {
  if (!isOwnerEmail(email)) {
    return {
      environment: "production",
      apiOrigin: productionOrigin,
      resetOwnerEnvironment: ownerEnvironment !== "production",
    };
  }
  if (ownerEnvironment === "development") {
    if (!developmentOrigin) {
      throw new Error("Configure a development backend URL before signing in to Development");
    }
    return {
      environment: "development",
      apiOrigin: developmentOrigin,
      resetOwnerEnvironment: false,
    };
  }
  return {
    environment: "production",
    apiOrigin: productionOrigin,
    resetOwnerEnvironment: false,
  };
}

export interface RestoredTargetResolution extends TargetResolution {
  valid: boolean;
}

export function resolveTargetForRestoredSession(
  userEmail: string,
  storedApiOrigin: string | undefined,
  ownerEnvironment: DesktopEnvironment,
  productionOrigin: string,
  developmentOrigin: string | null,
): RestoredTargetResolution {
  if (!isOwnerEmail(userEmail)) {
    return {
      valid: !storedApiOrigin || storedApiOrigin === productionOrigin,
      environment: "production",
      apiOrigin: productionOrigin,
      resetOwnerEnvironment: ownerEnvironment !== "production",
    };
  }

  const environment: DesktopEnvironment = ownerEnvironment === "development" && developmentOrigin
    ? "development"
    : "production";
  const apiOrigin = environment === "development" ? developmentOrigin! : productionOrigin;
  return {
    valid: !storedApiOrigin || storedApiOrigin === apiOrigin,
    environment,
    apiOrigin,
    resetOwnerEnvironment: environment !== ownerEnvironment,
  };
}
