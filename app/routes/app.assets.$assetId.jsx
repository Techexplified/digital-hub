import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useFetcher,
  useLoaderData,
  useNavigate,
  useRouteError,
  useSearchParams,
} from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { buildAppUrl, currentEmbeddedAction } from "../utils/embedded-navigation";
import styles from "../components/app.asset-detail.module.css";

const PASTEL_PALETTE = [
  "#c7d2fe",
  "#fde68a",
  "#fbcfe8",
  "#a7f3d0",
  "#bae6fd",
  "#ddd6fe",
  "#e5e7eb",
];

const getPastelColor = (id) => {
  const hash = (id || "").split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return PASTEL_PALETTE[hash % PASTEL_PALETTE.length];
};

const formatBytes = (bytes) => {
  if (!bytes) return "";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
};

const formatRelativeTime = (isoDate) => {
  if (!isoDate) return "";
  const diffMs = Date.now() - new Date(isoDate).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 2) return "Added just now";
  if (mins < 60) return `Added ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Added ${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `Added ${days}d ago`;
  return `Added ${new Date(isoDate).toLocaleDateString()}`;
};

const formatActivityTime = (isoDate) => {
  const date = new Date(isoDate);
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const buyerLabel = (email) => {
  if (!email || email === "Buyer") return "A buyer";
  return email;
};

const buyerInitials = (email) => {
  const name = buyerLabel(email).split("@")[0].replace(/[._-]+/g, " ").trim();
  const parts = name.split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : (parts[0] || "B").slice(0, 2)).toUpperCase();
};

const displayOrderId = (orderId) => {
  if (!orderId) return "Order unavailable";
  return String(orderId).startsWith("#") ? `Order ${orderId}` : `Order #${orderId}`;
};

const extractHost = (rawUrl) => {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return rawUrl;
  }
};

const getBadgeInfo = (type, name) => {
  if (type === "link") return { label: "LINK", tone: "link" };
  const parts = (name || "").split(".");
  const ext = parts.length > 1 ? parts[parts.length - 1].toUpperCase().slice(0, 4) : "FILE";
  if (ext === "PDF") return { label: "PDF", tone: "pdf" };
  if (ext === "MP3" || ext === "WAV") return { label: ext, tone: "mp3" };
  if (ext === "MP4" || ext === "MOV") return { label: ext, tone: "mp4" };
  return { label: ext, tone: "zip" };
};

export const loader = async ({ request, params }) => {
  const { admin, session, redirect } = await authenticate.admin(request);
  const shop = session.shop;
  const assetId = parseInt(String(params.assetId || ""), 10);

  if (!assetId || Number.isNaN(assetId)) {
    throw redirect("/app/dashboard");
  }

  const [asset, settings, graphqlResult] = await Promise.all([
    prisma.asset.findFirst({
      where: {
        id: assetId,
        OR: [{ shop }, { group: { shop } }],
      },
      select: {
        id: true,
        shop: true,
        groupId: true,
        type: true,
        name: true,
        fileName: true,
        size: true,
        url: true,
        linkName: true,
        instructions: true,
        version: true,
        accessMode: true,
        maxDownloads: true,
        expiryDays: true,
        createdAt: true,
        group: {
          select: {
            productId: true,
            accessLimit: true,
          },
        },
        productLinks: {
          select: {
            id: true,
            productId: true,
            variantId: true,
            productTitle: true,
            variantTitle: true,
          },
          orderBy: { id: "asc" },
        },
        versions: {
          select: {
            id: true,
            version: true,
            fileName: true,
            size: true,
            url: true,
            createdAt: true,
          },
          orderBy: { version: "desc" },
        },
        downloadLogs: {
          select: {
            id: true,
            customerEmail: true,
            orderId: true,
            downloadedAt: true,
          },
          orderBy: { downloadedAt: "desc" },
          take: 20,
        },
        _count: {
          select: { downloadLogs: true },
        },
      },
    }),
    prisma.shopSettings.findUnique({
      where: { shop },
      select: {
        defaultMaxDownloads: true,
        defaultExpiryDays: true,
      },
    }),
    admin
      .graphql(
        `#graphql
        query AssetDetailProducts {
          shop {
            currencyCode
          }
          products(first: 30, sortKey: UPDATED_AT, reverse: true) {
            edges {
              node {
                id
                title
                status
                variantsCount {
                  count
                }
                featuredImage {
                  url
                }
                variants(first: 15) {
                  edges {
                    node {
                      id
                      title
                      price
                    }
                  }
                }
              }
            }
          }
        }`,
      )
      .then((res) => res.json())
      .catch((err) => {
        console.error("Failed to fetch Shopify products for Asset Detail:", err);
        return null;
      }),
  ]);

  if (!asset) {
    throw redirect("/app/dashboard");
  }

  const currencyCode = graphqlResult?.data?.shop?.currencyCode || "USD";
  const products =
    graphqlResult?.data?.products?.edges?.map(({ node }) => ({
      id: node.id,
      title: node.title,
      status: node.status,
      imageUrl: node.featuredImage?.url || null,
      variantCount: node.variantsCount?.count ?? node.variants.edges.length,
      variants: node.variants.edges.map(({ node: v }) => ({
        id: v.id,
        title: v.title,
        price: v.price,
      })),
    })) || [];

  const productTitleById = new Map(products.map((p) => [p.id, p.title]));
  const productImageById = new Map(products.map((p) => [p.id, p.imageUrl]));

  let initialLinks = (asset.productLinks || []).map((lnk) => ({
    productId: lnk.productId,
    variantId: lnk.variantId || null,
    productTitle: lnk.productTitle || productTitleById.get(lnk.productId) || "Product",
    variantTitle: lnk.variantTitle || null,
    imageUrl: productImageById.get(lnk.productId) || null,
  }));

  // If this was a legacy V1 asset with a productId on AssetGroup, surface it cleanly
  if (initialLinks.length === 0 && asset.group?.productId) {
    initialLinks = [
      {
        productId: asset.group.productId,
        variantId: null,
        productTitle: productTitleById.get(asset.group.productId) || "Linked product",
        variantTitle: null,
        imageUrl: productImageById.get(asset.group.productId) || null,
      },
    ];
  }

  return {
    asset: {
      id: asset.id,
      type: asset.type || "file",
      name: asset.name || asset.linkName || "Untitled",
      fileName: asset.fileName || asset.name || "file",
      size: asset.size || 0,
      url: asset.url || "",
      instructions: asset.instructions || "",
      version: asset.version || 1,
      accessMode: asset.accessMode === "custom" ? "custom" : "default",
      maxDownloads: asset.maxDownloads,
      expiryDays: asset.expiryDays,
      createdAt: asset.createdAt ? asset.createdAt.toISOString() : null,
      initialLinks,
      versions: (asset.versions || []).map((v) => ({
        id: v.id,
        version: v.version,
        fileName: v.fileName,
        size: v.size,
        url: v.url,
        createdAt: v.createdAt.toISOString(),
      })),
      downloadLogs: (asset.downloadLogs || []).map((log) => ({
        id: log.id,
        customerEmail: log.customerEmail || "Buyer",
        orderId: log.orderId,
        downloadedAt: log.downloadedAt.toISOString(),
      })),
      totalDownloads: asset._count.downloadLogs,
    },
    products,
    currencyCode,
    storeDefaults: {
      maxDownloads: settings?.defaultMaxDownloads !== undefined ? settings.defaultMaxDownloads : 5,
      expiryDays: settings?.defaultExpiryDays ?? null,
    },
  };
};

export const action = async ({ request, params }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const assetId = parseInt(String(params.assetId || ""), 10);

  if (!assetId || Number.isNaN(assetId)) {
    return { success: false, error: "Invalid asset ID" };
  }

  const existing = await prisma.asset.findFirst({
    where: {
      id: assetId,
      OR: [{ shop }, { group: { shop } }],
    },
    select: {
      id: true,
      shop: true,
      type: true,
      name: true,
      fileName: true,
      size: true,
      mimeType: true,
      fileData: true,
      storageUrl: true,
      url: true,
      version: true,
    },
  });

  if (!existing) {
    return { success: false, error: "Asset not found" };
  }

  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "delete_asset") {
    await prisma.asset.delete({ where: { id: assetId } });
    return { intent: "delete_asset", success: true };
  }

  if (intent === "save_changes") {
    try {
      const displayName = String(formData.get("name") || "").trim() || existing.name || "Untitled";
      const accessMode = formData.get("accessMode") === "custom" ? "custom" : "default";
      const customMaxRaw = String(formData.get("maxDownloads") || "").trim();
      const customExpiryRaw = String(formData.get("expiryDays") || "").trim();
      const linksRaw = JSON.parse(String(formData.get("links") || "[]"));

      const settings = await prisma.shopSettings.findUnique({
        where: { shop },
        select: { defaultMaxDownloads: true, defaultExpiryDays: true },
      });
      const defaultMax =
        settings?.defaultMaxDownloads !== undefined ? settings.defaultMaxDownloads : 5;
      const defaultExpiry = settings?.defaultExpiryDays ?? null;

      const parsedMax =
        accessMode === "default"
          ? defaultMax
          : customMaxRaw === ""
            ? null
            : Math.max(1, parseInt(customMaxRaw, 10) || 1);

      const parsedExpiry =
        accessMode === "default"
          ? defaultExpiry
          : customExpiryRaw === ""
            ? null
            : Math.max(1, parseInt(customExpiryRaw, 10) || 1);

      const updateData = {
        shop,
        name: displayName,
        accessMode,
        maxDownloads: parsedMax,
        expiryDays: parsedExpiry,
      };

      let nextVersion = existing.version || 1;

      if (existing.type === "link") {
        const nextUrl = String(formData.get("url") || "").trim();
        const nextInstructions = String(formData.get("instructions") || "").trim();
        updateData.linkName = displayName;
        updateData.url = nextUrl || existing.url;
        updateData.instructions = nextInstructions || null;

        if (nextUrl && existing.url && nextUrl !== existing.url) {
          await prisma.assetVersion.create({
            data: {
              assetId: existing.id,
              version: nextVersion,
              url: existing.url,
            },
          });
          nextVersion += 1;
          updateData.version = nextVersion;
        }
      } else {
        const replacementFile = formData.get("replacementFile");
        if (replacementFile && typeof replacementFile.arrayBuffer === "function" && replacementFile.size > 0) {
          const arrayBuffer = await replacementFile.arrayBuffer();
          // eslint-disable-next-line no-undef
          const newBuffer = Buffer.from(arrayBuffer);

          await prisma.assetVersion.create({
            data: {
              assetId: existing.id,
              version: nextVersion,
              fileName: existing.fileName || existing.name,
              size: existing.size,
              mimeType: existing.mimeType,
              fileData: existing.fileData,
              storageUrl: existing.storageUrl,
            },
          });

          nextVersion += 1;
          updateData.version = nextVersion;
          updateData.fileName = replacementFile.name;
          updateData.size = replacementFile.size || newBuffer.length;
          updateData.mimeType = replacementFile.type || "application/octet-stream";
          updateData.fileData = newBuffer;
          updateData.storageUrl = null;
        }
      }

      // Deduplicate incoming product/variant links
      const seenLinks = new Set();
      const uniqueLinks = [];
      for (const link of Array.isArray(linksRaw) ? linksRaw : []) {
        if (!link?.productId) continue;
        const key = `${link.productId}::${link.variantId || ""}`;
        if (seenLinks.has(key)) continue;
        seenLinks.add(key);
        uniqueLinks.push({
          shop,
          assetId: existing.id,
          productId: String(link.productId),
          variantId: link.variantId ? String(link.variantId) : null,
          productTitle: link.productTitle ? String(link.productTitle) : null,
          variantTitle: link.variantTitle ? String(link.variantTitle) : null,
        });
      }

      await prisma.asset.update({
        where: { id: existing.id },
        data: updateData,
      });

      await prisma.assetProductLink.deleteMany({
        where: { assetId: existing.id },
      });

      if (uniqueLinks.length > 0) {
        await prisma.assetProductLink.createMany({ data: uniqueLinks });
      }

      // Sync updated download limit onto active tokens for this asset
      await prisma.downloadToken.updateMany({
        where: { assetId: existing.id },
        data: { maxDownloads: parsedMax },
      });

      return {
        intent: "save_changes",
        success: true,
        version: nextVersion,
      };
    } catch (err) {
      console.error("Asset update error:", err);
      return { intent: "save_changes", success: false, error: "Failed to save changes." };
    }
  }

  return { success: false, error: "Unknown action" };
};

const BackIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="15 18 9 12 15 6" />
  </svg>
);

const DocOutlineIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
  </svg>
);

const CheckIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const SearchIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

export default function AssetDetail() {
  const shopify = useAppBridge();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { asset, products, currencyCode, storeDefaults } = useLoaderData();

  const fetcher = useFetcher();
  const replaceInputRef = useRef(null);

  const [displayName, setDisplayName] = useState(asset.name);
  const [linkUrl, setLinkUrl] = useState(asset.url);
  const [linkInstructions, setLinkInstructions] = useState(asset.instructions);
  const [pendingFile, setPendingFile] = useState(null);

  const [accessMode, setAccessMode] = useState(asset.accessMode);
  const [customMaxDownloads, setCustomMaxDownloads] = useState(
    asset.maxDownloads != null ? String(asset.maxDownloads) : "",
  );
  const [customExpiryDays, setCustomExpiryDays] = useState(
    asset.expiryDays != null ? String(asset.expiryDays) : "",
  );

  // Links state as array of { productId, variantId, productTitle, variantTitle, imageUrl }
  const [links, setLinks] = useState(asset.initialLinks);

  // Link More Modal
  const [isLinkModalOpen, setIsLinkModalOpen] = useState(false);
  const [productSearch, setProductSearch] = useState("");
  const [expandedVariantProductId, setExpandedVariantProductId] = useState(null);
  const [modalSelections, setModalSelections] = useState({});

  // Delete Confirmation Modal
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);

  const isBusy = fetcher.state !== "idle";

  const showToast = useCallback(
    (msg) => {
      try {
        shopify.toast.show(msg);
      } catch {
        // ignore outside admin iframe
      }
    },
    [shopify],
  );

  useEffect(() => {
    const res = fetcher.data;
    if (!res) return;

    if (res.intent === "save_changes" && res.success) {
      setPendingFile(null);
      showToast("Changes saved!");
    } else if (res.intent === "delete_asset" && res.success) {
      showToast("Asset deleted");
      navigate(buildAppUrl("/app/dashboard", searchParams));
    } else if (res.error) {
      showToast(res.error);
    }
  }, [fetcher.data, navigate, searchParams, showToast]);

  const badge = getBadgeInfo(asset.type, pendingFile?.name || asset.fileName || displayName);
  const currencyPrefix = currencyCode === "USD" ? "$" : `${currencyCode} `;

  // Count distinct products linked
  const distinctProductCount = useMemo(() => {
    return new Set(links.map((l) => l.productId)).size;
  }, [links]);

  const activeFileName = pendingFile ? pendingFile.name : asset.fileName;
  const activeSize = pendingFile ? pendingFile.size : asset.size;
  const recentBuyerCount = new Set(
    asset.downloadLogs.map((log) => log.customerEmail).filter((email) => email && email !== "Buyer"),
  ).size;

  const metaParts = [];
  if (asset.type === "link") {
    metaParts.push(extractHost(linkUrl));
  } else if (activeSize) {
    metaParts.push(formatBytes(activeSize));
  }
  metaParts.push(`Version ${asset.version}`);
  if (asset.createdAt) {
    metaParts.push(formatRelativeTime(asset.createdAt));
  }

  const handleOpenLinkModal = () => {
    const initialMap = {};
    for (const lnk of links) {
      if (!lnk.variantId) {
        initialMap[lnk.productId] = { wholeProduct: true, variantIds: [] };
      } else {
        const existing = initialMap[lnk.productId] || { wholeProduct: false, variantIds: [] };
        if (!existing.wholeProduct) {
          existing.variantIds = [...existing.variantIds, lnk.variantId];
          initialMap[lnk.productId] = existing;
        }
      }
    }
    setModalSelections(initialMap);
    setProductSearch("");
    setExpandedVariantProductId(null);
    setIsLinkModalOpen(true);
  };

  const toggleWholeProduct = (product) => {
    setModalSelections((prev) => {
      const current = prev[product.id];
      const isSelected = Boolean(
        current && (current.wholeProduct || current.variantIds.length > 0),
      );
      if (isSelected) {
        const next = { ...prev };
        delete next[product.id];
        return next;
      }
      return {
        ...prev,
        [product.id]: { wholeProduct: true, variantIds: [] },
      };
    });
  };

  const toggleVariant = (product, variantId) => {
    setModalSelections((prev) => {
      const current = prev[product.id];
      let nextIds = [];

      if (current?.wholeProduct) {
        nextIds = product.variants.map((v) => v.id).filter((id) => id !== variantId);
      } else {
        const existing = current?.variantIds || [];
        nextIds = existing.includes(variantId)
          ? existing.filter((id) => id !== variantId)
          : [...existing, variantId];
      }

      if (nextIds.length === 0) {
        const next = { ...prev };
        delete next[product.id];
        return next;
      }

      if (nextIds.length === product.variants.length) {
        return {
          ...prev,
          [product.id]: { wholeProduct: true, variantIds: [] },
        };
      }

      return {
        ...prev,
        [product.id]: { wholeProduct: false, variantIds: nextIds },
      };
    });
  };

  const handleApplyLinksModal = () => {
    const nextLinks = [];
    const productsById = new Map(products.map((p) => [p.id, p]));

    for (const [productId, sel] of Object.entries(modalSelections)) {
      const prod = productsById.get(productId);
      const existingMatch = links.find((l) => l.productId === productId);
      const productTitle = prod?.title || existingMatch?.productTitle || "Product";
      const imageUrl = prod?.imageUrl || existingMatch?.imageUrl || null;

      if (sel.wholeProduct) {
        nextLinks.push({
          productId,
          variantId: null,
          productTitle,
          variantTitle: null,
          imageUrl,
        });
      } else {
        for (const vId of sel.variantIds) {
          const variant = prod?.variants?.find((v) => v.id === vId);
          nextLinks.push({
            productId,
            variantId: vId,
            productTitle,
            variantTitle: variant?.title || "Variant",
            imageUrl,
          });
        }
      }
    }

    // Preserve any previously linked products that weren't in the first 30 Shopify products
    for (const oldLink of links) {
      if (!productsById.has(oldLink.productId) && modalSelections[oldLink.productId]) {
        // already handled above via existingMatch
      }
    }

    setLinks(nextLinks);
    setIsLinkModalOpen(false);
  };

  const handleRemoveLink = (indexToRemove) => {
    setLinks((prev) => prev.filter((_, idx) => idx !== indexToRemove));
  };

  const handleSaveChanges = () => {
    const formData = new FormData();
    formData.append("intent", "save_changes");
    formData.append("name", displayName);
    formData.append("accessMode", accessMode);
    formData.append("maxDownloads", customMaxDownloads);
    formData.append("expiryDays", customExpiryDays);
    formData.append(
      "links",
      JSON.stringify(
        links.map((l) => ({
          productId: l.productId,
          variantId: l.variantId,
          productTitle: l.productTitle,
          variantTitle: l.variantTitle,
        })),
      ),
    );

    if (asset.type === "link") {
      formData.append("url", linkUrl);
      formData.append("instructions", linkInstructions);
    } else if (pendingFile) {
      formData.append("replacementFile", pendingFile);
    }

    fetcher.submit(formData, {
      method: "POST",
      encType: "multipart/form-data",
      action: currentEmbeddedAction(`/app/assets/${asset.id}`, searchParams),
    });
  };

  const handleConfirmDelete = () => {
    fetcher.submit(
      { intent: "delete_asset" },
      {
        method: "POST",
        action: currentEmbeddedAction(`/app/assets/${asset.id}`, searchParams),
      },
    );
  };

  const filteredModalProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter((p) => p.title.toLowerCase().includes(q));
  }, [products, productSearch]);

  return (
    <div className={styles.pageContainer}>
      <div className={styles.wrapper}>
        {/* Breadcrumb */}
        <button
          type="button"
          className={styles.breadcrumbBtn}
          onClick={() => navigate(buildAppUrl("/app/dashboard", searchParams))}
          aria-label="Back to dashboard"
        >
          <BackIcon />
          <span>Dashboard</span>
        </button>

        {/* Top Header Card */}
        <section className={styles.headerCard}>
          <div className={styles.headerLeft}>
            <div className={`${styles.bigTypeBadge} ${styles[`badge_${badge.tone}`]}`}>
              <span className={styles.badgeCorner} />
              <span>{badge.label}</span>
            </div>
            <div className={styles.headerInfo}>
              <div className={styles.titleRow}>
                <h1 className={styles.assetTitle}>{displayName || "Untitled"}</h1>
                <span
                  className={`${styles.livePill} ${
                    distinctProductCount > 0 ? styles.livePillActive : styles.livePillIdle
                  }`}
                >
                  {distinctProductCount > 0
                    ? `Live on ${distinctProductCount} ${
                        distinctProductCount === 1 ? "product" : "products"
                      }`
                    : "Not live"}
                </span>
              </div>
              <p className={styles.assetMeta}>{metaParts.join(" · ")}</p>
            </div>
          </div>

          <div className={styles.headerActions}>
            <button
              type="button"
              className={styles.deleteButton}
              onClick={() => setIsDeleteModalOpen(true)}
              disabled={isBusy}
            >
              Delete
            </button>
            <button
              type="button"
              className={styles.saveButton}
              onClick={handleSaveChanges}
              disabled={isBusy}
            >
              {isBusy ? "Saving..." : "Save changes"}
            </button>
          </div>
        </section>

        {/* 2-Column Main Content */}
        <div className={styles.grid}>
          {/* Left Column */}
          <div className={styles.leftCol}>
            {/* File / Link Card */}
            <section className={styles.card}>
              <h2 className={styles.cardTitle}>{asset.type === "link" ? "Link" : "File"}</h2>

              <div className={styles.fieldGroup}>
                <label htmlFor="asset-buyer-name" className={styles.fieldLabel}>
                  Name buyers see
                </label>
                <input
                  id="asset-buyer-name"
                  type="text"
                  className={styles.input}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>

              {asset.type === "link" ? (
                <>
                  <div className={styles.fieldGroup}>
                    <label htmlFor="asset-link-url" className={styles.fieldLabel}>
                      Destination URL
                    </label>
                    <input
                      id="asset-link-url"
                      type="url"
                      className={styles.input}
                      value={linkUrl}
                      onChange={(e) => setLinkUrl(e.target.value)}
                    />
                  </div>
                  <div className={styles.fieldGroup}>
                    <label htmlFor="asset-link-instructions" className={styles.fieldLabel}>
                      Buyer instructions
                    </label>
                    <input
                      id="asset-link-instructions"
                      type="text"
                      className={styles.input}
                      placeholder="Optional note shown in the Digital Library"
                      value={linkInstructions}
                      onChange={(e) => setLinkInstructions(e.target.value)}
                    />
                  </div>
                  <p className={styles.helperNote}>
                    Updating the URL updates it for every past buyer and records a new version.
                  </p>
                </>
              ) : (
                <>
                  <div className={styles.fileBox}>
                    <div className={styles.fileBoxLeft}>
                      <span className={styles.fileDocIcon}>
                        <DocOutlineIcon />
                      </span>
                      <div className={styles.fileNameWrap}>
                        <span className={styles.fileNameText}>{activeFileName}</span>
                        {pendingFile && (
                          <span className={styles.pendingTag}>New file staged — click Save changes</span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={styles.outlineBtn}
                      onClick={() => replaceInputRef.current?.click()}
                    >
                      Replace file
                    </button>
                  </div>

                  <p className={styles.helperNote}>
                    Replacing updates the file for every past buyer. Their library shows an Updated
                    tag, and the old version stays in your history.
                  </p>
                </>
              )}

              {asset.versions.length > 0 && (
                <div className={styles.historyBox}>
                  <span className={styles.historyLabel}>Previous versions</span>
                  <div className={styles.historyList}>
                    {asset.versions.map((v) => (
                      <div key={v.id} className={styles.historyRow}>
                        <span>
                          Version {v.version} · {v.fileName || v.url}
                        </span>
                        <span>{v.size ? formatBytes(v.size) : ""}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Linked Products Card */}
            <section className={styles.card}>
              <div className={styles.cardHeaderBetween}>
                <h2 className={styles.cardTitle}>Linked products</h2>
                <button
                  type="button"
                  className={styles.outlineBtn}
                  onClick={handleOpenLinkModal}
                >
                  + Link more
                </button>
              </div>

              {links.length === 0 ? (
                <div className={styles.emptyLinksBox}>
                  No products linked yet. Click &ldquo;+ Link more&rdquo; to attach this asset to
                  products or variants.
                </div>
              ) : (
                <div className={styles.linksList}>
                  {links.map((lnk, idx) => (
                    <div key={`${lnk.productId}-${lnk.variantId || "all"}-${idx}`} className={styles.linkRow}>
                      <div className={styles.linkRowLeft}>
                        {lnk.imageUrl ? (
                          <img
                            src={lnk.imageUrl}
                            alt={lnk.productTitle}
                            className={styles.linkThumbImg}
                          />
                        ) : (
                          <span
                            className={styles.linkThumbFallback}
                            style={{ backgroundColor: getPastelColor(lnk.productId) }}
                          />
                        )}
                        <div className={styles.linkText}>
                          <span className={styles.linkProductTitle}>{lnk.productTitle}</span>
                          <span className={styles.linkVariantSub}>
                            {lnk.variantTitle || "All variants"}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className={styles.removeTextBtn}
                        onClick={() => handleRemoveLink(idx)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <p className={styles.helperNote}>
                Add it to bundles or other variants without uploading again.
              </p>
            </section>
          </div>

          {/* Right Column */}
          <div className={styles.rightCol}>
            {/* Access Card */}
            <section className={styles.card}>
              <h2 className={styles.cardTitle}>Access</h2>

              <div className={styles.segmentedControl} role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={accessMode === "default"}
                  className={`${styles.segmentBtn} ${
                    accessMode === "default" ? styles.segmentBtnActive : ""
                  }`}
                  onClick={() => setAccessMode("default")}
                >
                  Store default
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={accessMode === "custom"}
                  className={`${styles.segmentBtn} ${
                    accessMode === "custom" ? styles.segmentBtnActive : ""
                  }`}
                  onClick={() => setAccessMode("custom")}
                >
                  Custom
                </button>
              </div>

              {accessMode === "default" ? (
                <div className={styles.accessGrid}>
                  <div className={styles.accessReadonlyTile}>
                    <span className={styles.accessTileLabel}>DOWNLOADS</span>
                    <span className={styles.accessTileValue}>
                      {storeDefaults.maxDownloads != null
                        ? storeDefaults.maxDownloads
                        : "Unlimited"}
                    </span>
                  </div>
                  <div className={styles.accessReadonlyTile}>
                    <span className={styles.accessTileLabel}>EXPIRES</span>
                    <span className={styles.accessTileValue}>
                      {storeDefaults.expiryDays != null
                        ? `${storeDefaults.expiryDays} days`
                        : "Never"}
                    </span>
                  </div>
                </div>
              ) : (
                <div className={styles.accessGrid}>
                  <div className={styles.accessInputTile}>
                    <label htmlFor="detail-custom-downloads" className={styles.accessTileLabel}>
                      DOWNLOADS
                    </label>
                    <input
                      id="detail-custom-downloads"
                      type="number"
                      min="1"
                      className={styles.accessTileInput}
                      placeholder="Unlimited"
                      value={customMaxDownloads}
                      onChange={(e) => setCustomMaxDownloads(e.target.value)}
                    />
                  </div>
                  <div className={styles.accessInputTile}>
                    <label htmlFor="detail-custom-expiry" className={styles.accessTileLabel}>
                      EXPIRES (DAYS)
                    </label>
                    <input
                      id="detail-custom-expiry"
                      type="number"
                      min="1"
                      className={styles.accessTileInput}
                      placeholder="Never"
                      value={customExpiryDays}
                      onChange={(e) => setCustomExpiryDays(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </section>

            {/* Activity Card */}
            <section className={styles.card}>
              <div className={styles.cardHeaderBetween}>
                <div>
                  <h2 className={styles.cardTitle}>Download activity</h2>
                  <p className={styles.activitySummary}>
                    {asset.totalDownloads} {asset.totalDownloads === 1 ? "download" : "downloads"} total
                    {recentBuyerCount > 0 ? ` · ${recentBuyerCount} recent ${recentBuyerCount === 1 ? "buyer" : "buyers"}` : ""}
                  </p>
                </div>
                {asset.downloadLogs.length > 0 && <span className={styles.activityCount}>Recent</span>}
              </div>
              {asset.downloadLogs.length === 0 ? (
                <p className={styles.emptyActivityText}>
                  No downloads yet. You&apos;ll see each one here.
                </p>
              ) : (
                <div className={styles.activityList}>
                  {asset.downloadLogs.map((log) => (
                    <div key={log.id} className={styles.activityRow}>
                      <span className={styles.activityAvatar}>{buyerInitials(log.customerEmail)}</span>
                      <div className={styles.activityDetails}>
                        <span className={styles.activityBuyer}>{buyerLabel(log.customerEmail)}</span>
                        <span className={styles.activityOrder}>{displayOrderId(log.orderId)} · Downloaded</span>
                      </div>
                      <time
                        className={styles.activityTime}
                        dateTime={log.downloadedAt}
                        title={new Date(log.downloadedAt).toLocaleString()}
                        suppressHydrationWarning
                      >
                        {formatActivityTime(log.downloadedAt)}
                      </time>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>

      {/* Hidden Replace File Input */}
      <input
        ref={replaceInputRef}
        type="file"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            setPendingFile(f);
          }
          e.target.value = "";
        }}
      />

      {/* Link More Products / Variants Modal */}
      {isLinkModalOpen && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="link-more-title"
        >
          <div className={styles.modalCard}>
            <div className={styles.modalHeader}>
              <h2 id="link-more-title" className={styles.modalTitle}>
                Link products &amp; variants
              </h2>
              <button
                type="button"
                className={styles.modalCloseBtn}
                onClick={() => setIsLinkModalOpen(false)}
                aria-label="Close modal"
              >
                ×
              </button>
            </div>

            <div className={styles.searchBox}>
              <span className={styles.searchIcon}>
                <SearchIcon />
              </span>
              <input
                type="text"
                className={styles.searchInput}
                placeholder="Search products"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
              />
            </div>

            <div className={styles.productListBox}>
              {filteredModalProducts.length === 0 ? (
                <div className={styles.emptyProductList}>
                  No products match &ldquo;{productSearch}&rdquo;.
                </div>
              ) : (
                filteredModalProducts.map((product) => {
                  const sel = modalSelections[product.id];
                  const isChecked = Boolean(
                    sel && (sel.wholeProduct || sel.variantIds.length > 0),
                  );
                  const hasMultipleVariants = product.variants.length > 1;
                  const isExpanded = expandedVariantProductId === product.id;

                  return (
                    <div key={product.id} className={styles.productItemWrapper}>
                      <div className={styles.productRow}>
                        <label className={styles.productRowSelect}>
                          <input
                            type="checkbox"
                            className={styles.checkboxInput}
                            checked={isChecked}
                            onChange={() => toggleWholeProduct(product)}
                          />
                          <span
                            className={`${styles.checkboxBox} ${
                              isChecked ? styles.checkboxBoxChecked : ""
                            }`}
                          >
                            {isChecked && <CheckIcon />}
                          </span>
                          {product.imageUrl ? (
                            <img
                              src={product.imageUrl}
                              alt={product.title}
                              className={styles.linkThumbImg}
                            />
                          ) : (
                            <span
                              className={styles.linkThumbFallback}
                              style={{ backgroundColor: getPastelColor(product.id) }}
                            />
                          )}
                          <span className={styles.productMetaCol}>
                            <span className={styles.linkProductTitle}>{product.title}</span>
                            <span className={styles.linkVariantSub}>
                              {product.variantCount}{" "}
                              {product.variantCount === 1 ? "variant" : "variants"}
                              {product.status === "DRAFT" ? " · Draft" : ""}
                            </span>
                          </span>
                        </label>

                        {hasMultipleVariants && (
                          <button
                            type="button"
                            className={styles.chooseVariantsBtn}
                            onClick={() =>
                              setExpandedVariantProductId((prev) =>
                                prev === product.id ? null : product.id,
                              )
                            }
                          >
                            {sel && !sel.wholeProduct && sel.variantIds.length > 0
                              ? `${sel.variantIds.length} of ${product.variants.length} variants`
                              : isExpanded
                                ? "Hide variants"
                                : "Choose variants"}
                          </button>
                        )}
                      </div>

                      {hasMultipleVariants && isExpanded && (
                        <div className={styles.variantsDrawer}>
                          {product.variants.map((variant) => {
                            const variantChecked = Boolean(
                              sel?.wholeProduct || sel?.variantIds?.includes(variant.id),
                            );
                            return (
                              <label key={variant.id} className={styles.variantRow}>
                                <input
                                  type="checkbox"
                                  className={styles.checkboxInput}
                                  checked={variantChecked}
                                  onChange={() => toggleVariant(product, variant.id)}
                                />
                                <span
                                  className={`${styles.checkboxBox} ${styles.checkboxSmall} ${
                                    variantChecked ? styles.checkboxBoxChecked : ""
                                  }`}
                                >
                                  {variantChecked && <CheckIcon />}
                                </span>
                                <span className={styles.variantTitle}>{variant.title}</span>
                                <span className={styles.variantPrice}>
                                  {currencyPrefix}
                                  {variant.price}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className={styles.modalFooter}>
              <button
                type="button"
                className={styles.outlineBtn}
                onClick={() => setIsLinkModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.saveButton}
                onClick={handleApplyLinksModal}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {isDeleteModalOpen && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-asset-title"
        >
          <div className={styles.deleteModalCard}>
            <h2 id="delete-asset-title" className={styles.modalTitle}>
              Delete &ldquo;{displayName}&rdquo;?
            </h2>
            <p className={styles.deleteModalBody}>
              This removes the asset, its linked product connections, and buyer download access.
            </p>
            <div className={styles.modalFooter}>
              <button
                type="button"
                className={styles.outlineBtn}
                onClick={() => setIsDeleteModalOpen(false)}
                disabled={isBusy}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.confirmDeleteBtn}
                onClick={handleConfirmDelete}
                disabled={isBusy}
              >
                {isBusy ? "Deleting..." : "Delete asset"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
