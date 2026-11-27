import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractShopifyStoreIntel, normalizeStoreUrl } from "./extractor.js";

export const MAX_STORES_PER_RUN = 50;

const DEFAULT_PREFILL_STORES = [
  "https://www.allbirds.com",
  "https://shop.hodinkee.com",
];

/**
 * Bounded concurrency async mapper.
 */
async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    () => runWorker(),
  );
  await Promise.all(workers);
  return results;
}

/**
 * Core actor pipeline. Runs identically on Apify Cloud or standalone Node.js.
 */
export async function runShopifyStoreIntel(rawInput = {}, hooks = {}) {
  const log = hooks.log ?? console;
  const onRecord = hooks.onRecord ?? (async () => {});

  const input = rawInput && typeof rawInput === "object" ? rawInput : {};
  const maxProductsPerStore = Math.max(
    1,
    Math.min(1000, Number.parseInt(String(input.maxProductsPerStore ?? 50), 10) || 50),
  );
  const includeContactInfo = input.includeContactInfo !== false;
  const timeoutMs = Math.max(
    1000,
    Math.min(60000, Number.parseInt(String(input.timeoutMs ?? 15000), 10) || 15000),
  );
  const concurrency = Math.max(
    1,
    Math.min(10, Number.parseInt(String(input.concurrency ?? 3), 10) || 3),
  );

  const rawUrls = Array.isArray(input.storeUrls) ? input.storeUrls : [];
  const queue = [];
  const seenNormalized = new Set();

  const enqueue = (item) => {
    if (queue.length >= MAX_STORES_PER_RUN) return;
    const normalized = normalizeStoreUrl(item);
    if (normalized) {
      const dedupeKey = normalized.toLowerCase();
      if (seenNormalized.has(dedupeKey)) return;
      seenNormalized.add(dedupeKey);
      queue.push(normalized);
    } else if (typeof item === "string" && item.trim()) {
      queue.push(item.trim());
    }
  };

  for (const item of rawUrls) {
    enqueue(item);
  }

  if (queue.length === 0) {
    log.info(
      "[ShopifyStoreIntel] No storeUrls provided in input; falling back to default live Shopify stores.",
    );
    for (const defUrl of DEFAULT_PREFILL_STORES) {
      enqueue(defUrl);
    }
  }

  log.info(
    `[ShopifyStoreIntel] Extracting ${queue.length} Shopify store(s) (maxProductsPerStore=${maxProductsPerStore}, includeContactInfo=${includeContactInfo}, timeoutMs=${timeoutMs}, concurrency=${concurrency})...`,
  );

  const startedAt = new Date().toISOString();
  const records = await mapWithConcurrency(queue, concurrency, async (storeUrl) => {
    const record = await extractShopifyStoreIntel(storeUrl, {
      maxProductsPerStore,
      includeContactInfo,
      timeoutMs,
    });
    await onRecord(record);
    return record;
  });

  const finishedAt = new Date().toISOString();
  const shopifyVerified = records.filter((r) => r.isShopify && r.httpStatus === 200).length;
  const totalProductsFetched = records.reduce((acc, r) => acc + (r.productCountFetched || 0), 0);
  const totalEmailsFound = records.reduce((acc, r) => acc + (r.emails?.length || 0), 0);

  const summary = {
    actor: "vektor-shopify-store-intel",
    startedAt,
    finishedAt,
    totalStores: records.length,
    shopifyVerified,
    failed: records.length - shopifyVerified,
    totalProductsFetched,
    totalEmailsFound,
    maxProductsPerStore,
    includeContactInfo,
    timeoutMs,
  };

  return { summary, records };
}

function parseCliArgs(argv) {
  const args = { inputPath: null, outputPath: null, standalone: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--input" && argv[i + 1]) {
      args.inputPath = argv[++i];
    } else if (token === "--output" && argv[i + 1]) {
      args.outputPath = argv[++i];
    } else if (token === "--standalone") {
      args.standalone = true;
    }
  }
  return args;
}

async function tryLoadApifySdk() {
  try {
    const mod = await import("apify");
    if (!mod.Actor) return null;
    return {
      Actor: mod.Actor,
      log: mod.log ?? console,
    };
  } catch {
    return null;
  }
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const sdk = cli.standalone ? null : await tryLoadApifySdk();

  if (sdk) {
    const { Actor, log } = sdk;
    await Actor.init();
    try {
      let input = await Actor.getInput();
      if (!input && cli.inputPath) {
        const raw = await fs.readFile(path.resolve(cli.inputPath), "utf8");
        input = JSON.parse(raw);
      } else if (!input && process.env.LOCAL_INPUT_JSON) {
        input = JSON.parse(process.env.LOCAL_INPUT_JSON);
      }

      const { summary, records } = await runShopifyStoreIntel(input ?? {}, {
        log,
        onRecord: async (record) => {
          await Actor.pushData(record);
          // Apify Store Pay-Per-Event (PPE) hook
          if (typeof Actor.charge === "function" && Actor.isAtHome()) {
            try {
              await Actor.charge({ eventName: "store-extracted", count: 1 });
            } catch (chargeErr) {
              log.debug(
                `PPE charge skipped: ${chargeErr instanceof Error ? chargeErr.message : String(chargeErr)}`,
              );
            }
          }
        },
      });

      await Actor.setValue("OUTPUT", summary);

      const outputPath = cli.outputPath ?? process.env.LOCAL_OUTPUT_PATH;
      if (outputPath) {
        await fs.writeFile(
          path.resolve(outputPath),
          JSON.stringify({ summary, items: records }, null, 2),
          "utf8",
        );
      }

      log.info(
        `[ShopifyStoreIntel] Finished ${summary.totalStores} store(s): verified=${summary.shopifyVerified}, products=${summary.totalProductsFetched}, emails=${summary.totalEmailsFound}.`,
      );
      await Actor.exit();
    } catch (err) {
      log.error(
        `[ShopifyStoreIntel] Fatal error: ${err instanceof Error ? err.message : String(err)}`,
      );
      await Actor.fail(err instanceof Error ? err.message : String(err));
    }
    return;
  }

  // Standalone local fallback when --standalone is passed or SDK is absent
  let input = {};
  if (cli.inputPath) {
    const raw = await fs.readFile(path.resolve(cli.inputPath), "utf8");
    input = JSON.parse(raw);
  } else if (process.env.LOCAL_INPUT_JSON) {
    input = JSON.parse(process.env.LOCAL_INPUT_JSON);
  }

  const { summary, records } = await runShopifyStoreIntel(input, { log: console });
  const payload = { summary, items: records };

  const outputPath = cli.outputPath ?? process.env.LOCAL_OUTPUT_PATH;
  if (outputPath) {
    await fs.writeFile(
      path.resolve(outputPath),
      JSON.stringify(payload, null, 2),
      "utf8",
    );
    console.log(`[ShopifyStoreIntel] Wrote ${records.length} store record(s) to ${outputPath}`);
  } else {
    console.log(JSON.stringify(payload, null, 2));
  }
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isDirectExecution) {
  main().catch((err) => {
    console.error("[ShopifyStoreIntel] Unhandled error:", err);
    process.exit(1);
  });
}
