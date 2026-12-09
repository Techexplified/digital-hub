import { useEffect, useState } from "react";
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
import styles from "../components/app.onboarding.module.css";

export const loader = async ({ request }) => {
  const { session, redirect } = await authenticate.admin(request);
  const shop = session.shop;

  const shopRecord = await prisma.shop.findUnique({
    where: { shop },
  });

  if (shopRecord?.onboardingCompleted) {
    throw redirect("/app/dashboard");
  }

  return {
    shop,
    apiKey:
      // eslint-disable-next-line no-undef
      process.env.SHOPIFY_API_KEY || "f322dd014f48f47595db27afbb2c497f",
  };
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  void formData.get("intent");

  await prisma.shop.upsert({
    where: { shop },
    update: { onboardingCompleted: true },
    create: { shop, onboardingCompleted: true },
  });

  return {
    success: true,
    redirectTo: "/app/dashboard",
  };
};

const PREVIEW_ASSETS = [
  {
    badge: "PDF",
    badgeTone: "pdf",
    title: "Summer Planner",
    meta: "3 downloads left",
    actionLabel: "Download",
    actionTone: "primary",
  },
  {
    badge: "LINK",
    badgeTone: "link",
    title: "Focus Course",
    meta: "Access for 30 days",
    actionLabel: "Open",
    actionTone: "secondary",
  },
  {
    badge: "MP3",
    badgeTone: "mp3",
    title: "Morning Audio",
    meta: "Unlimited",
    actionLabel: "Download",
    actionTone: "primary",
  },
];

const FEATURE_CARDS = [
  {
    number: "01",
    title: "Add files or links",
    description: "Up to 20 at once.",
    icon: "upload",
  },
  {
    number: "02",
    title: "Link to products",
    description: "Any product or variant.",
    icon: "link",
  },
  {
    number: "03",
    title: "Set access",
    description: "Download limits and expiry.",
    icon: "lock",
  },
];

const ArrowUpRightIcon = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <line x1="7" y1="17" x2="17" y2="7" />
    <polyline points="8 7 17 7 17 16" />
  </svg>
);

const ArrowRightIcon = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <line x1="5" y1="12" x2="19" y2="12" />
    <polyline points="12 5 19 12 12 19" />
  </svg>
);

const LockIcon = () => (
  <svg
    width="11"
    height="11"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

const CheckIcon = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const FEATURE_ICONS = {
  upload: (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  ),
  link: (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  ),
  lock: (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  ),
};

export default function Onboarding() {
  const shopify = useAppBridge();
  const navigate = useNavigate();
  const fetcher = useFetcher();
  const [searchParams] = useSearchParams();
  const { shop, apiKey } = useLoaderData();
  const [isLibraryOn, setIsLibraryOn] = useState(false);
  const [isCheckingLibrary, setIsCheckingLibrary] = useState(true);

  const isSubmitting = fetcher.state !== "idle";

  const handleOpenThemeEditor = () => {
    const storeHandle = shop.replace(/\.myshopify\.com$/i, "");
    const activateAppId = `${apiKey}/digital-library`;
    const themeEditorUrl = `https://admin.shopify.com/store/${storeHandle}/themes/current/editor?context=apps&activateAppId=${activateAppId}`;
    window.open(themeEditorUrl, "_blank", "noopener,noreferrer");
  };

  useEffect(() => {
    let isMounted = true;

    const checkLibraryActivation = async () => {
      try {
        const extensions = await shopify.app.extensions();
        const isActive = extensions.some((extension) =>
          extension.type === "theme_app_extension" &&
          extension.activations?.some((activation) =>
            activation.handle === "digital-library" &&
            activation.status === "active" &&
            activation.activations?.length > 0,
          ),
        );
        if (isMounted) setIsLibraryOn(isActive);
      } catch {
        // Keep onboarding usable if this App Bridge capability is unavailable.
      } finally {
        if (isMounted) setIsCheckingLibrary(false);
      }
    };

    checkLibraryActivation();
    const refreshOnReturn = () => {
      if (document.visibilityState === "visible") checkLibraryActivation();
    };
    document.addEventListener("visibilitychange", refreshOnReturn);
    window.addEventListener("focus", checkLibraryActivation);

    return () => {
      isMounted = false;
      document.removeEventListener("visibilitychange", refreshOnReturn);
      window.removeEventListener("focus", checkLibraryActivation);
    };
  }, [shopify]);

  const completeOnboarding = (intent) => {
    fetcher.submit(
      { intent },
      {
        method: "POST",
        action: currentEmbeddedAction("/app/onboarding", searchParams),
      },
    );
  };

  useEffect(() => {
    if (fetcher.data?.success) {
      try {
        shopify.toast.show("Digital Hub setup saved!");
      } catch {
        // App Bridge toast may be unavailable outside the admin iframe
      }
      const target = fetcher.data.redirectTo || "/app/dashboard";
      navigate(buildAppUrl(target, searchParams));
    }
  }, [fetcher.data, navigate, searchParams, shopify]);

  return (
    <div className={styles.pageContainer}>
      <div className={styles.wrapper}>
        <section className={styles.heroCard}>
          <div className={styles.heroLeft}>
            <div className={styles.welcomeBadge}>
              <span className={styles.welcomeDot} />
              <span>Welcome to Digital Hub</span>
            </div>

            <h1 className={styles.heroTitle}>Sell files buyers can&apos;t share.</h1>
            <p className={styles.heroSubtitle}>
              A secure library on your store. Buyers sign in to open what they bought.
            </p>

            <div className={styles.stepCard}>
              <div className={styles.stepHeader}>
                <div className={styles.stepTitleGroup}>
                  <span className={styles.stepLabel}>STEP 1</span>
                  <span className={styles.stepHeading}>Turn on your Digital Library</span>
                </div>

                <span
                  className={`${styles.statusPill} ${
                    isLibraryOn ? styles.statusOn : styles.statusOff
                  }`}
                >
                  <span className={styles.statusDot} />
                  {isCheckingLibrary ? "Checking" : isLibraryOn ? "On" : "Off"}
                </span>
              </div>

              <div className={styles.stepActions}>
                {isLibraryOn ? (
                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={() => completeOnboarding("add_asset")}
                    disabled={isSubmitting}
                  >
                    <span>Add your first asset</span>
                    <ArrowRightIcon />
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={handleOpenThemeEditor}
                    disabled={isSubmitting}
                  >
                    <span>Open theme editor</span>
                    <ArrowUpRightIcon />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className={styles.heroRight}>
            <div className={styles.previewFrame}>
              <div className={styles.browserWindow}>
                <div className={styles.browserBar}>
                  <div className={styles.browserDots} aria-hidden="true">
                    <span className={styles.browserDot} />
                    <span className={styles.browserDot} />
                    <span className={styles.browserDot} />
                  </div>
                  <span className={styles.browserUrl}>yourstore.com/my-downloads</span>
                </div>

                <div className={styles.browserBody}>
                  <div className={styles.downloadsHeader}>
                    <span className={styles.downloadsTitle}>Your downloads</span>
                    <span className={styles.signedInBadge}>
                      <LockIcon />
                      <span>Signed in</span>
                    </span>
                  </div>

                  <div className={styles.previewList}>
                    {PREVIEW_ASSETS.map((item) => (
                      <div key={item.title} className={styles.previewRow}>
                        <div className={styles.previewRowLeft}>
                          <span
                            className={`${styles.assetBadge} ${styles[`badge_${item.badgeTone}`]}`}
                          >
                            {item.badge}
                          </span>
                          <div className={styles.assetText}>
                            <span className={styles.assetTitle}>{item.title}</span>
                            <span className={styles.assetMeta}>{item.meta}</span>
                          </div>
                        </div>
                        <span
                          className={`${styles.previewBtn} ${
                            item.actionTone === "primary"
                              ? styles.previewBtnPrimary
                              : styles.previewBtnSecondary
                          }`}
                        >
                          {item.actionLabel}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className={styles.deliveryToast}>
                <span className={styles.deliveryIcon}>
                  <CheckIcon />
                </span>
                <div className={styles.deliveryText}>
                  <span className={styles.deliveryTitle}>Order #1043 delivered</span>
                  <span className={styles.deliverySub}>2 seconds after payment</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className={styles.featuresGrid} aria-label="How Digital Hub works">
          {FEATURE_CARDS.map((card) => (
            <div key={card.number} className={styles.featureCard}>
              <div className={styles.featureTop}>
                <div className={styles.featureIconBox}>{FEATURE_ICONS[card.icon]}</div>
                <span className={styles.featureNumber}>{card.number}</span>
              </div>
              <div className={styles.featureBody}>
                <h2 className={styles.featureTitle}>{card.title}</h2>
                <p className={styles.featureDescription}>{card.description}</p>
              </div>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
