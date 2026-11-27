import * as cheerio from "cheerio";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const ASSET_EXTENSION_RE =
  /\.(?:png|jpe?g|gif|svg|webp|ico|bmp|tiff?|avif|woff2?|ttf|eot|otf|css|js|mjs|cjs|map|pdf|zip|mp4|webm|mp3|wav)$/i;

const BLOCKED_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "domain.com",
  "email.com",
  "yoursite.com",
  "yourdomain.com",
  "sentry.io",
  "sentry.wixpress.com",
  "wixpress.com",
  "shopify.com",
  "myshopify.com",
  "klaviyo.com",
  "w3.org",
  "schema.org",
]);

const EMAIL_RE = /\b[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{1,253}\.[a-zA-Z]{2,24}\b/g;

const SHOPIFY_PAGE_LIMIT = 250;

export function emptySocialLinks() {
  return {
    instagram: null,
    facebook: null,
    twitter: null,
    tiktok: null,
    youtube: null,
    pinterest: null,
    linkedin: null,
  };
}

/**
 * Normalize a store input string to its HTTPS origin URL (e.g. "https://www.allbirds.com").
 */
export function normalizeStoreUrl(raw) {
  if (typeof raw !== "string") return null;
  let trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (!["http:", "https:"].includes(parsed.protocol)) return null;
    if (!parsed.hostname || !parsed.hostname.includes(".")) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Filter out image/asset filenames and placeholder domains that look like emails.
 */
export function isValidCleanEmail(candidate) {
  if (typeof candidate !== "string") return false;
  const email = candidate.trim().toLowerCase().replace(/^[mailto:]+/i, "");
  if (email.length < 6 || email.length > 254) return false;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(email)) return false;
  if (ASSET_EXTENSION_RE.test(email)) return false;
  const [localPart, domain] = email.split("@");
  if (!localPart || !domain || domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) {
    return false;
  }
  if (BLOCKED_EMAIL_DOMAINS.has(domain)) return false;
  for (const blocked of BLOCKED_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) return false;
  }
  if (/^(?:noreply|no-reply|donotreply|placeholder|test|user|name|yourname|email)$/i.test(localPart)) {
    return false;
  }
  return true;
}

/**
 * Parse a Shopify price string into a finite non-negative number, or null.
 */
export function parsePrice(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number.parseFloat(String(raw).replace(/[^0-9.-]/g, ""));
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100) / 100;
}

async function fetchWithTimeout(url, { accept, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": DEFAULT_USER_AGENT,
        Accept: accept,
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
    const text = await resp.text();
    return {
      ok: resp.ok,
      status: resp.status,
      url: resp.url,
      headers: resp.headers,
      text,
    };
  } finally {
    clearTimeout(timer);
  }
}

function detectCurrencyFromHtml(html, $) {
  // 1. Shopify.currency = {"active":"USD","rate":"1.0"}
  const activeMatch = html.match(/Shopify\.currency\s*=\s*\{[^}]*?"active"\s*:\s*"([A-Z]{3})"/i);
  if (activeMatch) return activeMatch[1].toUpperCase();

  // 2. Meta tags
  const metaCurr =
    $('meta[property="og:price:currency"]').attr("content") ||
    $('meta[property="product:price:currency"]').attr("content") ||
    $('meta[itemprop="priceCurrency"]').attr("content");
  if (metaCurr && /^[A-Z]{3}$/i.test(metaCurr.trim())) {
    return metaCurr.trim().toUpperCase();
  }

  // 3. Inline JSON / JSON-LD currencyCode or priceCurrency
  const jsonCurrMatch = html.match(/"(?:currencyCode|priceCurrency|presentment_currency|currency)"\s*:\s*"([A-Z]{3})"/);
  if (jsonCurrMatch) return jsonCurrMatch[1].toUpperCase();

  return null;
}

function detectShopifyFromResponse(headers, html) {
  if (headers) {
    if (
      headers.get("x-shopid") ||
      headers.get("x-shopify-stage") ||
      headers.get("x-sorting-hat-shopid") ||
      (headers.get("powered-by") || "").toLowerCase().includes("shopify")
    ) {
      return true;
    }
  }
  if (typeof html === "string" && html.length > 0) {
    if (
      html.includes("cdn.shopify.com") ||
      html.includes("Shopify.theme") ||
      html.includes("Shopify.shop") ||
      html.includes("shopify-checkout-api-token")
    ) {
      return true;
    }
  }
  return false;
}

function extractEmailsFromHtml(html, $) {
  const found = new Set();

  // mailto: anchors first
  $('a[href^="mailto:"]').each((_, el) => {
    const href = $(el).attr("href") || "";
    const addr = href.replace(/^mailto:/i, "").split("?")[0].trim();
    if (isValidCleanEmail(addr)) found.add(addr.toLowerCase());
  });

  // Visible text (excluding script/style noise, preserving spaces across HTML tag boundaries)
  const clone = cheerio.load(html);
  clone("script, style, noscript, svg").remove();
  const visibleText = (clone.html() || "").replace(/<[^>]+>/g, " ");
  for (const m of visibleText.matchAll(EMAIL_RE)) {
    if (isValidCleanEmail(m[0])) found.add(m[0].toLowerCase());
  }

  return Array.from(found).sort();
}

function cleanSocialHref(href) {
  try {
    const u = new URL(href);
    if (!["http:", "https:"].includes(u.protocol)) return null;
    const host = u.hostname.toLowerCase();
    const p = u.pathname.toLowerCase();
    if (
      p.includes("/sharer") ||
      p.includes("/share") ||
      p.includes("/intent/") ||
      p.includes("/pin/create") ||
      p === "/" ||
      p === ""
    ) {
      return null;
    }
    if (host.includes("shopify.com") || p.includes("/shopify")) return null;
    // Strip tracking query params
    u.search = "";
    u.hash = "";
    return u.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function extractSocialLinks($, baseOrigin) {
  const links = emptySocialLinks();

  $("a[href]").each((_, el) => {
    const rawHref = ($(el).attr("href") || "").trim();
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:") || rawHref.startsWith("mailto:")) {
      return;
    }
    let resolved;
    try {
      resolved = new URL(rawHref, baseOrigin).toString();
    } catch {
      return;
    }
    const clean = cleanSocialHref(resolved);
    if (!clean) return;
    const host = new URL(clean).hostname.toLowerCase();

    if (!links.instagram && (host === "instagram.com" || host.endsWith(".instagram.com"))) {
      links.instagram = clean;
    } else if (!links.facebook && (host === "facebook.com" || host.endsWith(".facebook.com") || host === "fb.com")) {
      links.facebook = clean;
    } else if (
      !links.twitter &&
      (host === "twitter.com" || host.endsWith(".twitter.com") || host === "x.com" || host.endsWith(".x.com"))
    ) {
      links.twitter = clean;
    } else if (!links.tiktok && (host === "tiktok.com" || host.endsWith(".tiktok.com"))) {
      links.tiktok = clean;
    } else if (!links.youtube && (host === "youtube.com" || host.endsWith(".youtube.com"))) {
      links.youtube = clean;
    } else if (!links.pinterest && (host === "pinterest.com" || host.endsWith(".pinterest.com"))) {
      links.pinterest = clean;
    } else if (!links.linkedin && (host === "linkedin.com" || host.endsWith(".linkedin.com"))) {
      links.linkedin = clean;
    }
  });

  return links;
}

function findInternalContactUrls($, baseOrigin) {
  const candidates = new Set();
  const baseHost = new URL(baseOrigin).hostname.toLowerCase();

  $("a[href]").each((_, el) => {
    const rawHref = ($(el).attr("href") || "").trim();
    const label = $(el).text().trim().toLowerCase();
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:")) {
      return;
    }
    try {
      const u = new URL(rawHref, baseOrigin);
      if (u.hostname.toLowerCase() !== baseHost) return;
      const p = u.pathname.toLowerCase();
      if (
        /(?:^|\/)(?:pages\/)?(?:contact|contact-us|support|help|customer-service|about|about-us)(?:\/|$)/.test(p) ||
        /\bcontact\b/.test(label)
      ) {
        u.search = "";
        u.hash = "";
        candidates.add(u.toString());
      }
    } catch {
      // ignore invalid href
    }
  });

  return Array.from(candidates).slice(0, 2);
}

function normalizeShopifyProduct(rawProduct, origin) {
  const variants = Array.isArray(rawProduct.variants) ? rawProduct.variants : [];
  const handle = typeof rawProduct.handle === "string" ? rawProduct.handle.trim() : "";

  let price = null;
  let compareAtPrice = null;
  let available = false;

  if (variants.length > 0) {
    // Primary variant price, fallback to lowest valid variant price
    const firstPrice = parsePrice(variants[0]?.price);
    const validPrices = variants.map((v) => parsePrice(v?.price)).filter((n) => n !== null);
    price = firstPrice !== null ? firstPrice : validPrices.length > 0 ? Math.min(...validPrices) : null;

    const firstCompare = parsePrice(variants[0]?.compare_at_price);
    if (firstCompare !== null && firstCompare > 0) {
      compareAtPrice = firstCompare;
    } else {
      const anyCompare = variants
        .map((v) => parsePrice(v?.compare_at_price))
        .find((n) => n !== null && n > 0);
      compareAtPrice = anyCompare ?? null;
    }

    available = variants.some((v) => v?.available === true);
  }

  let imageUrl = null;
  if (Array.isArray(rawProduct.images) && rawProduct.images.length > 0 && rawProduct.images[0]?.src) {
    imageUrl = String(rawProduct.images[0].src);
  } else {
    const varImg = variants.find((v) => v?.featured_image?.src)?.featured_image?.src;
    if (varImg) imageUrl = String(varImg);
  }

  const vendor = typeof rawProduct.vendor === "string" && rawProduct.vendor.trim() ? rawProduct.vendor.trim() : null;
  const productType =
    typeof rawProduct.product_type === "string" && rawProduct.product_type.trim()
      ? rawProduct.product_type.trim()
      : null;

  return {
    id: rawProduct.id ?? null,
    title: typeof rawProduct.title === "string" ? rawProduct.title.trim() : "",
    handle,
    productUrl: handle ? `${origin}/products/${handle}` : origin,
    vendor,
    productType,
    price,
    compareAtPrice,
    available,
    variantsCount: variants.length,
    imageUrl,
    publishedAt: rawProduct.published_at || rawProduct.created_at || null,
  };
}

/**
 * Fetch up to maxProductsPerStore live products from Shopify's `/products.json` endpoint with pagination.
 */
async function fetchShopifyProducts(origin, maxProductsPerStore, timeoutMs) {
  const products = [];
  const seenIds = new Set();
  let page = 1;
  let httpStatus = null;
  let isShopifyCatalog = false;
  let lastError = null;
  let resolvedOrigin = origin;

  while (products.length < maxProductsPerStore) {
    const remaining = maxProductsPerStore - products.length;
    const limit = Math.min(SHOPIFY_PAGE_LIMIT, remaining);
    const endpoint = `${resolvedOrigin}/products.json?limit=${limit}&page=${page}`;

    let resp;
    try {
      resp = await fetchWithTimeout(endpoint, {
        accept: "application/json,text/plain;q=0.9,*/*;q=0.8",
        timeoutMs,
      });
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      break;
    }

    if (page === 1) {
      httpStatus = resp.status;
      try {
        resolvedOrigin = new URL(resp.url).origin;
      } catch {
        // keep original
      }
    }

    if (!resp.ok) {
      if (page === 1) {
        lastError = `Catalog endpoint returned HTTP ${resp.status}`;
      }
      break;
    }

    let parsed;
    try {
      parsed = JSON.parse(resp.text);
    } catch {
      if (page === 1) {
        lastError = "Catalog endpoint did not return valid JSON";
      }
      break;
    }

    if (!parsed || !Array.isArray(parsed.products)) {
      if (page === 1) {
        lastError = "JSON response missing Shopify products[] array";
      }
      break;
    }

    isShopifyCatalog = true;
    const batch = parsed.products;
    if (batch.length === 0) break;

    let addedThisPage = 0;
    for (const rawProd of batch) {
      if (products.length >= maxProductsPerStore) break;
      const key = rawProd?.id !== undefined && rawProd?.id !== null ? String(rawProd.id) : `${rawProd?.handle}-${products.length}`;
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      products.push(normalizeShopifyProduct(rawProd, resolvedOrigin));
      addedThisPage++;
    }

    // Stop pagination if fewer than requested items came back or server repeated the same page
    if (batch.length < limit || addedThisPage === 0) break;
    page++;
  }

  return {
    products,
    httpStatus,
    isShopifyCatalog,
    resolvedOrigin,
    error: isShopifyCatalog ? null : lastError,
  };
}

/**
 * Extract full Shopify store & product catalog intelligence for a single store URL.
 */
export async function extractShopifyStoreIntel(rawStoreUrl, options = {}) {
  const startedMs = Date.now();
  const maxProductsPerStore = Math.max(1, Math.min(1000, Number(options.maxProductsPerStore) || 50));
  const includeContactInfo = options.includeContactInfo !== false;
  const timeoutMs = Math.max(1000, Math.min(60000, Number(options.timeoutMs) || 15000));

  const origin = normalizeStoreUrl(rawStoreUrl);
  if (!origin) {
    return {
      storeUrl: String(rawStoreUrl ?? ""),
      isShopify: false,
      httpStatus: null,
      responseTimeMs: Date.now() - startedMs,
      storeTitle: null,
      currency: null,
      productCountFetched: 0,
      minPrice: null,
      maxPrice: null,
      avgPrice: null,
      inStockCount: 0,
      outOfStockCount: 0,
      vendors: [],
      productTypes: [],
      emails: [],
      socialLinks: emptySocialLinks(),
      products: [],
      error: "Invalid store URL",
      extractedAt: new Date().toISOString(),
    };
  }

  // Run catalog fetch + homepage HTML fetch concurrently for maximum speed
  const [catalogResult, homeResult] = await Promise.all([
    fetchShopifyProducts(origin, maxProductsPerStore, timeoutMs),
    fetchWithTimeout(origin, {
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      timeoutMs,
    }).catch((err) => ({
      ok: false,
      status: null,
      url: origin,
      headers: null,
      text: "",
      error: err instanceof Error ? err.message : String(err),
    })),
  ]);

  const finalStoreUrl = catalogResult.resolvedOrigin || origin;
  const homeHtml = homeResult?.text || "";
  const $home = homeHtml ? cheerio.load(homeHtml) : null;

  const isShopifyHtml = detectShopifyFromResponse(homeResult?.headers, homeHtml);
  const isShopify = catalogResult.isShopifyCatalog || isShopifyHtml;
  const httpStatus = catalogResult.httpStatus ?? homeResult?.status ?? null;

  let storeTitle = null;
  let currency = null;
  let emails = [];
  let socialLinks = emptySocialLinks();

  if ($home) {
    const rawTitle =
      $home("title").first().text().trim() ||
      $home('meta[property="og:site_name"]').attr("content")?.trim() ||
      $home('meta[property="og:title"]').attr("content")?.trim() ||
      null;
    storeTitle = rawTitle ? rawTitle.replace(/\s+/g, " ").trim() : null;
    currency = detectCurrencyFromHtml(homeHtml, $home);

    if (includeContactInfo) {
      emails = extractEmailsFromHtml(homeHtml, $home);
      socialLinks = extractSocialLinks($home, finalStoreUrl);

      // Polite contact-page fallback when homepage has no email
      if (emails.length === 0) {
        const contactUrls = findInternalContactUrls($home, finalStoreUrl);
        for (const cUrl of contactUrls) {
          try {
            const cResp = await fetchWithTimeout(cUrl, {
              accept: "text/html,application/xhtml+xml,*/*;q=0.8",
              timeoutMs: Math.min(timeoutMs, 10000),
            });
            if (cResp.ok && cResp.text) {
              const $c = cheerio.load(cResp.text);
              const foundEmails = extractEmailsFromHtml(cResp.text, $c);
              if (foundEmails.length > 0) {
                emails = Array.from(new Set([...emails, ...foundEmails])).sort();
              }
              const extraSocial = extractSocialLinks($c, finalStoreUrl);
              for (const k of Object.keys(socialLinks)) {
                if (!socialLinks[k] && extraSocial[k]) {
                  socialLinks[k] = extraSocial[k];
                }
              }
              if (emails.length > 0) break;
            }
          } catch {
            // ignore contact fallback failure
          }
        }
      }
    }
  }

  // Fallback currency check via lightweight Shopify `/cart.js` if still missing
  if (!currency && isShopify) {
    try {
      const cartResp = await fetchWithTimeout(`${finalStoreUrl}/cart.js`, {
        accept: "application/json",
        timeoutMs: Math.min(timeoutMs, 8000),
      });
      if (cartResp.ok) {
        const cartData = JSON.parse(cartResp.text);
        if (typeof cartData?.currency === "string" && /^[A-Z]{3}$/i.test(cartData.currency.trim())) {
          currency = cartData.currency.trim().toUpperCase();
        }
      }
    } catch {
      // optional fallback
    }
  }

  const products = catalogResult.products;
  const numericPrices = products.map((p) => p.price).filter((p) => typeof p === "number" && Number.isFinite(p));
  const minPrice = numericPrices.length > 0 ? Math.min(...numericPrices) : null;
  const maxPrice = numericPrices.length > 0 ? Math.max(...numericPrices) : null;
  const avgPrice =
    numericPrices.length > 0
      ? Math.round((numericPrices.reduce((sum, n) => sum + n, 0) / numericPrices.length) * 100) / 100
      : null;

  const inStockCount = products.filter((p) => p.available === true).length;
  const outOfStockCount = products.length - inStockCount;

  const vendors = Array.from(new Set(products.map((p) => p.vendor).filter(Boolean))).sort();
  const productTypes = Array.from(new Set(products.map((p) => p.productType).filter(Boolean))).sort();

  const error =
    catalogResult.error && !catalogResult.isShopifyCatalog
      ? catalogResult.error
      : homeResult?.error && !catalogResult.isShopifyCatalog
        ? homeResult.error
        : null;

  return {
    storeUrl: finalStoreUrl,
    isShopify,
    httpStatus,
    responseTimeMs: Date.now() - startedMs,
    storeTitle,
    currency,
    productCountFetched: products.length,
    minPrice,
    maxPrice,
    avgPrice,
    inStockCount,
    outOfStockCount,
    vendors,
    productTypes,
    emails,
    socialLinks,
    products,
    error,
    extractedAt: new Date().toISOString(),
  };
}
