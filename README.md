# Shopify Store & Product Catalog Intelligence Extractor (`vektor-shopify-store-intel`)

Ultra-fast, **browserless** Apify Actor for e-commerce competitive intelligence, catalog price benchmarking, inventory monitoring, and Shopify merchant lead enrichment. Built on native Node.js 20 `fetch` + `cheerio` — zero headless Chromium overhead, delivering store & product data at a fraction of browser-based scraper compute costs.

## Why Use This Actor?

- **100% Browserless Speed & Cost Efficiency:** Queries public Shopify `/products.json` endpoints with automatic pagination (`limit` up to 250/page) alongside lightweight storefront HTML parsing. Runs comfortably in 256 MB RAM.
- **Full Catalog Pricing & Inventory Analytics:** Automatically calculates `minPrice`, `maxPrice`, `avgPrice`, `inStockCount`, `outOfStockCount`, unique `vendors[]`, and `productTypes[]` for every store.
- **Rich Product-Level Records:** Extracts structured SKU/product arrays (`id`, `title`, `handle`, `productUrl`, `vendor`, `productType`, `price`, `compareAtPrice`, `available`, `variantsCount`, `imageUrl`, `publishedAt`).
- **Storefront Contact & Social Enrichment:** Extracts clean, asset-filtered business `emails[]` (with automatic contact-page fallback) and `socialLinks` (`instagram`, `facebook`, `twitter`, `tiktok`, `youtube`, `pinterest`, `linkedin`).
- **100% Live Data, Zero Mock Fallbacks:** Every field comes directly from live HTTP responses.

## Input Schema Example

```json
{
  "storeUrls": [
    "https://www.allbirds.com",
    "https://shop.hodinkee.com"
  ],
  "maxProductsPerStore": 50,
  "includeContactInfo": true,
  "timeoutMs": 15000,
  "concurrency": 3
}
```

### Input Parameters

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `storeUrls` | `string[]` | *(required, max 50)* | List of Shopify store URLs or bare domains to analyze. |
| `maxProductsPerStore` | `integer` | `50` | Maximum products to fetch per store via paginated `/products.json` (`1`–`1000`). |
| `includeContactInfo` | `boolean` | `true` | Extract storefront emails and social media profiles from HTML (+ contact page fallback). |
| `timeoutMs` | `integer` | `15000` | Per-request HTTP timeout in milliseconds (`1000`–`60000`). |
| `concurrency` | `integer` | `3` | Maximum stores processed concurrently (`1`–`10`). |

## Output Dataset Example

```json
{
  "storeUrl": "https://www.allbirds.com",
  "isShopify": true,
  "httpStatus": 200,
  "responseTimeMs": 740,
  "storeTitle": "Allbirds: Comfortable, Sustainable Shoes & Apparel",
  "currency": "USD",
  "productCountFetched": 25,
  "minPrice": 18,
  "maxPrice": 160,
  "avgPrice": 106.4,
  "inStockCount": 25,
  "outOfStockCount": 0,
  "vendors": ["Allbirds"],
  "productTypes": ["Footwear", "Socks"],
  "emails": ["help@allbirds.com"],
  "socialLinks": {
    "instagram": "https://www.instagram.com/allbirds",
    "facebook": "https://www.facebook.com/weareallbirds",
    "twitter": "https://twitter.com/allbirds",
    "tiktok": "https://www.tiktok.com/@allbirds",
    "youtube": "https://www.youtube.com/allbirds",
    "pinterest": "https://www.pinterest.com/weareallbirds",
    "linkedin": null
  },
  "products": [
    {
      "id": 8501234567890,
      "title": "Men's Wool Runner NZ Mid Waterproof",
      "handle": "mens-wool-runner-nz-mid-waterproof",
      "productUrl": "https://www.allbirds.com/products/mens-wool-runner-nz-mid-waterproof",
      "vendor": "Allbirds",
      "productType": "Footwear",
      "price": 150,
      "compareAtPrice": null,
      "available": true,
      "variantsCount": 9,
      "imageUrl": "https://cdn.shopify.com/s/files/1/...",
      "publishedAt": "2026-09-10T14:00:00-07:00"
    }
  ],
  "error": null,
  "extractedAt": "2026-11-27T16:15:00.000Z"
}
```

## Common Use Cases

1. **Competitor Price & Stock Monitoring:** Track price drops (`compareAtPrice` vs `price`), catalog launches (`publishedAt`), and stockouts across up to 50 competing Shopify DTC brands in seconds.
2. **E-Commerce Agency & SaaS Lead Generation:** Enrich lists of Shopify stores with verified catalog size, average order price point, brand vendors, contact emails, and social handles.
3. **Product & Dropshipping Research:** Identify fast-growing product categories (`productTypes`), variant counts, and pricing bands across public Shopify storefronts.

## Local Development & Verification

```bash
npm install
npm run validate:schemas
npm test
```

Run in standalone local mode with custom input:

```bash
node src/main.js --standalone --output test_output.json
```

## Pricing Model

Optimized for Apify Store **Pay-Per-Event (PPE)** (`store-extracted` event per processed store) with ultra-low compute unit consumption thanks to native HTTP + Cheerio architecture.

## License

MIT — Built by **VektorZero Labs**.
