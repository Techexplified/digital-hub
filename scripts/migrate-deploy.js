import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

function loadLocalEnv() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;

  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || process.env[match[1]] !== undefined) continue;

    const value = match[2].trim();
    process.env[match[1]] = value.replace(/^("|')(.*)\1$/, "$2");
  }
}

loadLocalEnv();

const pooledUrl = process.env.DATABASE_URL;
if (!pooledUrl) {
  console.error("DATABASE_URL is required to run Prisma migrations.");
  process.exit(1);
}

let migrationUrl = process.env.DIRECT_URL || process.env.DATABASE_URL_UNPOOLED || pooledUrl;
try {
  const parsed = new URL(migrationUrl);
  if (!process.env.DIRECT_URL && !process.env.DATABASE_URL_UNPOOLED) {
    parsed.hostname = parsed.hostname.replace("-pooler.", ".");
    migrationUrl = parsed.toString();
  }
} catch {
  console.error("DATABASE_URL is not a valid PostgreSQL URL.");
  process.exit(1);
}

const prismaCli = path.resolve("node_modules", "prisma", "build", "index.js");
const result = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
  env: { ...process.env, DATABASE_URL: migrationUrl },
  stdio: "inherit",
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);
