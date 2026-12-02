import fs from "node:fs";
import path from "node:path";
import { TRUSTED_SOURCES } from "../config/sources";
import { fetchUrlsWithCache } from "../lib/tinyfish";

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;

  const content = fs.readFileSync(envPath, "utf-8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

async function main() {
  loadEnvLocal();

  if (!process.env.TINYFISH_API_KEY?.trim()) {
    console.error("Missing TINYFISH_API_KEY in .env.local or environment.");
    process.exit(1);
  }

  console.log(`Testing ${TRUSTED_SOURCES.length} trusted sources with TinyFish Fetch...\n`);
  const urls = TRUSTED_SOURCES.map((s) => s.url);
  const fetched = await fetchUrlsWithCache(urls);

  const rows = TRUSTED_SOURCES.map((src) => {
    const page = fetched.get(src.url);
    const chars = page?.text.length ?? 0;
    const status = page?.status ?? "failed";
    const preview = (page?.text ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);

    return {
      Name: src.name,
      Status: status,
      Chars: chars,
      Preview: preview || "(empty)",
    };
  });

  console.table(rows);

  const okCount = rows.filter((r) => r.Status === "ok").length;
  const thinCount = rows.filter((r) => r.Status === "thin").length;
  const failedCount = rows.filter((r) => r.Status === "failed").length;
  console.log(
    `\nSummary: ${okCount} ok, ${thinCount} thin, ${failedCount} failed (out of ${rows.length} sources).`
  );
}

main().catch((err) => {
  console.error("test:sources failed:", err);
  process.exit(1);
});
