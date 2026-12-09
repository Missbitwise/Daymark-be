import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_PRODUCTION_ORIGIN = "https://daymark-be.onrender.com";
const DEFAULT_DEVELOPMENT_ORIGIN = "http://localhost:3000";

const mode = process.argv[2];
if (mode !== "--development" && mode !== "--production") {
  throw new Error("Specify either --development or --production when generating backend-config.json.");
}

function parseOrigin(rawOrigin, envName, allowLocalHttp) {
  let url;
  try {
    url = new URL(rawOrigin);
  } catch {
    throw new Error(`${envName} must be a valid URL.`);
  }

  const localHost = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  const protocolOk = url.protocol === "https:" || (allowLocalHttp && url.protocol === "http:" && localHost);
  if (!protocolOk || !url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(
      allowLocalHttp
        ? `${envName} must be an HTTPS (or localhost HTTP) origin without credentials, a path, query, or fragment.`
        : `${envName} must be an HTTPS origin without credentials, a path, query, or fragment.`,
    );
  }

  return url.origin;
}

const config = mode === "--production"
  ? {
      apiOrigin: parseOrigin(
        process.env.PRODUCTIVITY_BACKEND_URL?.trim() || DEFAULT_PRODUCTION_ORIGIN,
        "PRODUCTIVITY_BACKEND_URL",
        false,
      ),
    }
  : {
      apiOrigin: DEFAULT_PRODUCTION_ORIGIN,
      developmentApiOrigin: parseOrigin(
        process.env.PRODUCTIVITY_DEV_BACKEND_URL?.trim() || DEFAULT_DEVELOPMENT_ORIGIN,
        "PRODUCTIVITY_DEV_BACKEND_URL",
        true,
      ),
    };

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = path.join(desktopRoot, "dist");
await mkdir(outputDirectory, { recursive: true });
await writeFile(path.join(outputDirectory, "backend-config.json"), `${JSON.stringify(config, null, 2)}\n`, "utf8");
console.log(`Wrote ${mode === "--production" ? "production" : "development"} backend configuration to dist/backend-config.json`);
