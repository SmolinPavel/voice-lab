import { PGlite } from "@electric-sql/pglite";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./app.ts";
import { migrate, type Db } from "./db.ts";

/** A fresh in-process Postgres with migrations applied: real SQL, no Docker. */
export async function freshDb(): Promise<Db> {
  const pg = new PGlite();
  const db: Db = {
    query: (sql, params) => pg.query(sql, params) as never,
    exec: (sql) => pg.exec(sql),
  };
  await migrate(db);
  return db;
}

export async function startApp(
  db: Db,
  log?: (line: string) => void,
): Promise<{ url: string; server: Server }> {
  const server = createServer(createApp(db, { allowedOrigins: ["http://localhost:5173"], log }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, server };
}
