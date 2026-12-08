// app/routes/app.activity.jsx
import { useMemo, useState } from "react";
import { useFetcher, useLoaderData, useNavigate, useRouteError, useSearchParams } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { buildAppUrl } from "../utils/embedded-navigation";
import styles from "../components/app.activity.module.css";

const tokenScope = (shop) => ({
  OR: [{ asset: { shop } }, { group: { shop } }],
});

const assetName = (asset) => asset?.name || asset?.linkName || "a digital asset";

const formatOrder = (orderId) => (orderId ? (String(orderId).startsWith("#") ? orderId : `#${orderId}`) : "an order");

const buyerName = (email) => {
  if (!email) return "A customer";
  const name = email.split("@")[0].replace(/[._-]+/g, " ").trim();
  if (!name) return "A customer";
  return name.replace(/\b\w/g, (char) => char.toUpperCase());
};

const initials = (name) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("") || "•";

const money = (amount, currency) => {
  const value = Number(amount);
  if (!Number.isFinite(value)) return null;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD" }).format(value);
  } catch {
    return `${currency || "USD"} ${value.toFixed(2)}`;
  }
};

const effectiveLimit = (token) => token.maxDownloads ?? token.group?.accessLimit ?? null;

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const now = new Date();

  const [logs, tokens] = await Promise.all([
    prisma.downloadLog.findMany({
      where: { shop },
      orderBy: { downloadedAt: "desc" },
      take: 75,
      select: {
        id: true,
        tokenId: true,
        orderId: true,
        customerEmail: true,
        downloadedAt: true,
        asset: { select: { id: true, name: true, linkName: true } },
        token: { select: { downloadCount: true, maxDownloads: true, expiresAt: true } },
      },
    }),
    prisma.downloadToken.findMany({
      where: tokenScope(shop),
      orderBy: { createdAt: "desc" },
      take: 75,
      select: {
        id: true,
        orderId: true,
        customerEmail: true,
        createdAt: true,
        downloadCount: true,
        maxDownloads: true,
        expiresAt: true,
        saleAmount: true,
        currency: true,
        asset: { select: { id: true, name: true, linkName: true } },
        group: { select: { accessLimit: true } },
      },
    }),
  ]);

  const latestLogByToken = new Map();
  for (const log of logs) {
    if (log.tokenId && !latestLogByToken.has(log.tokenId)) latestLogByToken.set(log.tokenId, log);
  }

  const orderEvents = tokens.map((token) => {
    const subject = assetName(token.asset);
    const amount = token.saleAmount != null ? money(token.saleAmount, token.currency) : null;
    return {
      id: `order-${token.id}`,
      category: "orders",
      occurredAt: token.createdAt || now,
      avatar: "#",
      avatarTone: "green",
      subject,
      title: `New order ${formatOrder(token.orderId)} delivered ${subject}`,
      detail: `${buyerName(token.customerEmail)}${amount ? ` · ${amount}` : ""}`,
    };
  });

  const downloadEvents = logs.map((log) => {
    const limit = log.token ? effectiveLimit(log.token) : null;
    const countText =
      limit == null
        ? "Unlimited downloads"
        : `${Math.min(log.token?.downloadCount || 0, limit)} of ${limit} downloads used`;
    const buyer = buyerName(log.customerEmail);
    const subject = assetName(log.asset);
    return {
      id: `download-${log.id}`,
      category: "downloads",
      occurredAt: log.downloadedAt,
      avatar: initials(buyer),
      avatarTone: "purple",
      subject,
      title: `${buyer} downloaded ${subject}`,
      detail: `Order ${formatOrder(log.orderId)} · ${countText}`,
    };
  });

  const attentionEvents = tokens
    .filter((token) => {
      const limit = effectiveLimit(token);
      return (limit != null && token.downloadCount >= limit) || Boolean(token.expiresAt && token.expiresAt <= now);
    })
    .map((token) => {
      const limit = effectiveLimit(token);
      const expired = Boolean(token.expiresAt && token.expiresAt <= now);
      const latestLog = latestLogByToken.get(token.id);
      const buyer = buyerName(token.customerEmail);
      const subject = assetName(token.asset);
      return {
        id: `attention-${token.id}`,
        category: "attention",
        occurredAt: latestLog?.downloadedAt || token.createdAt || now,
        avatar: initials(buyer),
        avatarTone: "amber",
        buyer,
        subject,
        title: expired
          ? `${buyer}'s access expired for ${subject}`
          : `${buyer} hit the download limit on ${subject}`,
        detail: expired
          ? `Order ${formatOrder(token.orderId)} · access has expired`
          : `Order ${formatOrder(token.orderId)} · ${limit} of ${limit} used`,
        canReset: !expired && Boolean(token.asset?.id),
        tokenId: token.id,
        assetId: token.asset?.id ?? null,
      };
    });

  const events = [...orderEvents, ...downloadEvents, ...attentionEvents]
    .sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt))
    .slice(0, 100);

  return { events, attentionCount: attentionEvents.length };
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();

  if (formData.get("intent") !== "reset_limit") {
    return Response.json({ success: false, error: "Unknown action" }, { status: 400 });
  }

  const tokenId = Number(formData.get("tokenId"));
  const assetId = Number(formData.get("assetId"));
  if (!Number.isInteger(tokenId) || tokenId < 1 || !Number.isInteger(assetId) || assetId < 1) {
    return Response.json({ success: false, error: "Select a valid user download and asset." }, { status: 400 });
  }

  const token = await prisma.downloadToken.findFirst({
    where: { id: tokenId, assetId, asset: { shop: session.shop } },
    select: {
      id: true,
      downloadCount: true,
      maxDownloads: true,
      expiresAt: true,
      group: { select: { accessLimit: true } },
    },
  });

  if (!token) {
    return Response.json({ success: false, error: "Download token not found" }, { status: 404 });
  }

  const limit = effectiveLimit(token);
  if (limit == null || token.downloadCount < limit || (token.expiresAt && token.expiresAt <= new Date())) {
    return Response.json({ success: false, error: "This download limit is no longer eligible for reset." }, { status: 409 });
  }

  const reset = await prisma.downloadToken.updateMany({
    where: {
      id: token.id,
      AND: [
        { assetId, asset: { shop: session.shop } },
        { downloadCount: { gte: limit } },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      ],
    },
    data: { downloadCount: 0 },
  });

  if (reset.count !== 1) {
    return Response.json({ success: false, error: "This download limit changed before it could be reset." }, { status: 409 });
  }

  return Response.json({ success: true, tokenId: token.id, assetId });
};

const timeAgo = (value) => {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)} days ago`;
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const renderTitle = (event) => {
  const index = event.subject ? event.title.indexOf(event.subject) : -1;
  if (index === -1) return event.title;
  return (
    <>
      {event.title.slice(0, index)}
      <strong>{event.subject}</strong>
      {event.title.slice(index + event.subject.length)}
    </>
  );
};

export default function Activity() {
  const { events, attentionCount } = useLoaderData();
  const fetcher = useFetcher();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [filter, setFilter] = useState("all");

  const filteredEvents = useMemo(
    () => (filter === "all" ? events : events.filter((event) => event.category === filter)),
    [events, filter],
  );

  const resetLimit = (tokenId, assetId) => {
    const formData = new FormData();
    formData.set("intent", "reset_limit");
    formData.set("tokenId", String(tokenId));
    formData.set("assetId", String(assetId));
    fetcher.submit(formData, { method: "post" });
  };

  const tabs = [
    ["all", "All"],
    ["orders", "Orders"],
    ["downloads", "Downloads"],
    ["attention", `Needs attention (${attentionCount})`],
  ];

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
            <h1>Activity</h1>
          </div>
          <div className={styles.tabs} aria-label="Activity filter">
            {tabs.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={filter === key ? styles.activeTab : styles.tab}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </header>

        <section className={styles.feed} aria-live="polite">
          <h2>Today</h2>
          {fetcher.data?.success && <p className={styles.resetNotice} role="status">Download limit reset. Activity is up to date.</p>}
          {fetcher.data?.error && <p className={styles.resetError} role="alert">{fetcher.data.error}</p>}
          {filteredEvents.length === 0 ? (
            <div className={styles.emptyState}>No {filter === "all" ? "activity" : filter} to show yet.</div>
          ) : (
            <div className={styles.eventList}>
              {filteredEvents.map((event) => (
                <article key={event.id} className={event.category === "attention" ? styles.attentionEvent : styles.event}>
                  <span className={`${styles.avatar} ${styles[`avatar${event.avatarTone[0].toUpperCase()}${event.avatarTone.slice(1)}`]}`}>
                    {event.avatar}
                  </span>
                  <div className={styles.eventBody}>
                    <p>{renderTitle(event)}</p>
                    <span>{event.detail}</span>
                  </div>
                  {event.canReset && (
                    <button
                      type="button"
                      className={styles.resetButton}
                      onClick={() => resetLimit(event.tokenId, event.assetId)}
                      disabled={fetcher.state !== "idle"}
                      aria-label={`Reset download limit for ${event.buyer}`}
                    >
                      Reset Limit
                    </button>
                  )}
                  <time dateTime={new Date(event.occurredAt).toISOString()} suppressHydrationWarning>
                    {timeAgo(event.occurredAt)}
                  </time>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
