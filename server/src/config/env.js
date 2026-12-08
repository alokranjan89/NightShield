import dotenv from "dotenv";
import { existsSync, readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const envPath = path.resolve(__dirname, "../../.env");

dotenv.config({ path: envPath });

// Prefer a server-specific key, then reuse the Vite key for local development.
if (!process.env.CLERK_PUBLISHABLE_KEY) {
  let publishableKey = process.env.VITE_CLERK_PUBLISHABLE_KEY;
  const clientEnvPath = path.resolve(__dirname, "../../../client/.env");

  if (!publishableKey && existsSync(clientEnvPath)) {
    publishableKey = dotenv.parse(readFileSync(clientEnvPath)).VITE_CLERK_PUBLISHABLE_KEY;
  }

  if (publishableKey) {
    process.env.CLERK_PUBLISHABLE_KEY = publishableKey;
  }
}
