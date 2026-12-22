/**
 * Loon 京东本地比价助手 (jd_price.js)
 *
 * 功能：
 * 1. 自动从京东商品详情接口 (wareBusiness) 提取 skuId、商品名称、当前价格
 * 2. 在 Loon 本地 ($persistentStore) 记录该商品的首次价、上次价、历史最低/最高价
 * 3. 下次再看该商品时自动对比涨跌并通过系统通知提醒
 * 4. 点击通知可直接打开慢慢买网页版查看全网历史价格曲线
 * 5. 纯本地运行，不上传数据，不修改京东响应内容，异常时安全放行
 */

const STORE_KEY = "jd_local_price_book_v1";
const DEBOUNCE_KEY = "jd_local_price_debounce_v1";

function parseArgs(raw) {
  const defaults = {
    notifyOnFirst: true,
    notifyUnchanged: true,
    minDiff: 0.01,
    debounceSeconds: 10,
    maxRecords: 200,
  };

  if (!raw) return defaults;

  if (typeof raw === "object") {
    return {
      notifyOnFirst: toBool(raw.notifyOnFirst, defaults.notifyOnFirst),
      notifyUnchanged: toBool(raw.notifyUnchanged, defaults.notifyUnchanged),
      minDiff: toNum(raw.minDiff, defaults.minDiff),
      debounceSeconds: toNum(raw.debounceSeconds, defaults.debounceSeconds),
      maxRecords: Math.max(20, Math.floor(toNum(raw.maxRecords, defaults.maxRecords))),
    };
  }

  if (typeof raw === "string") {
    const map = {};
    raw.split("&").forEach((pair) => {
      const idx = pair.indexOf("=");
      if (idx <= 0) return;
      const k = decodeURIComponent(pair.slice(0, idx).trim());
      const v = decodeURIComponent(pair.slice(idx + 1).trim());
      map[k] = v;
    });
    return {
      notifyOnFirst: toBool(map.notifyOnFirst, defaults.notifyOnFirst),
      notifyUnchanged: toBool(map.notifyUnchanged, defaults.notifyUnchanged),
      minDiff: toNum(map.minDiff, defaults.minDiff),
      debounceSeconds: toNum(map.debounceSeconds, defaults.debounceSeconds),
      maxRecords: Math.max(20, Math.floor(toNum(map.maxRecords, defaults.maxRecords))),
    };
  }

  return defaults;
}

function toBool(val, fallback) {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    const s = val.toLowerCase();
    if (s === "true" || s === "1") return true;
    if (s === "false" || s === "0") return false;
  }
  return fallback;
}

function toNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function toPrice(val) {
  if (val === null || val === undefined) return null;
  const cleaned = String(val).replace(/[¥￥,\s]/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 && n < 10000000 ? Number(n.toFixed(2)) : null;
}

function fmtPrice(n) {
  return Number(n).toFixed(2).replace(/\.00$/, "");
}

function fmtDate(ts) {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${m}-${day}`;
}

function safeDecode(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function shortTitle(title) {
  const s = String(title || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  return s.length > 26 ? `${s.slice(0, 26)}…` : s;
}

// 从请求 URL 或请求体中提取 skuId
function extractSkuFromRequest(reqUrl, reqBody) {
  const sources = [];
  if (typeof reqUrl === "string" && reqUrl) {
    sources.push(reqUrl, safeDecode(reqUrl));
  }
  if (typeof reqBody === "string" && reqBody) {
    sources.push(reqBody, safeDecode(reqBody));
  }

  const patterns = [
    /"(?:skuId|wareId)"\s*:\s*"?(\d{6,20})"?/i,
    /(?:^|[?&])(?:skuId|wareId)=(\d{6,20})(?:&|$)/i,
  ];

  for (const src of sources) {
    for (const re of patterns) {
      const m = src.match(re);
      if (m && m[1]) return m[1];
    }
  }
  return null;
}

// 兼容不同版本 wareBusiness JSON 结构，提取商品信息
function extractProductFromResponse(data, fallbackSku) {
  let skuId = fallbackSku || null;
  let name = "";
  let price = null;

  const floors = Array.isArray(data?.floors) ? data.floors : [];

  // 1) 优先从 floors 中常见的商详楼层读取
  for (const f of floors) {
    const d = f?.data;
    if (!d || typeof d !== "object") continue;

    if (!skuId && d?.wareInfo?.skuId) {
      const m = String(d.wareInfo.skuId).match(/^\d{6,20}$/);
      if (m) skuId = m[0];
    }
    if (!name) {
      const candidateName =
        d?.wareInfo?.name ||
        d?.wareInfo?.wname ||
        d?.shareInfo?.title ||
        d?.productInfo?.name;
      if (typeof candidateName === "string" && candidateName.trim()) {
        name = candidateName.trim();
      }
    }
    if (price === null) {
      const candidates = [
        d?.priceInfo?.jprice?.value,
        d?.priceInfo?.finalPrice?.value,
        d?.priceInfo?.p,
        d?.wareInfo?.price,
        d?.jdPrice?.p,
        d?.jprice?.value,
        d?.price?.p,
        d?.price?.value,
        d?.handPrice?.value,
        d?.finalPrice?.value,
      ];
      for (const c of candidates) {
        const p = toPrice(c);
        if (p !== null) {
          price = p;
          break;
        }
      }
    }
  }

  // 2) 顶层字段兜底
  if (!skuId && data?.wareInfo?.skuId) {
    const m = String(data.wareInfo.skuId).match(/^\d{6,20}$/);
    if (m) skuId = m[0];
  }
  if (!name) {
    name =
      data?.wareInfo?.name ||
      data?.shareInfo?.title ||
      data?.property?.wareName ||
      "";
  }
  if (price === null) {
    const topCandidates = [
      data?.priceInfo?.jprice?.value,
      data?.priceInfo?.p,
      data?.wareInfo?.price,
      data?.jdPrice?.p,
      data?.price?.p,
    ];
    for (const c of topCandidates) {
      const p = toPrice(c);
      if (p !== null) {
        price = p;
        break;
      }
    }
  }

  // 3) 有界递归兜底（深度 <= 7，避开优惠券/运费/门槛等易混淆字段）
  if (price === null || !skuId || !name) {
    const ignoreKeyRe = /coupon|discount|freight|postage|threshold|limit|quota|saved|reduce|minus|point|bean|score|time|date|count|num|stock|id$/i;
    const priceKeyRe = /^(?:finalPrice|jprice|jdPrice|handPrice|skuPrice|salePrice|realPrice|showPrice|discountPrice|pPrice|price)$/i;
    const seen = new Set();
    const walk = (node, depth, parentKey) => {
      if (!node || typeof node !== "object" || depth > 7 || seen.has(node)) return;
      if (price !== null && skuId && name) return;
      seen.add(node);

      if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 50); i++) {
          walk(node[i], depth + 1, parentKey);
        }
        return;
      }

      if (!skuId && (node.skuId || node.wareId)) {
        const m = String(node.skuId || node.wareId).match(/^\d{6,20}$/);
        if (m) skuId = m[0];
      }
      if (!name && typeof node.wname === "string" && node.wname.trim()) {
        name = node.wname.trim();
      }
      if (!name && node.wareInfo && typeof node.wareInfo.name === "string") {
        name = node.wareInfo.name.trim();
      }

      const keys = Object.keys(node);
      for (let i = 0; i < Math.min(keys.length, 50); i++) {
        const k = keys[i];
        const v = node[k];
        if (price === null && !ignoreKeyRe.test(parentKey || "") && priceKeyRe.test(k)) {
          if (v && typeof v === "object") {
            const p = toPrice(v.value ?? v.p ?? v.price ?? v.money ?? v.text);
            if (p !== null) price = p;
          } else {
            const p = toPrice(v);
            if (p !== null) price = p;
          }
        }
        if (v && typeof v === "object" && !ignoreKeyRe.test(k)) {
          walk(v, depth + 1, k);
        }
      }
    };
    walk(data, 0, "");
  }

  return {
    skuId,
    name: shortTitle(name),
    price,
  };
}

function readJsonStore(key, fallback) {
  try {
    const raw = $persistentStore.read(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStore(key, obj) {
  try {
    $persistentStore.write(JSON.stringify(obj), key);
  } catch (e) {
    console.log(`[jd_price] store write error: ${e}`);
  }
}

function pruneBook(book, maxRecords) {
  const keys = Object.keys(book);
  if (keys.length <= maxRecords) return book;

  keys.sort((a, b) => (book[a]?.lastAt || 0) - (book[b]?.lastAt || 0));
  const removeCount = keys.length - maxRecords;
  for (let i = 0; i < removeCount; i++) {
    delete book[keys[i]];
  }
  return book;
}

function shouldDebounce(skuId, price, debounceSeconds) {
  if (debounceSeconds <= 0) return false;
  const now = Date.now();
  const last = readJsonStore(DEBOUNCE_KEY, {});
  const sameItem = last.skuId === skuId && last.price === price;
  if (sameItem && now - (last.at || 0) < debounceSeconds * 1000) {
    return true;
  }
  writeJsonStore(DEBOUNCE_KEY, { skuId, price, at: now });
  return false;
}

function notifyDiagOnce(reason, data, skuId) {
  const now = Date.now();
  const diagKey = "jd_local_price_diag_at_v1";
  const lastAt = Number($persistentStore.read(diagKey) || 0);
  const topKeys = data && typeof data === "object" ? Object.keys(data).slice(0, 12).join(",") : "";
  console.log(`[jd_price] diag: ${reason} | sku=${skuId || "none"} | topKeys=${topKeys}`);
  if (now - lastAt < 10 * 60 * 1000) return;
  $persistentStore.write(String(now), diagKey);
  $notification.post(
    "京东比价 · 已触发但未识别到价格",
    `原因：${reason}${skuId ? `（SKU ${skuId}）` : ""}`,
    `请把 Loon 工具→脚本日志 里的 [jd_price] diag 那行发我，我马上帮你适配字段。\n顶层字段：${topKeys || "无"}`
  );
}

function buildHistoryUrl(skuId) {
  const jdUrl = `https://item.jd.com/${encodeURIComponent(skuId)}.html`;
  return `https://tool.manmanbuy.com/historyLowest.aspx?url=${encodeURIComponent(jdUrl)}`;
}

function main() {
  const args = parseArgs(typeof $argument !== "undefined" ? $argument : null);
  const reqUrl = $request?.url || "";
  const reqBody = typeof $request?.body === "string" ? $request.body : "";
  const respBody = typeof $response?.body === "string" ? $response.body : "";

  if (!respBody) {
    console.log(`[jd_price] empty response body for ${reqUrl.split("?")[0]}`);
    return;
  }

  let data;
  try {
    data = JSON.parse(respBody);
  } catch {
    console.log(`[jd_price] non-JSON response for ${reqUrl.split("?")[0]}`);
    return;
  }

  const fallbackSku = extractSkuFromRequest(reqUrl, reqBody);
  const { skuId, name, price } = extractProductFromResponse(data, fallbackSku);
  if (!skuId) {
    notifyDiagOnce("未找到 skuId", data, null);
    return;
  }

  // 若没解析到价格，不污染本地价格本；记录诊断日志并限频提醒
  if (price === null) {
    notifyDiagOnce("未找到价格字段", data, skuId);
    return;
  }

  if (shouldDebounce(skuId, price, args.debounceSeconds)) {
    return;
  }

  const now = Date.now();
  const book = readJsonStore(STORE_KEY, {});
  const prev = book[skuId];
  const openUrl = buildHistoryUrl(skuId);
  const displayName = name || prev?.name || `商品 ${skuId}`;

  if (!prev) {
    book[skuId] = {
      name: displayName,
      firstPrice: price,
      firstAt: now,
      lastPrice: price,
      lastAt: now,
      minPrice: price,
      minAt: now,
      maxPrice: price,
      maxAt: now,
      count: 1,
    };
    writeJsonStore(STORE_KEY, pruneBook(book, args.maxRecords));

    if (args.notifyOnFirst) {
      $notification.post(
        `京东比价 · 已记录 ¥${fmtPrice(price)}`,
        displayName,
        `首次看到该商品，已存入本地价格本。点此通知查看全网历史价格曲线。`,
        { openUrl }
      );
    }
    return;
  }

  const diff = Number((price - prev.lastPrice).toFixed(2));
  const isNewLow = price < prev.minPrice;
  const isNewHigh = price > prev.maxPrice;

  const updated = {
    name: name || prev.name || displayName,
    firstPrice: prev.firstPrice,
    firstAt: prev.firstAt,
    lastPrice: price,
    lastAt: now,
    minPrice: isNewLow ? price : prev.minPrice,
    minAt: isNewLow ? now : prev.minAt,
    maxPrice: isNewHigh ? price : prev.maxPrice,
    maxAt: isNewHigh ? now : prev.maxAt,
    count: (prev.count || 1) + 1,
  };
  book[skuId] = updated;
  writeJsonStore(STORE_KEY, pruneBook(book, args.maxRecords));

  const absDiff = Math.abs(diff);
  const rangeLine = `历史记录：低 ¥${fmtPrice(updated.minPrice)} (${fmtDate(updated.minAt)}) / 高 ¥${fmtPrice(updated.maxPrice)}`;

  if (absDiff >= args.minDiff) {
    if (diff < 0) {
      const badge = isNewLow ? " · 见过新低" : "";
      $notification.post(
        `京东比价 · 降了 ¥${fmtPrice(absDiff)}${badge}`,
        `${displayName}（现 ¥${fmtPrice(price)}）`,
        `上次(${fmtDate(prev.lastAt)}) ¥${fmtPrice(prev.lastPrice)}\n${rangeLine}\n点此查看全网历史价格曲线`,
        { openUrl }
      );
    } else {
      $notification.post(
        `京东比价 · 涨了 ¥${fmtPrice(absDiff)}`,
        `${displayName}（现 ¥${fmtPrice(price)}）`,
        `上次(${fmtDate(prev.lastAt)}) ¥${fmtPrice(prev.lastPrice)}\n${rangeLine}\n点此查看全网历史价格曲线`,
        { openUrl }
      );
    }
  } else if (args.notifyUnchanged) {
    $notification.post(
      `京东比价 · 价格未变 ¥${fmtPrice(price)}`,
      displayName,
      `已查看 ${updated.count} 次 | ${rangeLine}\n点此查看全网历史价格曲线`,
      { openUrl }
    );
  }
}

try {
  main();
} catch (err) {
  console.log(`[jd_price] error: ${err && err.message ? err.message : err}`);
} finally {
  $done({});
}
