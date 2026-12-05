import { useMemo, useState } from "react";
import { useLoaderData, useNavigate, useRouteError, useSearchParams } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { buildAppUrl } from "../utils/embedded-navigation";
import styles from "../components/app.dashboard.module.css";

const EMPTY_SKELETON_ROWS = [
  { assetWidth: "136px", linkedWidth: "74px", accessWidth: "58px", downloadsWidth: "32px" },
  { assetWidth: "104px", linkedWidth: "52px", accessWidth: "74px", downloadsWidth: "24px" },
];

const formatBytes = (bytes) => {
  if (!bytes) return "";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
};

const extractHost = (rawUrl) => {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return rawUrl;
  }
};

const formatAccessLabel = (mode, maxDownloads, expiryDays) => {
  const prefix = mode === "custom" ? "Custom" : "Default";
  const parts = [];
  if (maxDownloads != null) {
    parts.push(`${maxDownloads} ${maxDownloads === 1 ? "download" : "downloads"}`);
  }
  if (expiryDays != null) {
    parts.push(`${expiryDays} ${expiryDays === 1 ? "day" : "days"}`);
  }
  if (parts.length === 0) {
    parts.push("Unlimited");
  }
  return `${prefix} · ${parts.join(", ")}`;
};

const formatCustomerLabel = (email) => {
  if (!email) return "A buyer";
  const local = email.split("@")[0] || email;
  return local.length > 18 ? `${local.slice(0, 18)}…` : local;
};

const getAssetBadge = (type, name) => {
  if (type === "link") return { label: "LINK", tone: "link" };
  const parts = (name || "").split(".");
  const ext = parts.length > 1 ? parts[parts.length - 1].toUpperCase().slice(0, 4) : "FILE";
  if (ext === "PDF") return { label: "PDF", tone: "pdf" };
  if (ext === "MP3" || ext === "WAV") return { label: ext, tone: "mp3" };
  if (ext === "MP4" || ext === "MOV") return { label: ext, tone: "mp4" };
  return { label: ext, tone: "zip" };
};

const currencyCache = new Map();

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const cachedCurrency = currencyCache.get(shop);

  const [v2Assets, v1Groups, settings, recentTokens, latestLog, shopCurrency] =
    await Promise.all([
      prisma.asset.findMany({
        where: { shop },
        select: {
          id: true,
          type: true,
          name: true,
          linkName: true,
          size: true,
          url: true,
          accessMode: true,
          maxDownloads: true,
          expiryDays: true,
          createdAt: true,
          productLinks: {
            select: {
              productId: true,
              productTitle: true,
            },
          },
          downloadTokens: {
            select: {
              downloadCount: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.assetGroup.findMany({
        where: { shop },
        select: {
          id: true,
          productId: true,
          accessLimit: true,
          assets: {
            select: {
              id: true,
              type: true,
              name: true,
              linkName: true,
              size: true,
              url: true,
            },
          },
          downloadTokens: {
            select: {
              downloadCount: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.shopSettings.findUnique({
        where: { shop },
        select: {
          defaultMaxDownloads: true,
          defaultExpiryDays: true,
        },
      }),
      prisma.downloadToken.findMany({
        where: {
          createdAt: { gte: thirtyDaysAgo },
          OR: [{ asset: { shop } }, { group: { shop } }],
        },
        select: {
          orderId: true,
          saleAmount: true,
        },
      }),
      prisma.downloadLog.findFirst({
        where: { shop },
        orderBy: { downloadedAt: "desc" },
        select: {
          customerEmail: true,
          asset: {
            select: { name: true, linkName: true },
          },
        },
      }),
      cachedCurrency
        ? Promise.resolve(cachedCurrency)
        : admin
            .graphql(`#graphql query GetDashboardCurrency { shop { currencyCode } }`)
            .then((r) => r.json())
            .then((j) => {
              const code = j?.data?.shop?.currencyCode || "USD";
              currencyCache.set(shop, code);
              return code;
            })
            .catch(() => "USD"),
    ]);

  const v1AssetsCount = v1Groups.reduce((sum, g) => sum + (g.assets?.length || 0), 0);
  const totalAssetsCount = v2Assets.length + v1AssetsCount;

  if (totalAssetsCount === 0) {
    return {
      hasAssets: false,
      analytics: { ordersCount: 0, salesTotal: 0 },
      activity: { latestText: null, needAttentionCount: 0 },
      assets: [],
      currencyCode: shopCurrency || "USD",
    };
  }

  const currencyCode = shopCurrency || "USD";

  const defaultMax = settings?.defaultMaxDownloads !== undefined ? settings.defaultMaxDownloads : 5;
  const defaultExpiry = settings?.defaultExpiryDays ?? null;
  const tenMinutesAgo = Date.now() - 10 * 60 * 1000;

  const assetRows = [];

  for (const asset of v2Assets) {
    const uniqueProducts = new Map();
    for (const link of asset.productLinks || []) {
      if (!uniqueProducts.has(link.productId)) {
        uniqueProducts.set(link.productId, link.productTitle || "Product");
      }
    }

    const mode = asset.accessMode === "custom" ? "custom" : "default";
    const effectiveMax = mode === "custom" ? asset.maxDownloads : defaultMax;
    const effectiveExpiry = mode === "custom" ? asset.expiryDays : defaultExpiry;
    const downloads = (asset.downloadTokens || []).reduce(
      (sum, t) => sum + (t.downloadCount || 0),
      0,
    );

    const isJustAdded = asset.createdAt && new Date(asset.createdAt).getTime() >= tenMinutesAgo;
    const sizeText = formatBytes(asset.size);
    const meta =
      asset.type === "link"
        ? extractHost(asset.url)
        : [sizeText, isJustAdded ? "Just added" : null].filter(Boolean).join(" · ");

    assetRows.push({
      id: `v2-${asset.id}`,
      assetId: asset.id,
      type: asset.type || "file",
      name: asset.name || asset.linkName || "Untitled",
      meta,
      linkedNames: Array.from(uniqueProducts.values()),
      linkedCount: uniqueProducts.size,
      accessText: formatAccessLabel(mode, effectiveMax, effectiveExpiry),
      downloads,
      isLive: uniqueProducts.size > 0,
    });
  }

  for (const group of v1Groups) {
    const groupDownloads = (group.downloadTokens || []).reduce(
      (sum, t) => sum + (t.downloadCount || 0),
      0,
    );
    for (const asset of group.assets || []) {
      const isLive = Boolean(group.productId);
      assetRows.push({
        id: `v1-${asset.id}`,
        assetId: asset.id,
        type: asset.type || "file",
        name: asset.name || asset.linkName || "Untitled",
        meta: asset.type === "link" ? extractHost(asset.url) : formatBytes(asset.size),
        linkedNames: isLive ? ["Linked product"] : [],
        linkedCount: isLive ? 1 : 0,
        accessText: formatAccessLabel("custom", group.accessLimit ?? null, 7),
        downloads: groupDownloads,
        isLive,
      });
    }
  }

  const ordersCount = new Set(recentTokens.map((t) => t.orderId).filter(Boolean)).size;
  const salesTotal = recentTokens.reduce(
    (sum, t) => sum + (parseFloat(String(t.saleAmount || 0)) || 0),
    0,
  );
  const needAttentionCount = assetRows.filter((a) => !a.isLive).length;

  let latestText = "No downloads recorded yet";
  if (latestLog) {
    const buyer = formatCustomerLabel(latestLog.customerEmail);
    const assetTitle = latestLog.asset?.name || latestLog.asset?.linkName || "an asset";
    latestText = `Latest: ${buyer} downloaded ${assetTitle}`;
  }

  return {
    hasAssets: true,
    analytics: {
      ordersCount,
      salesTotal,
    },
    activity: {
      latestText,
      needAttentionCount,
    },
    assets: assetRows,
    currencyCode,
  };
};

const PlusIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const SearchIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

const BarChartIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="18" y1="20" x2="18" y2="10" />
    <line x1="12" y1="20" x2="12" y2="4" />
    <line x1="6" y1="20" x2="6" y2="14" />
  </svg>
);

const ClockIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <polyline points="12 7 12 12 15 14" />
  </svg>
);

const ChevronRightIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

const CheckCircleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

export default function Dashboard() {
  const { hasAssets, analytics, activity, assets, currencyCode } = useLoaderData();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [searchQuery, setSearchQuery] = useState("");
  const [bannerDismissed, setBannerDismissed] = useState(false);

  const savedName = searchParams.get("saved");
  const savedCount = parseInt(searchParams.get("savedCount") || "1", 10);
  const savedLive = searchParams.get("savedLive") === "1";

  const formatCurrency = (amount) => {
    try {
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: currencyCode,
        maximumFractionDigits: 0,
      }).format(amount);
    } catch {
      return `${currencyCode} ${amount}`;
    }
  };

  const filteredAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return assets;
    return assets.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.linkedNames.some((n) => n.toLowerCase().includes(q)),
    );
  }, [assets, searchQuery]);

  if (!hasAssets) {
    return (
      <div className={styles.pageContainer}>
        <main className={styles.mainContent}>
          <div className={styles.emptyDashHeader}>
            <h1 className={styles.emptyDashTitle}>Dashboard</h1>
            <span className={styles.libraryStatusPill}>
              <span className={styles.libraryStatusDot} />
              Digital Library is on
            </span>
          </div>

          <section className={styles.emptyDashCard}>
            <div className={styles.emptyTableHeader}>
              <span>Asset</span>
              <span>Linked products</span>
              <span>Access</span>
              <span>Downloads</span>
            </div>

            <div className={styles.skeletonList} aria-hidden="true">
              {EMPTY_SKELETON_ROWS.map((row, index) => (
                <div key={index} className={styles.skeletonRow}>
                  <div className={styles.skeletonAssetCell}>
                    <span className={styles.skeletonThumb} />
                    <span className={styles.skeletonBar} style={{ width: row.assetWidth }} />
                  </div>
                  <div className={styles.skeletonCell}>
                    <span className={styles.skeletonBar} style={{ width: row.linkedWidth }} />
                  </div>
                  <div className={styles.skeletonCell}>
                    <span className={styles.skeletonBar} style={{ width: row.accessWidth }} />
                  </div>
                  <div className={styles.skeletonCell}>
                    <span className={styles.skeletonBar} style={{ width: row.downloadsWidth }} />
                  </div>
                </div>
              ))}
            </div>

            <div className={styles.emptyDashCta}>
              <button
                type="button"
                className={styles.emptyAddButton}
                onClick={() => navigate(buildAppUrl("/app/add-assets", searchParams))}
                aria-label="Add your first asset"
              >
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
              </button>
              <h2 className={styles.emptyCtaTitle}>Add your first asset</h2>
              <p className={styles.emptyCtaSubtitle}>A file or a link you want to sell.</p>
            </div>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className={styles.pageContainer}>
      <main className={styles.mainContent}>
        {/* Header */}
        <div className={styles.v2Header}>
          <div className={styles.v2HeaderLeft}>
            <h1 className={styles.emptyDashTitle}>Dashboard</h1>
            <span className={styles.libraryStatusPill}>
              <span className={styles.libraryStatusDot} />
              Digital Library is on
            </span>
          </div>
          <button
            type="button"
            className={styles.addAssetButton}
            onClick={() => navigate(buildAppUrl("/app/add-assets", searchParams))}
          >
            <PlusIcon /> Add asset
          </button>
        </div>

        {/* Analytics & Activity Summary Cards */}
        <div className={styles.summaryGrid}>
          <button
            type="button"
            className={styles.summaryCard}
            onClick={() => navigate(buildAppUrl("/app/analytics", searchParams))}
          >
            <div className={styles.summaryCardLeft}>
              <span className={`${styles.summaryIconBox} ${styles.summaryIconIndigo}`}>
                <BarChartIcon />
              </span>
              <div className={styles.summaryText}>
                <span className={styles.summaryTitle}>Analytics</span>
                <span className={styles.summarySub}>
                  {analytics.ordersCount} {analytics.ordersCount === 1 ? "order" : "orders"} ·{" "}
                  {formatCurrency(analytics.salesTotal)} in the last 30 days
                </span>
              </div>
            </div>
            <span className={styles.summaryChevron}>
              <ChevronRightIcon />
            </span>
          </button>

          <button
            type="button"
            className={styles.summaryCard}
            onClick={() => navigate(buildAppUrl("/app/activity", searchParams))}
          >
            <div className={styles.summaryCardLeft}>
              <span className={`${styles.summaryIconBox} ${styles.summaryIconAmber}`}>
                <ClockIcon />
              </span>
              <div className={styles.summaryText}>
                <span className={styles.summaryTitle}>Activity</span>
                <span className={styles.summarySub}>{activity.latestText}</span>
              </div>
            </div>
            <div className={styles.summaryCardRight}>
              {activity.needAttentionCount > 0 && (
                <span className={styles.attentionPill}>
                  {activity.needAttentionCount} need attention
                </span>
              )}
              <span className={styles.summaryChevron}>
                <ChevronRightIcon />
              </span>
            </div>
          </button>
        </div>

        {/* Saved Notification Banner */}
        {savedName && !bannerDismissed && (
          <div className={styles.savedBanner} role="status">
            <div className={styles.savedBannerLeft}>
              <span className={styles.savedBannerIcon}>
                <CheckCircleIcon />
              </span>
              <p className={styles.savedBannerText}>
                <strong>
                  {savedCount > 1 ? `${savedCount} assets` : savedName}{" "}
                  {savedLive ? "is live." : "saved."}
                </strong>{" "}
                {savedLive
                  ? "Buyers get it right after checkout."
                  : "Link it to a product so buyers get it after checkout."}
              </p>
            </div>
            <button
              type="button"
              className={styles.savedBannerClose}
              onClick={() => setBannerDismissed(true)}
              aria-label="Dismiss notification"
            >
              ×
            </button>
          </div>
        )}

        {/* Assets Table Card */}
        <section className={styles.assetsCard}>
          <div className={styles.assetsCardHeader}>
            <div className={styles.assetsTitleRow}>
              <h2 className={styles.assetsCardTitle}>Assets</h2>
              <span className={styles.assetsCount}>{assets.length}</span>
            </div>
            <div className={styles.assetsSearchWrap}>
              <span className={styles.searchIcon}>
                <SearchIcon />
              </span>
              <input
                type="text"
                placeholder="Search assets"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className={styles.assetsSearchInput}
              />
            </div>
          </div>

          <div className={styles.tableWrapper}>
            <table className={styles.v2Table}>
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Linked products</th>
                  <th>Access</th>
                  <th>Downloads</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {filteredAssets.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <div className={styles.emptyState}>
                        <h3 className={styles.emptyStateTitle}>No matching assets</h3>
                        <p className={styles.emptyStateDescription}>
                          Try a different search term or add a new asset.
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredAssets.map((asset) => {
                    const badge = getAssetBadge(asset.type, asset.name);
                    const linkedSummary =
                      asset.linkedCount === 0
                        ? "Not linked yet"
                        : asset.linkedCount === 1
                          ? asset.linkedNames[0]
                          : `${asset.linkedNames[0]}, +${asset.linkedCount - 1}`;

                    return (
                      <tr
                        key={asset.id}
                        className={styles.v2Row}
                        onClick={() =>
                          navigate(buildAppUrl(`/app/assets/${asset.assetId}`, searchParams))
                        }
                      >
                        <td>
                          <div className={styles.v2AssetCell}>
                            <span
                              className={`${styles.v2TypeBadge} ${
                                styles[`v2Badge_${badge.tone}`]
                              }`}
                            >
                              {badge.label}
                            </span>
                            <div className={styles.v2AssetInfo}>
                              <span className={styles.v2AssetName}>{asset.name}</span>
                              {asset.meta && (
                                <span className={styles.v2AssetMeta}>{asset.meta}</span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td>
                          <span
                            className={
                              asset.linkedCount > 0
                                ? styles.linkedText
                                : styles.unlinkedText
                            }
                          >
                            {linkedSummary}
                          </span>
                        </td>
                        <td className={styles.accessCell}>{asset.accessText}</td>
                        <td className={styles.downloadsCell}>{asset.downloads}</td>
                        <td>
                          <span
                            className={`${styles.v2StatusPill} ${
                              asset.isLive ? styles.v2StatusLive : styles.v2StatusNotLive
                            }`}
                          >
                            <span className={styles.v2StatusDot} />
                            {asset.isLive ? "Live" : "Not live"}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
