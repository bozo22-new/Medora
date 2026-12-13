import { fileURLToPath } from "node:url";
import { env } from "./env.js";
import { openDatabase } from "./database.js";
import { createApiApp } from "./app.js";

const db = openDatabase(env.DATABASE_PATH);
const manifestPath = fileURLToPath(
  new URL(
    "../../../data/synthetic/prescription-intelligence/manifest.json",
    import.meta.url,
  ),
);
const app = createApiApp(env, { manifestPath });
const server = app.listen(env.API_PORT, env.API_HOST, () =>
  console.log(`MEDORA API listening on http://${env.API_HOST}:${env.API_PORT}`),
);
function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
