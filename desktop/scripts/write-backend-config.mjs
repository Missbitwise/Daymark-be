import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mode = process.argv[2];
if (mode !== "--development" && mode !== "--production") {
  throw new Error("Specify either --development or --production when generating backend-config.json.");
}

let apiOrigin;
if (mode === "--development") {
  apiOrigin = "http://localhost:3000";
} else {
  const rawOrigin = process.env.PRODUCTIVITY_BACKEND_URL?.trim();
  if (!rawOrigin) {
    throw new Error("Set PRODUCTIVITY_BACKEND_URL to the deployed HTTPS backend origin before creating a production package.");
  }

  let url;
  try {
    url = new URL(rawOrigin);
  } catch {
    throw new Error("PRODUCTIVITY_BACKEND_URL must be a valid HTTPS URL.");
  }

  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("PRODUCTIVITY_BACKEND_URL must be an HTTPS origin without credentials, a path, query, or fragment.");
  }

  apiOrigin = url.origin;
}

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = path.join(desktopRoot, "dist");
await mkdir(outputDirectory, { recursive: true });
await writeFile(path.join(outputDirectory, "backend-config.json"), `${JSON.stringify({ apiOrigin }, null, 2)}\n`, "utf8");
console.log(`Wrote ${mode === "--production" ? "production" : "development"} backend origin to dist/backend-config.json`);
