import { useEffect, useState } from "react";
import { useFetcher, useLoaderData, useNavigate, useRouteError, useSearchParams } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { buildAppUrl } from "../utils/embedded-navigation";
import styles from "../components/app.settings.module.css";

const ACCENT_COLORS = [
  { label: "Violet", value: "#4f3de0" },
  { label: "Midnight", value: "#222238" },
  { label: "Red", value: "#c5271d" },
  { label: "Green", value: "#087b4e" },
  { label: "Orange", value: "#bf4b0a" },
];

const SAMPLE_ASSETS = [
  { id: "first-file", name: "Screenshot", kind: "FILE", typeLabel: "FILE", size: "126.3 KB", used: 0 },
  { id: "second-file", name: "download.jpeg", kind: "IMAGE", typeLabel: "JPEG", size: "46.3 KB", used: 2, limit: 2, expired: true },
  { id: "third-file", name: "Screenshot 2025-04-29 091811.png", kind: "IMAGE", typeLabel: "PNG", size: "1.1 MB", used: 2, limit: 2, expired: true },
  { id: "fourth-file", name: "download.jpeg", kind: "IMAGE", typeLabel: "JPEG", size: "46.3 KB", used: 1, limit: 2, expired: true },
];

const EXPIRY_OPTIONS = [
  { label: "Never", days: "" },
  { label: "1 day", days: "1" },
  { label: "7 days", days: "7" },
  { label: "14 days", days: "14" },
  { label: "30 days", days: "30" },
  { label: "90 days", days: "90" },
  { label: "180 days", days: "180" },
  { label: "1 year", days: "365" },
  { label: "2 years", days: "730" },
];

const expiryLabelForDays = (days) => EXPIRY_OPTIONS.find((option) => option.days === String(days))?.label ?? `${days} days`;

const DEFAULT_SETTINGS = {
  portalHeaderText: "Your downloads",
  welcomeMessage: "Thanks for your purchase. Everything you've bought lives here.",
  accentColor: "#4f3de0",
  libraryLayout: "cards",
  defaultMaxDownloads: 5,
  defaultExpiryDays: null,
};

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const settings = await prisma.shopSettings.findUnique({ where: { shop: session.shop } });

  return {
    portalHeaderText: settings?.portalHeaderText ?? DEFAULT_SETTINGS.portalHeaderText,
    welcomeMessage: settings?.welcomeMessage ?? DEFAULT_SETTINGS.welcomeMessage,
    accentColor: settings?.accentColor ?? DEFAULT_SETTINGS.accentColor,
    libraryLayout: settings?.libraryLayout ?? DEFAULT_SETTINGS.libraryLayout,
    defaultMaxDownloads: settings ? settings.defaultMaxDownloads : DEFAULT_SETTINGS.defaultMaxDownloads,
    defaultExpiryDays: settings?.defaultExpiryDays ?? null,
  };
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const portalHeaderText = String(formData.get("portalHeaderText") || "").trim().slice(0, 60);
  const welcomeMessage = String(formData.get("welcomeMessage") || "").trim().slice(0, 180);
  const accentColor = String(formData.get("accentColor") || "");
  const libraryLayout = String(formData.get("libraryLayout") || "");
  const maxDownloadsRaw = String(formData.get("defaultMaxDownloads") || "");
  const expiryDaysRaw = String(formData.get("defaultExpiryDays") || "");

  const allowedColors = ACCENT_COLORS.map((color) => color.value);
  const allowedLimits = ["1", "2", "3", "5", "10", "20", "50", "Unlimited"];
  const allowedExpiryDays = EXPIRY_OPTIONS.map((option) => option.days);

  if (!portalHeaderText || !welcomeMessage) {
    return Response.json({ success: false, error: "Heading and welcome message are required." }, { status: 400 });
  }
  if (!allowedColors.includes(accentColor) || !["list", "cards"].includes(libraryLayout)) {
    return Response.json({ success: false, error: "Choose a valid theme color and layout." }, { status: 400 });
  }
  if (!allowedLimits.includes(maxDownloadsRaw) || !allowedExpiryDays.includes(expiryDaysRaw)) {
    return Response.json({ success: false, error: "Choose a valid default access rule." }, { status: 400 });
  }

  const data = {
    portalHeaderText,
    welcomeMessage,
    accentColor,
    libraryLayout,
    defaultMaxDownloads: maxDownloadsRaw === "Unlimited" ? null : Number(maxDownloadsRaw),
    defaultExpiryDays: expiryDaysRaw ? Number(expiryDaysRaw) : null,
  };

  await prisma.$transaction([
    prisma.shopSettings.upsert({
      where: { shop: session.shop },
      update: data,
      create: { shop: session.shop, ...data },
    }),
    prisma.asset.updateMany({
      where: { shop: session.shop, accessMode: "default" },
      data: {
        maxDownloads: data.defaultMaxDownloads,
        expiryDays: data.defaultExpiryDays,
      },
    }),
  ]);

  return Response.json({ success: true });
};

function FileGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10z" />
      <path d="M13 3v7h7" />
    </svg>
  );
}

function ImageGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

function DownloadGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3v12m0 0 4-4m-4 4-4-4M5 17v3h14v-3" />
    </svg>
  );
}

// eslint-disable-next-line react/prop-types
function LivePreview({ accent, layout, heading, welcomeMessage, accessLimit, accessExpiry }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [lastAction, setLastAction] = useState("");

  const openSidebar = () => {
    setLastAction("");
    setSidebarOpen(true);
  };

  const assetRows = SAMPLE_ASSETS.map((asset) => ({
    ...asset,
    accessText: asset.expired
      ? `${asset.used} of ${asset.limit} downloads left`
      : accessLimit === "Unlimited"
        ? "Unlimited downloads"
        : `${accessLimit} of ${accessLimit} downloads left`,
    expiryText: !asset.expired && accessExpiry !== "Never" ? `Expires in ${accessExpiry}` : "",
  }));

  return (
    <section className={styles.previewPanel} aria-label="Live storefront preview">
      <div className={styles.previewPanelHeader}>
        <span className={styles.previewEyebrow}>LIVE PREVIEW</span>
        <span className={styles.previewHint}>Storefront theme · 4 products</span>
      </div>

      <div className={styles.previewStage} style={{ "--preview-accent": accent }}>
        <div className={styles.themePreview}>
          <div className={styles.themeHeader}>
            <div>
              <h3>{heading || "Your downloads"}</h3>
              <p>{welcomeMessage || "Thanks for your purchase."}</p>
            </div>
            <span className={styles.productCount}>4 products</span>
          </div>

          <div className={layout === "cards" ? styles.assetGrid : styles.assetList}>
            {assetRows.map((asset) => (
              <article className={`${styles.themeAsset} ${asset.expired ? styles.themeAssetExpired : ""}`} key={asset.id}>
                <div className={`${styles.themeThumbnail} ${asset.kind === "IMAGE" ? styles.imageThumbnail : styles.fileThumbnail}`}>
                  {asset.kind === "IMAGE" ? <ImageGlyph /> : <FileGlyph />}
                </div>
                <div className={styles.themeAssetBody}>
                  <strong className={styles.assetName}>{asset.name}</strong>
                  <span className={styles.assetMeta}>{asset.typeLabel} · {asset.size} · {asset.accessText}</span>
                  {asset.expiryText && <span className={styles.assetExpiryHint}>{asset.expiryText}</span>}
                  {asset.expired && <span className={styles.expiredBadge}>Expired on 6 Dec 2026</span>}
                </div>
                <button
                  type="button"
                  className={asset.expired ? styles.expiredAction : styles.primaryAction}
                  onClick={openSidebar}
                  disabled={asset.expired}
                >
                  {asset.expired ? "Expired" : <><DownloadGlyph /> Download</>}
                </button>
              </article>
            ))}
          </div>
        </div>

        {!sidebarOpen && (
          <button
            type="button"
            className={styles.previewLauncher}
            onClick={openSidebar}
            aria-expanded={sidebarOpen}
            aria-controls="settings-preview-sidebar"
          >
            <DownloadGlyph />
            <span>My Downloads</span>
            <span className={styles.previewLauncherCount}>1</span>
          </button>
        )}

        <button
          type="button"
          className={`${styles.previewBackdrop} ${sidebarOpen ? styles.previewBackdropVisible : ""}`}
          onClick={() => setSidebarOpen(false)}
          aria-label="Close download sidebar preview"
          tabIndex={sidebarOpen ? 0 : -1}
        />

        <aside
          id="settings-preview-sidebar"
          className={`${styles.previewSidebar} ${sidebarOpen ? styles.previewSidebarOpen : ""}`}
          aria-label="Digital vault sidebar preview"
          aria-hidden={!sidebarOpen}
        >
          <div className={styles.sidebarHeader}>
            <div className={styles.sidebarTitleGroup}>
              <h3>{heading || "Your downloads"}</h3>
              <span className={styles.signedIn}>Signed in</span>
            </div>
            <button type="button" className={styles.closeButton} onClick={() => setSidebarOpen(false)} aria-label="Close sidebar">
              <CloseGlyph />
            </button>
          </div>
          <div className={styles.sidebarContent}>
            <p className={styles.sidebarIntro}>{welcomeMessage || "Thanks for your purchase."}</p>
            {assetRows.map((asset) => (
              <article className={styles.sidebarAsset} key={`sidebar-${asset.id}`}>
                <span className={`${styles.sidebarFileIcon} ${asset.kind === "IMAGE" ? styles.sidebarLinkIcon : ""}`}>
                  {asset.typeLabel}
                </span>
                <div className={styles.sidebarAssetInfo}>
                  <strong>{asset.name}</strong>
                  <span>{asset.accessText}</span>
                  {asset.expired ? <small>Expired on 6 Dec 2026</small> : accessExpiry !== "Never" && <small>Expires in {accessExpiry}</small>}
                </div>
                <button
                  type="button"
                  className={asset.expired ? styles.sidebarExpiredAction : styles.sidebarPrimaryAction}
                  disabled={asset.expired}
                  onClick={() => setLastAction("Download preview")}
                >
                  {asset.expired ? "Expired" : <><DownloadGlyph /> Download</>}
                </button>
              </article>
            ))}
            {lastAction && <div className={styles.previewFeedback}>{lastAction} interaction preview</div>}
          </div>
        </aside>
      </div>
      <p className={styles.previewCaption}>Select a Download button to preview the sliding vault sidebar.</p>
    </section>
  );
}

export default function Settings() {
  const savedSettings = useLoaderData();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fetcher = useFetcher();
  const [accent, setAccent] = useState(savedSettings.accentColor);
  const [layout, setLayout] = useState(savedSettings.libraryLayout);
  const [heading, setHeading] = useState(savedSettings.portalHeaderText);
  const [welcomeMessage, setWelcomeMessage] = useState(savedSettings.welcomeMessage);
  const [accessLimit, setAccessLimit] = useState(savedSettings.defaultMaxDownloads == null ? "Unlimited" : String(savedSettings.defaultMaxDownloads));
  const [accessExpiry, setAccessExpiry] = useState(savedSettings.defaultExpiryDays == null
    ? "Never"
    : expiryLabelForDays(savedSettings.defaultExpiryDays));
  const [saveMessage, setSaveMessage] = useState("");
  const actionData = fetcher.data;

  const handleSave = (event) => {
    event.preventDefault();
    setSaveMessage("");
    const formData = new FormData();
    formData.set("portalHeaderText", heading);
    formData.set("welcomeMessage", welcomeMessage);
    formData.set("accentColor", accent);
    formData.set("libraryLayout", layout);
    formData.set("defaultMaxDownloads", accessLimit);
    formData.set("defaultExpiryDays", EXPIRY_OPTIONS.find((option) => option.label === accessExpiry)?.days ?? "");
    fetcher.submit(formData, { method: "post" });
  };

  const isSaving = fetcher.state !== "idle";

  useEffect(() => {
    if (actionData?.success) setSaveMessage("Changes saved and ready for your storefront.");
    else if (actionData?.error) setSaveMessage(actionData.error);
  }, [actionData]);

  return (
    <div className={styles.pageContainer}>
      <main className={styles.mainContent}>
        <header className={styles.pageHeader}>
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
            <div>
              <h1 className={styles.pageTitle}>Settings</h1>
              <p className={styles.pageSubtitle}>How your library looks and the default rules for buyers.</p>
            </div>
          </div>
          <button className={styles.saveButton} type="button" onClick={handleSave} disabled={isSaving}>
            {isSaving ? "Saving…" : "Save changes"}
          </button>
        </header>

        <form className={styles.settingsSections} onSubmit={handleSave}>
          <section className={styles.settingsCard} aria-labelledby="branding-title">
            <div className={styles.brandingControls}>
              <h2 className={styles.sectionTitle} id="branding-title">Branding</h2>

              <fieldset className={styles.controlGroup}>
                <legend className={styles.fieldLabel}>Accent color</legend>
                <div className={styles.colorOptions}>
                  {ACCENT_COLORS.map((color) => (
                    <button
                      key={color.value}
                      type="button"
                      className={`${styles.colorChoice} ${accent === color.value ? styles.colorChoiceSelected : ""}`}
                      style={{ "--swatch": color.value }}
                      onClick={() => setAccent(color.value)}
                      aria-label={`${color.label} accent color`}
                      aria-pressed={accent === color.value}
                    />
                  ))}
                </div>
              </fieldset>

              <fieldset className={styles.controlGroup}>
                <legend className={styles.fieldLabel}>Layout</legend>
                <div className={styles.segmentedControl}>
                  <button type="button" className={layout === "list" ? styles.segmentSelected : styles.segment} onClick={() => setLayout("list")} aria-pressed={layout === "list"}>List</button>
                  <button type="button" className={layout === "cards" ? styles.segmentSelected : styles.segment} onClick={() => setLayout("cards")} aria-pressed={layout === "cards"}>Cards</button>
                </div>
              </fieldset>

              <div className={styles.controlGroup}>
                <label className={styles.fieldLabel} htmlFor="preview-heading">Page heading</label>
                <input id="preview-heading" className={styles.textInput} value={heading} onChange={(event) => setHeading(event.target.value)} maxLength={60} />
              </div>

              <div className={styles.controlGroup}>
                <label className={styles.fieldLabel} htmlFor="preview-welcome">Welcome message</label>
                <textarea id="preview-welcome" className={styles.textArea} value={welcomeMessage} onChange={(event) => setWelcomeMessage(event.target.value)} rows={3} maxLength={180} />
              </div>
            </div>

            <LivePreview
              accent={accent}
              layout={layout}
              heading={heading}
              welcomeMessage={welcomeMessage}
              accessLimit={accessLimit}
              accessExpiry={accessExpiry}
            />
          </section>

          <section className={`${styles.settingsCard} ${styles.accessCard}`} aria-labelledby="default-access-title">
            <div className={styles.accessHeading}>
              <h2 className={styles.sectionTitle} id="default-access-title">Default access</h2>
              <p>Applies to existing and new assets using Default access. Custom access rules stay unchanged.</p>
            </div>
            <div className={styles.accessFields}>
              <div className={styles.controlGroup}>
                <label className={styles.fieldLabel} htmlFor="access-limit">Downloads per buyer</label>
                <select id="access-limit" className={styles.selectInput} value={accessLimit} onChange={(event) => setAccessLimit(event.target.value)}>
                  <option value="1">1</option>
                  <option value="2">2</option>
                  <option value="3">3</option>
                  <option value="5">5</option>
                  <option value="10">10</option>
                  <option value="20">20</option>
                  <option value="50">50</option>
                  <option value="Unlimited">Unlimited</option>
                </select>
              </div>
              <div className={styles.controlGroup}>
                <label className={styles.fieldLabel} htmlFor="access-expiry">Expire</label>
                <select id="access-expiry" className={styles.selectInput} value={accessExpiry} onChange={(event) => setAccessExpiry(event.target.value)}>
                  {EXPIRY_OPTIONS.map((option) => (
                    <option key={option.label} value={option.label}>{option.label}</option>
                  ))}
                </select>
              </div>
            </div>
          </section>
          {saveMessage && (
            <p className={actionData?.success ? styles.saveSuccess : styles.saveError} role="status">
              {saveMessage}
            </p>
          )}
        </form>
      </main>
    </div>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => boundary.headers(headersArgs);
