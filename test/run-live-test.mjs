import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runShopifyStoreIntel } from "../src/main.js";
import { isValidCleanEmail, normalizeStoreUrl, parsePrice } from "../src/extractor.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function main() {
  // 1. Unit sanity checks on URL, price, and email asset filters
  assert(normalizeStoreUrl("allbirds.com/collections/mens") === "https://allbirds.com", "URL normalization failed");
  assert(parsePrice("125.00") === 125, "parsePrice integer string failed");
  assert(parsePrice("$49.95") === 49.95, "parsePrice currency string failed");
  assert(parsePrice(null) === null, "parsePrice null failed");
  assert(isValidCleanEmail("support@brandstore.com") === true, "valid email rejected");
  assert(isValidCleanEmail("banner@2x.png") === false, ".png image asset falsely accepted as email");
  assert(isValidCleanEmail("icon@3x.webp") === false, ".webp asset falsely accepted as email");

  // 2. Live HTTP extraction test against 2 real public Shopify stores
  const liveStores = [
    "https://www.allbirds.com",
    "https://shop.hodinkee.com",
  ];

  const { summary, records } = await runShopifyStoreIntel({
    storeUrls: liveStores,
    maxProductsPerStore: 25,
    includeContactInfo: true,
    timeoutMs: 20000,
    concurrency: 2,
  });

  assert(records.length === 2, `Expected 2 store records, got ${records.length}`);

  for (const rec of records) {
    assert(typeof rec.storeUrl === "string" && rec.storeUrl.startsWith("https://"), "Invalid storeUrl");
    assert(rec.isShopify === true, `Expected isShopify=true for ${rec.storeUrl}`);
    assert(rec.httpStatus === 200, `Expected HTTP 200 for ${rec.storeUrl}, got ${rec.httpStatus} (error=${rec.error})`);
    assert(typeof rec.storeTitle === "string" && rec.storeTitle.length > 0, `Missing storeTitle for ${rec.storeUrl}`);
    assert(typeof rec.currency === "string" && /^[A-Z]{3}$/.test(rec.currency), `Invalid currency=${rec.currency} for ${rec.storeUrl}`);
    assert(rec.productCountFetched > 0 && rec.productCountFetched <= 25, `Invalid productCountFetched=${rec.productCountFetched} for ${rec.storeUrl}`);
    assert(typeof rec.minPrice === "number" && rec.minPrice >= 0, `Invalid minPrice for ${rec.storeUrl}`);
    assert(typeof rec.maxPrice === "number" && rec.maxPrice >= rec.minPrice, `Invalid maxPrice for ${rec.storeUrl}`);
    assert(typeof rec.avgPrice === "number" && rec.avgPrice >= rec.minPrice && rec.avgPrice <= rec.maxPrice, `Invalid avgPrice for ${rec.storeUrl}`);
    assert(rec.inStockCount + rec.outOfStockCount === rec.productCountFetched, `Stock count mismatch for ${rec.storeUrl}`);
    assert(Array.isArray(rec.vendors), "vendors must be array");
    assert(Array.isArray(rec.productTypes), "productTypes must be array");
    assert(Array.isArray(rec.emails), "emails must be array");
    assert(rec.socialLinks && typeof rec.socialLinks === "object", "socialLinks must be object");
    assert(Array.isArray(rec.products) && rec.products.length === rec.productCountFetched, "products array mismatch");

    // Verify every product contains all required schema fields
    for (const p of rec.products) {
      assert(p.id !== null && p.id !== undefined, `Product missing id on ${rec.storeUrl}`);
      assert(typeof p.title === "string" && p.title.length > 0, `Product missing title on ${rec.storeUrl}`);
      assert(typeof p.handle === "string" && p.handle.length > 0, `Product missing handle on ${rec.storeUrl}`);
      assert(typeof p.productUrl === "string" && p.productUrl.includes("/products/"), `Invalid productUrl on ${rec.storeUrl}`);
      assert("vendor" in p && "productType" in p && "price" in p && "compareAtPrice" in p, "Missing product fields");
      assert(typeof p.available === "boolean", "Product available must be boolean");
      assert(typeof p.variantsCount === "number" && p.variantsCount >= 0, "Invalid variantsCount");
      assert("imageUrl" in p && "publishedAt" in p, "Missing imageUrl/publishedAt");
    }
  }

  const outPath = path.join(root, "test_output.json");
  await fs.writeFile(
    outPath,
    JSON.stringify({ summary, items: records }, null, 2),
    "utf8",
  );

  console.log(`PASS: Live Shopify extraction verified on ${records.length} stores. Saved output to ${outPath}`);
  for (const rec of records) {
    console.log(
      ` - ${rec.storeUrl} | HTTP ${rec.httpStatus} | ${rec.responseTimeMs}ms | currency=${rec.currency} | products=${rec.productCountFetched} | price=[${rec.minPrice}..${rec.maxPrice}, avg=${rec.avgPrice}] | stock=${rec.inStockCount}in/${rec.outOfStockCount}out | vendors=${rec.vendors.length} | emails=${JSON.stringify(rec.emails)}`,
    );
  }
}

main().catch((err) => {
  console.error("LIVE TEST FAILED:", err);
  process.exit(1);
});
