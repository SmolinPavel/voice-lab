import { createServer } from "node:http";
import pg from "pg";
import { analyzeBatch, llmClassifier } from "./analysis.ts";
import { migrate, type Db } from "./db.ts";
import { createApp } from "./app.ts";

const env = process.env;
const pool = new pg.Pool({
  connectionString: env.DATABASE_URL ?? "postgres://voicelab:voicelab@localhost:5432/voicelab",
});
const db: Db = { query: (sql, params) => pool.query(sql, params) as never, exec: (sql) => pool.query(sql) };

const applied = await migrate(db);
if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);

const allowedOrigins = (env.ALLOWED_ORIGINS ?? "http://localhost:5173,http://localhost:4173,https://unimatch-hiring.github.io")
  .split(",")
  .map((s) => s.trim());
const port = Number(env.PORT ?? 8788);
createServer(createApp(db, { allowedOrigins, log: console.log })).listen(port, () => console.log(`server on :${port}`));

// Without a key the model is skipped and only keywords raise alerts.
const classify = env.VIBE_KEY
  ? llmClassifier({
      workerUrl: env.WORKER_URL ?? "https://voice-lab-token-minter.shupilkin.workers.dev",
      key: env.VIBE_KEY,
    })
  : null;
if (!classify) console.log("VIBE_KEY not set: analysis runs on keywords only");

let busy = false;
setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    while ((await analyzeBatch(db, classify, { log: console.log })) > 0) {}
  } catch (e) {
    console.error("analysis loop:", e);
  } finally {
    busy = false;
  }
}, Number(env.ANALYSIS_INTERVAL_MS ?? 3000));
