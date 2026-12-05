import { useLoaderData, useNavigate, useRouteError, useSearchParams } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { buildAppUrl } from "../utils/embedded-navigation";
import styles from "../components/app.analytics.module.css";

const RANGES = {
  "7d": { label: "7 days", days: 7 },
  "30d": { label: "30 days", days: 30 },
  "1y": { label: "This year", days: 365 },
};

const dateKey = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const monthKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;

const startOfDay = (date) => {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
};

const shiftDays = (date, days) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

const shiftMonths = (date, months) => {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months, 1);
  next.setHours(0, 0, 0, 0);
  return next;
};

const money = (value) => parseFloat(String(value || 0)) || 0;

const getTokenMetrics = (tokens) => {
  const orders = new Set();
  const unopenedBuyers = new Set();
  let revenue = 0;

  for (const token of tokens) {
    if (token.orderId) orders.add(token.orderId);
    revenue += money(token.saleAmount);
    if (token.downloadCount === 0) {
      unopenedBuyers.add(token.customerEmail || token.orderId || `token-${token.id}`);
    }
  }

  return {
    orders: orders.size,
    revenue,
    unopened: unopenedBuyers.size,
  };
};

const rangeOptions = Object.keys(RANGES);

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const selectedRange = rangeOptions.includes(url.searchParams.get("range"))
    ? url.searchParams.get("range")
    : "30d";
  const { days } = RANGES[selectedRange];
  const now = new Date();
  const currentStart = startOfDay(shiftDays(now, -(days - 1)));
  const previousStart = startOfDay(shiftDays(currentStart, -days));
  const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const shop = session.shop;

  const [tokens, previousTokens, logs, previousLogs, assets, monthlyTokens, monthlyDownloads] = await Promise.all([
    prisma.downloadToken.findMany({
      where: {
        createdAt: { gte: currentStart },
        OR: [{ asset: { shop } }, { group: { shop } }],
      },
      select: {
        id: true,
        orderId: true,
        customerEmail: true,
        saleAmount: true,
        currency: true,
        downloadCount: true,
        createdAt: true,
      },
    }),
    prisma.downloadToken.findMany({
      where: {
        createdAt: { gte: previousStart, lt: currentStart },
        OR: [{ asset: { shop } }, { group: { shop } }],
      },
      select: {
        id: true,
        orderId: true,
        customerEmail: true,
        saleAmount: true,
        currency: true,
        downloadCount: true,
      },
    }),
    prisma.downloadLog.findMany({
      where: { shop, downloadedAt: { gte: currentStart } },
      select: { assetId: true, downloadedAt: true },
    }),
    prisma.downloadLog.count({
      where: { shop, downloadedAt: { gte: previousStart, lt: currentStart } },
    }),
    prisma.asset.findMany({
      where: { shop },
      select: { id: true, name: true, linkName: true, type: true, size: true },
    }),
    prisma.downloadToken.findMany({
      where: {
        createdAt: { gte: currentMonthStart, lt: nextMonthStart },
        OR: [{ asset: { shop } }, { group: { shop } }],
      },
      select: { id: true, orderId: true, customerEmail: true, saleAmount: true, downloadCount: true },
    }),
    prisma.downloadLog.count({
      where: { shop, downloadedAt: { gte: currentMonthStart, lt: nextMonthStart } },
    }),
  ]);

  const currentMetrics = getTokenMetrics(tokens);
  const previousMetrics = getTokenMetrics(previousTokens);
  const downloads = logs.length;

  const logCountByAsset = new Map();
  for (const log of logs) {
    if (log.assetId) logCountByAsset.set(log.assetId, (logCountByAsset.get(log.assetId) || 0) + 1);
  }

  const topAssets = assets
    .map((asset) => ({
      ...asset,
      downloads: logCountByAsset.get(asset.id) || 0,
    }))
    .sort((a, b) => b.downloads - a.downloads || a.name?.localeCompare(b.name || ""))
    .slice(0, 3)
    .map((asset) => ({
      id: asset.id,
      name: asset.name || asset.linkName || "Untitled asset",
      type: asset.type || "file",
      downloads: asset.downloads,
    }));

  const bucketMap = new Map();
  const bucketCount = selectedRange === "1y" ? 12 : days;
  for (let index = 0; index < bucketCount; index += 1) {
    const date =
      selectedRange === "1y"
        ? shiftMonths(now, -(bucketCount - 1 - index))
        : shiftDays(currentStart, index);
    const key = selectedRange === "1y" ? monthKey(date) : dateKey(date);
    bucketMap.set(key, { key, date, orders: new Set() });
  }

  for (const token of tokens) {
    if (!token.createdAt || !token.orderId) continue;
    const key = selectedRange === "1y" ? monthKey(token.createdAt) : dateKey(token.createdAt);
    bucketMap.get(key)?.orders.add(token.orderId);
  }

  return {
    selectedRange,
    rangeLabel: RANGES[selectedRange].label,
    currencyCode: tokens.find((token) => token.currency)?.currency || "USD",
    metrics: {
      orders: currentMetrics.orders,
      revenue: currentMetrics.revenue,
      downloads,
      unopened: currentMetrics.unopened,
      orderDelta: currentMetrics.orders - previousMetrics.orders,
      revenueDelta: currentMetrics.revenue - previousMetrics.revenue,
      downloadDelta: downloads - previousLogs,
    },
    chart: Array.from(bucketMap.values()).map((bucket) => ({
      label:
        selectedRange === "1y"
          ? bucket.date.toLocaleDateString(undefined, { month: "short" })
          : bucket.date.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      orders: bucket.orders.size,
    })),
    topAssets,
    usage: {
      assets: assets.length,
      storageBytes: assets.reduce((total, asset) => total + (asset.size || 0), 0),
      orders: getTokenMetrics(monthlyTokens).orders,
      downloads: monthlyDownloads,
      resetOn: nextMonthStart.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    },
  };
};

const formatStorage = (bytes) => {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${parseFloat((bytes / 1024 ** exponent).toFixed(1))} ${units[exponent]}`;
};

const assetBadge = (type, name) => {
  if (type === "link") return "LINK";
  const extension = (name || "").split(".").pop()?.toUpperCase();
  return extension && extension !== name?.toUpperCase() ? extension.slice(0, 4) : "FILE";
};

const deltaText = (value, kind = "number") => {
  if (value === 0) return "No change";
  const prefix = value > 0 ? "+" : "";
  if (kind === "currency") return `${prefix}${Math.round(value)}`;
  return `${prefix}${value}`;
};

export default function Analytics() {
  const { selectedRange, rangeLabel, currencyCode, metrics, chart, topAssets, usage } = useLoaderData();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const maxOrders = Math.max(...chart.map((point) => point.orders), 1);

  const formatCurrency = (amount) =>
    new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currencyCode,
      maximumFractionDigits: 0,
    }).format(amount);

  return (
    <div className={styles.page}>
      <main className={styles.main}>
        <header className={styles.header}>
          <div className={styles.titleGroup}>
            <button
              type="button"
              className={styles.backButton}
              onClick={() => navigate(buildAppUrl("/app/dashboard", searchParams))}
              aria-label="Back to dashboard"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
            <h1>Analytics</h1>
          </div>
          <div className={styles.rangeTabs} aria-label="Analytics period">
            {Object.entries(RANGES).map(([key, option]) => (
              <button
                key={key}
                type="button"
                className={key === selectedRange ? styles.activeTab : styles.rangeTab}
                onClick={() => navigate(buildAppUrl("/app/analytics", searchParams, { range: key }))}
              >
                {option.label}
              </button>
            ))}
          </div>
        </header>

        <section className={styles.metricGrid} aria-label="Analytics summary">
          <article className={styles.metricCard}>
            <span>Digital orders</span>
            <strong>{metrics.orders}</strong>
            <small className={metrics.orderDelta >= 0 ? styles.positive : styles.negative}>
              {deltaText(metrics.orderDelta)} vs last period
            </small>
          </article>
          <article className={styles.metricCard}>
            <span>Revenue</span>
            <strong>{formatCurrency(metrics.revenue)}</strong>
            <small className={metrics.revenueDelta >= 0 ? styles.positive : styles.negative}>
              {deltaText(metrics.revenueDelta, "currency")} vs last period
            </small>
          </article>
          <article className={styles.metricCard}>
            <span>Downloads</span>
            <strong>{metrics.downloads}</strong>
            <small className={metrics.downloadDelta >= 0 ? styles.positive : styles.negative}>
              {deltaText(metrics.downloadDelta)} vs last period
            </small>
          </article>
          <article className={styles.metricCard}>
            <span>Not opened yet</span>
            <strong>{metrics.unopened}</strong>
            <small className={styles.warning}>
              {metrics.unopened === 1 ? "1 buyer" : `${metrics.unopened} buyers`}
            </small>
          </article>
        </section>

        <section className={styles.chartCard} aria-label={`Digital orders for the last ${rangeLabel}`}>
          <div className={styles.cardHeading}>
            <h2>Digital orders</h2>
            <span>Last {rangeLabel}</span>
          </div>
          <div className={styles.chart}>
            <div className={styles.bars}>
              {chart.map((point, index) => (
                <div key={`${point.label}-${index}`} className={styles.barSlot} title={`${point.label}: ${point.orders} orders`}>
                  <div
                    className={index === chart.length - 1 ? styles.currentBar : styles.bar}
                    style={{ height: `${point.orders === 0 ? 3 : Math.max(12, (point.orders / maxOrders) * 100)}%` }}
                  />
                </div>
              ))}
            </div>
            <div className={styles.chartAxis}>
              <span>{chart[0]?.label}</span>
              <span>{chart[chart.length - 1]?.label || "Today"}</span>
            </div>
          </div>
        </section>

        <div className={styles.bottomGrid}>
          <section className={styles.topAssetsCard}>
            <div className={styles.cardHeading}>
              <h2>Top assets</h2>
              <span>{rangeLabel}</span>
            </div>
            {topAssets.length === 0 ? (
              <p className={styles.emptyText}>Your most-downloaded assets will appear here.</p>
            ) : (
              <div className={styles.assetList}>
                {topAssets.map((asset) => (
                  <div key={asset.id} className={styles.assetRow}>
                    <span className={styles.assetBadge}>{assetBadge(asset.type, asset.name)}</span>
                    <span className={styles.assetName}>{asset.name}</span>
                    <span className={styles.assetTrack} aria-hidden="true"><i style={{ width: `${Math.max(4, (asset.downloads / Math.max(topAssets[0].downloads, 1)) * 100)}%` }} /></span>
                    <strong>{asset.downloads} {asset.downloads === 1 ? "download" : "downloads"}</strong>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className={styles.usageCard}>
            <div className={styles.cardHeading}>
              <h2>Usage this month</h2>
              <span>Resets {usage.resetOn}</span>
            </div>
            <dl className={styles.usageList}>
              <div><dt>Assets</dt><dd>{usage.assets}</dd></div>
              <div><dt>Storage used</dt><dd>{formatStorage(usage.storageBytes)}</dd></div>
              <div><dt>Digital orders</dt><dd>{usage.orders}</dd></div>
              <div><dt>Downloads</dt><dd>{usage.downloads}</dd></div>
            </dl>
          </section>
        </div>
      </main>
    </div>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
