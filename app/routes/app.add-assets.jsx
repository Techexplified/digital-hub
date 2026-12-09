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
import styles from "../components/app.add-assets.module.css";

const MAX_FILES = 20;
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;

const formatStoreDefaultSummary = (maxDownloads, expiryDays) => {
  const dl = maxDownloads != null ? `${maxDownloads} downloads` : "Unlimited downloads";
  const exp = expiryDays != null ? `expires in ${expiryDays} days` : "never expires";
  return `Store default · ${dl}, ${exp}`;
};

const formatBytes = (bytes) => {
  if (!bytes) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
};

const getFileBadge = (asset) => {
  if (asset.kind === "link") return "LINK";
  const parts = (asset.name || "").split(".");
  return parts.length > 1 ? parts[parts.length - 1].toUpperCase().slice(0, 4) : "FILE";
};

const PASTEL_PALETTE = [
  "#fde68a",
  "#fbcfe8",
  "#a7f3d0",
  "#bae6fd",
  "#c7d2fe",
  "#ddd6fe",
  "#e5e7eb",
];

const getPastelColor = (id) => {
  const hash = (id || "").split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return PASTEL_PALETTE[hash % PASTEL_PALETTE.length];
};

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  const [settings, graphqlResult] = await Promise.all([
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
        query AddAssetProducts {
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
        console.error("Failed to fetch Shopify products for Add Asset:", err);
        return null;
      }),
  ]);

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

  return {
    products,
    currencyCode,
    storeDefaults: {
      maxDownloads: settings?.defaultMaxDownloads !== undefined ? settings.defaultMaxDownloads : 5,
      expiryDays: settings?.defaultExpiryDays ?? null,
    },
  };
};

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "create_product") {
    const title = String(formData.get("title") || "").trim();
    const priceRaw = String(formData.get("price") || "0").trim();
    const price = /^\d+(\.\d{1,2})?$/.test(priceRaw) ? priceRaw : "0.00";
    const status = formData.get("status") === "DRAFT" ? "DRAFT" : "ACTIVE";

    if (!title) {
      return { intent: "create_product", success: false, error: "Product name is required." };
    }

    try {
      const createRes = await admin.graphql(
        `#graphql
        mutation CreateDigitalProductQuick($product: ProductCreateInput!) {
          productCreate(product: $product) {
            product {
              id
              title
              status
              variants(first: 1) {
                edges {
                  node {
                    id
                    title
                    price
                  }
                }
              }
            }
            userErrors {
              field
              message
            }
          }
        }`,
        {
          variables: {
            product: {
              title,
              status,
              tags: ["digital"],
            },
          },
        },
      );

      const createJson = await createRes.json();
      const userErrors = createJson?.data?.productCreate?.userErrors || [];
      if (createJson?.errors?.length || userErrors.length > 0) {
        return {
          intent: "create_product",
          success: false,
          error:
            userErrors[0]?.message ||
            createJson?.errors?.[0]?.message ||
            "Failed to create product.",
        };
      }

      const created = createJson.data.productCreate.product;
      const defaultVariant = created.variants?.edges?.[0]?.node;

      if (defaultVariant?.id) {
        await admin.graphql(
          `#graphql
          mutation SetDigitalProductVariant($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
            productVariantsBulkUpdate(productId: $productId, variants: $variants) {
              userErrors {
                field
                message
              }
            }
          }`,
          {
            variables: {
              productId: created.id,
              variants: [
                {
                  id: defaultVariant.id,
                  price,
                  inventoryItem: { requiresShipping: false },
                },
              ],
            },
          },
        );
      }

      return {
        intent: "create_product",
        success: true,
        product: {
          id: created.id,
          title: created.title,
          status: created.status,
          imageUrl: null,
          variantCount: 1,
          variants: defaultVariant
            ? [{ id: defaultVariant.id, title: defaultVariant.title, price }]
            : [],
        },
      };
    } catch (err) {
      console.error("Create product error:", err);
      return {
        intent: "create_product",
        success: false,
        error: "Could not create product in Shopify.",
      };
    }
  }

  if (intent === "save_assets") {
    try {
      const assetsMetadata = JSON.parse(String(formData.get("assets") || "[]"));
      const linksRaw = JSON.parse(String(formData.get("links") || "[]"));
      const accessMode = formData.get("accessMode") === "custom" ? "custom" : "default";
      const customMaxRaw = String(formData.get("maxDownloads") || "").trim();
      const customExpiryRaw = String(formData.get("expiryDays") || "").trim();

      if (!Array.isArray(assetsMetadata) || assetsMetadata.length === 0) {
        return { intent: "save_assets", success: false, error: "Please add at least one file or link." };
      }

      const settings = await prisma.shopSettings.findUnique({ where: { shop } });
      const defaultMax = settings?.defaultMaxDownloads !== undefined ? settings.defaultMaxDownloads : 5;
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

      // Deduplicate product/variant links
      const seenLinks = new Set();
      const uniqueLinks = [];
      for (const link of Array.isArray(linksRaw) ? linksRaw : []) {
        if (!link?.productId) continue;
        const key = `${link.productId}::${link.variantId || ""}`;
        if (seenLinks.has(key)) continue;
        seenLinks.add(key);
        uniqueLinks.push({
          productId: String(link.productId),
          variantId: link.variantId ? String(link.variantId) : null,
          productTitle: link.productTitle ? String(link.productTitle) : null,
          variantTitle: link.variantTitle ? String(link.variantTitle) : null,
        });
      }

      // Read file buffers before starting DB transaction
      const preparedAssets = [];
      for (let i = 0; i < assetsMetadata.length; i++) {
        const meta = assetsMetadata[i];
        if (meta.kind === "file") {
          const uploadedFile = formData.get(`file-${i}`);
          if (!uploadedFile || typeof uploadedFile.arrayBuffer !== "function") {
            return { intent: "save_assets", success: false, error: `The file "${String(meta.name || "Untitled file")}" is missing. Please select it again.` };
          }
          if (uploadedFile.size >= MAX_FILE_SIZE_BYTES) {
            return { intent: "save_assets", success: false, error: `Each file must be smaller than 10 MB. "${String(meta.name || uploadedFile.name || "File")}" is too large.` };
          }

          const arrayBuffer = await uploadedFile.arrayBuffer();
          // eslint-disable-next-line no-undef
          const fileData = Buffer.from(arrayBuffer);
          if (fileData.length >= MAX_FILE_SIZE_BYTES) {
            return { intent: "save_assets", success: false, error: `Each file must be smaller than 10 MB. "${String(meta.name || uploadedFile.name || "File")}" is too large.` };
          }
          preparedAssets.push({
            shop,
            type: "file",
            name: String(uploadedFile.name || meta.name || "Untitled file"),
            fileName: String(uploadedFile.name || meta.name || "Untitled file"),
            size: fileData.length,
            mimeType: meta.mimeType ? String(meta.mimeType) : null,
            fileData,
            accessMode,
            maxDownloads: parsedMax,
            expiryDays: parsedExpiry,
          });
        } else {
          preparedAssets.push({
            shop,
            type: "link",
            name: String(meta.name || meta.url || "External link"),
            url: String(meta.url || ""),
            linkName: String(meta.name || meta.url || "External link"),
            instructions: meta.instructions ? String(meta.instructions) : null,
            accessMode,
            maxDownloads: parsedMax,
            expiryDays: parsedExpiry,
          });
        }
      }

      const createdAssets = [];
      for (const assetInput of preparedAssets) {
        const created = await prisma.asset.create({
          data: {
            ...assetInput,
            ...(uniqueLinks.length > 0
              ? {
                  productLinks: {
                    create: uniqueLinks.map((lnk) => ({
                      shop,
                      productId: lnk.productId,
                      variantId: lnk.variantId,
                      productTitle: lnk.productTitle,
                      variantTitle: lnk.variantTitle,
                    })),
                  },
                }
              : {}),
          },
          select: { id: true },
        });
        createdAssets.push(created.id);
      }

      return {
        intent: "save_assets",
        success: true,
        count: createdAssets.length,
        firstAssetName: preparedAssets[0]?.name || "Asset",
        isLive: uniqueLinks.length > 0,
      };
    } catch (err) {
      console.error("Save assets error:", err);
      return { intent: "save_assets", success: false, error: "Failed to save assets." };
    }
  }

  return { success: false, error: "Unknown action" };
};

const BackIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="15 18 9 12 15 6" />
  </svg>
);

const UploadIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="17 8 12 3 7 8" />
    <line x1="12" y1="3" x2="12" y2="15" />
  </svg>
);

const CheckIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const SearchIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

const TagIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
    <line x1="7" y1="7" x2="7.01" y2="7" />
  </svg>
);

export default function AddAssets() {
  const shopify = useAppBridge();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { products: initialProducts, currencyCode, storeDefaults } = useLoaderData();

  const saveFetcher = useFetcher();
  const createProductFetcher = useFetcher();
  const fileInputRef = useRef(null);

  const [activeStep, setActiveStep] = useState(1);
  const [completedSteps, setCompletedSteps] = useState({ 1: false, 2: false });

  // Step 1: Files & Links
  const [sourceTab, setSourceTab] = useState("files");
  const [isDragging, setIsDragging] = useState(false);
  const [stagedAssets, setStagedAssets] = useState([]);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkName, setLinkName] = useState("");
  const [linkInstructions, setLinkInstructions] = useState("");

  // Step 2: Products & Variants
  const [productList, setProductList] = useState(initialProducts);
  const [productSearch, setProductSearch] = useState("");
  // Map of productId -> { wholeProduct: boolean, variantIds: string[] }
  const [selections, setSelections] = useState({});
  const [expandedVariantProductId, setExpandedVariantProductId] = useState(null);

  // New Digital Product Modal
  const [isProductModalOpen, setIsProductModalOpen] = useState(false);
  const [newProductTitle, setNewProductTitle] = useState("");
  const [newProductPrice, setNewProductPrice] = useState("19.00");
  const [newProductStatus, setNewProductStatus] = useState("ACTIVE");
  const [modalError, setModalError] = useState("");

  // Step 3: Access Control
  const [accessMode, setAccessMode] = useState("default");
  const [customMaxDownloads, setCustomMaxDownloads] = useState(
    storeDefaults.maxDownloads != null ? String(storeDefaults.maxDownloads) : "",
  );
  const [customExpiryDays, setCustomExpiryDays] = useState(
    storeDefaults.expiryDays != null ? String(storeDefaults.expiryDays) : "",
  );

  const isSaving = saveFetcher.state !== "idle";
  const isCreatingProduct = createProductFetcher.state !== "idle";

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

  // Handle New Product creation response
  useEffect(() => {
    const res = createProductFetcher.data;
    if (!res || res.intent !== "create_product") return;

    if (res.success && res.product) {
      setProductList((prev) => {
        if (prev.some((p) => p.id === res.product.id)) return prev;
        return [res.product, ...prev];
      });
      setSelections((prev) => ({
        ...prev,
        [res.product.id]: { wholeProduct: true, variantIds: [] },
      }));
      setIsProductModalOpen(false);
      setNewProductTitle("");
      setNewProductPrice("19.00");
      setNewProductStatus("ACTIVE");
      setModalError("");
      showToast(`Created "${res.product.title}"`);
    } else if (res.error) {
      setModalError(res.error);
    }
  }, [createProductFetcher.data, showToast]);

  // Handle Save Assets response
  useEffect(() => {
    const res = saveFetcher.data;
    if (!res || res.intent !== "save_assets") return;

    if (res.success) {
      showToast(res.count > 1 ? `${res.count} assets saved!` : "Asset saved!");
      navigate(
        buildAppUrl("/app/dashboard", searchParams, {
          saved: res.firstAssetName || "",
          savedCount: res.count || 1,
          savedLive: res.isLive ? "1" : "0",
        }),
      );
    } else if (res.error) {
      showToast(res.error);
    }
  }, [saveFetcher.data, navigate, searchParams, showToast]);

  const addFilesToStage = (fileList) => {
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;

    const acceptedFiles = incoming.filter((file) => file.size < MAX_FILE_SIZE_BYTES);
    const oversizedCount = incoming.length - acceptedFiles.length;
    if (oversizedCount > 0) {
      showToast(`${oversizedCount === 1 ? "A file is" : `${oversizedCount} files are`} too large. Each file must be smaller than 10 MB.`);
    }
    if (acceptedFiles.length === 0) return;

    setStagedAssets((prev) => {
      const existingFileCount = prev.filter((a) => a.kind === "file").length;
      const availableSlots = Math.max(0, MAX_FILES - existingFileCount);
      if (availableSlots === 0) {
        showToast(`Maximum ${MAX_FILES} files can be uploaded at once.`);
        return prev;
      }

      const toAdd = acceptedFiles.slice(0, availableSlots).map((file) => ({
        id: `${file.name}-${file.size}-${Date.now()}-${Math.random()}`,
        kind: "file",
        name: file.name,
        size: file.size,
        mimeType: file.type || "application/octet-stream",
        fileObject: file,
      }));

      if (acceptedFiles.length > availableSlots) {
        showToast(`Only added ${availableSlots} file(s) (limit ${MAX_FILES}).`);
      }

      return [...prev, ...toAdd];
    });
  };

  const handleAddLinkItem = () => {
    const trimmedUrl = linkUrl.trim();
    if (!trimmedUrl) return false;
    const displayName = linkName.trim() || trimmedUrl;

    setStagedAssets((prev) => [
      ...prev,
      {
        id: `link-${Date.now()}-${Math.random()}`,
        kind: "link",
        name: displayName,
        url: trimmedUrl,
        instructions: linkInstructions.trim(),
      },
    ]);
    setLinkUrl("");
    setLinkName("");
    setLinkInstructions("");
    return true;
  };

  const handleRemoveStaged = (id) => {
    setStagedAssets((prev) => prev.filter((item) => item.id !== id));
  };

  const handleStep1Continue = () => {
    if (sourceTab === "link" && linkUrl.trim()) {
      handleAddLinkItem();
    } else if (stagedAssets.length === 0) {
      return;
    }
    setCompletedSteps((prev) => ({ ...prev, 1: true }));
    setActiveStep(2);
  };

  const toggleWholeProduct = (product) => {
    setSelections((prev) => {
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
    setSelections((prev) => {
      const current = prev[product.id];
      let nextIds = [];

      if (current?.wholeProduct) {
        // Switching from "all variants" to specific selection: uncheck the clicked one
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

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return productList;
    return productList.filter((p) => p.title.toLowerCase().includes(q));
  }, [productList, productSearch]);

  const selectedLinksPayload = useMemo(() => {
    const list = [];
    for (const product of productList) {
      const sel = selections[product.id];
      if (!sel) continue;
      if (sel.wholeProduct) {
        list.push({
          productId: product.id,
          productTitle: product.title,
          variantId: null,
          variantTitle: null,
        });
      } else {
        for (const vId of sel.variantIds) {
          const v = product.variants.find((item) => item.id === vId);
          list.push({
            productId: product.id,
            productTitle: product.title,
            variantId: vId,
            variantTitle: v?.title || null,
          });
        }
      }
    }
    return list;
  }, [productList, selections]);

  const selectedProductsCount = Object.keys(selections).length;

  const step1Summary = useMemo(() => {
    if (stagedAssets.length === 0) return "No files or links added";
    return stagedAssets.map((a) => a.name).join(", ");
  }, [stagedAssets]);

  const step2Summary = useMemo(() => {
    if (selectedProductsCount === 0) return "No products linked";
    const names = [];
    for (const product of productList) {
      const sel = selections[product.id];
      if (!sel) continue;
      if (sel.wholeProduct) {
        names.push(product.title);
      } else {
        names.push(`${product.title} (${sel.variantIds.length} variants)`);
      }
    }
    return names.join(", ");
  }, [productList, selections, selectedProductsCount]);

  const handleStep2Continue = () => {
    setCompletedSteps((prev) => ({ ...prev, 2: true }));
    setActiveStep(3);
  };

  const handleCreateProductSubmit = (e) => {
    e.preventDefault();
    setModalError("");
    createProductFetcher.submit(
      {
        intent: "create_product",
        title: newProductTitle,
        price: newProductPrice,
        status: newProductStatus,
      },
      {
        method: "POST",
        action: currentEmbeddedAction("/app/add-assets", searchParams),
      },
    );
  };

  const handleSaveAssets = () => {
    if (stagedAssets.length === 0) {
      setActiveStep(1);
      return;
    }

    const formData = new FormData();
    formData.append("intent", "save_assets");
    formData.append(
      "assets",
      JSON.stringify(
        stagedAssets.map((a) =>
          a.kind === "file"
            ? { kind: "file", name: a.name, size: a.size, mimeType: a.mimeType }
            : { kind: "link", name: a.name, url: a.url, instructions: a.instructions },
        ),
      ),
    );
    stagedAssets.forEach((a, idx) => {
      if (a.kind === "file" && a.fileObject) {
        formData.append(`file-${idx}`, a.fileObject);
      }
    });
    formData.append("links", JSON.stringify(selectedLinksPayload));
    formData.append("accessMode", accessMode);
    formData.append("maxDownloads", customMaxDownloads);
    formData.append("expiryDays", customExpiryDays);

    saveFetcher.submit(formData, {
      method: "POST",
      encType: "multipart/form-data",
      action: currentEmbeddedAction("/app/add-assets", searchParams),
    });
  };

  const canContinueStep1 =
    stagedAssets.length > 0 || (sourceTab === "link" && linkUrl.trim().length > 0);

  const storeDefaultLabel = formatStoreDefaultSummary(
    storeDefaults.maxDownloads,
    storeDefaults.expiryDays,
  );

  const currencyPrefix = currencyCode === "USD" ? "$" : `${currencyCode} `;

  return (
    <div className={styles.pageContainer}>
      <div className={styles.wrapper}>
        <header className={styles.topHeader}>
          <button
            type="button"
            className={styles.backButton}
            onClick={() => navigate(buildAppUrl("/app/dashboard", searchParams))}
            aria-label="Back to dashboard"
          >
            <BackIcon />
          </button>
          <h1 className={styles.pageTitle}>Add asset</h1>
        </header>

        <div className={styles.stepsStack}>
          {/* STEP 1 */}
          {activeStep === 1 ? (
            <section className={`${styles.stepCard} ${styles.stepCardActive}`}>
              <div className={styles.stepHeaderRow}>
                <span className={`${styles.stepNumber} ${styles.stepNumberActive}`}>1</span>
                <div className={styles.stepHeaderText}>
                  <h2 className={styles.stepTitle}>Add files or a link</h2>
                  <p className={styles.stepSubtitle}>Upload files or paste a link</p>
                </div>
              </div>

              <div className={styles.segmentedControl} role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === "files"}
                  className={`${styles.segmentBtn} ${
                    sourceTab === "files" ? styles.segmentBtnActive : ""
                  }`}
                  onClick={() => setSourceTab("files")}
                >
                  Files
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === "link"}
                  className={`${styles.segmentBtn} ${
                    sourceTab === "link" ? styles.segmentBtnActive : ""
                  }`}
                  onClick={() => setSourceTab("link")}
                >
                  Link
                </button>
              </div>

              {sourceTab === "files" ? (
                <div
                  className={`${styles.dropzone} ${isDragging ? styles.dropzoneDragging : ""}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    addFilesToStage(e.dataTransfer.files);
                  }}
                >
                  <div className={styles.dropzoneLeft}>
                    <div className={styles.dropzoneIconBox}>
                      <UploadIcon />
                    </div>
                    <div>
                      <p className={styles.dropzoneTitle}>Drop files or browse</p>
                      <p className={styles.dropzoneSubtitle}>Up to 20 files, less than 10 MB each</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={styles.browseBtn}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    Browse
                  </button>
                </div>
              ) : (
                <div className={styles.linkForm}>
                  <div className={styles.linkGrid}>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="link-url" className={styles.fieldLabel}>
                        URL
                      </label>
                      <input
                        id="link-url"
                        type="url"
                        className={styles.input}
                        placeholder="https://notion.so/your-page"
                        value={linkUrl}
                        onChange={(e) => setLinkUrl(e.target.value)}
                      />
                    </div>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="link-name" className={styles.fieldLabel}>
                        Link name
                      </label>
                      <input
                        id="link-name"
                        type="text"
                        className={styles.input}
                        placeholder="e.g. Focus Course"
                        value={linkName}
                        onChange={(e) => setLinkName(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className={styles.linkActionsRow}>
                    <input
                      type="text"
                      className={styles.input}
                      placeholder="Optional buyer instructions (e.g. Sign in with checkout email)"
                      value={linkInstructions}
                      onChange={(e) => setLinkInstructions(e.target.value)}
                    />
                    <button
                      type="button"
                      className={styles.browseBtn}
                      onClick={handleAddLinkItem}
                      disabled={!linkUrl.trim()}
                    >
                      + Add link
                    </button>
                  </div>
                </div>
              )}

              {stagedAssets.length > 0 && (
                <div className={styles.stagedList}>
                  {stagedAssets.map((item) => (
                    <div key={item.id} className={styles.stagedRow}>
                      <div className={styles.stagedLeft}>
                        <span className={styles.stagedBadge}>{getFileBadge(item)}</span>
                        <div className={styles.stagedInfo}>
                          <span className={styles.stagedName}>{item.name}</span>
                          <span className={styles.stagedMeta}>
                            {item.kind === "file" ? formatBytes(item.size) : item.url}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className={styles.removeBtn}
                        onClick={() => handleRemoveStaged(item.id)}
                        aria-label={`Remove ${item.name}`}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className={styles.stepFooterRight}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={!canContinueStep1}
                  onClick={handleStep1Continue}
                >
                  Continue
                </button>
              </div>
            </section>
          ) : (
            <section className={styles.stepCardCollapsed}>
              <div className={styles.collapsedLeft}>
                <span className={`${styles.stepNumber} ${styles.stepNumberDone}`}>
                  <CheckIcon />
                </span>
                <div className={styles.stepHeaderText}>
                  <h2 className={styles.stepTitle}>Add files or a link</h2>
                  <p className={styles.stepSubtitle}>{step1Summary}</p>
                </div>
              </div>
              <button
                type="button"
                className={styles.editLinkBtn}
                onClick={() => setActiveStep(1)}
              >
                Edit
              </button>
            </section>
          )}

          {/* STEP 2 */}
          {activeStep === 2 ? (
            <section className={`${styles.stepCard} ${styles.stepCardActive}`}>
              <div className={styles.stepHeaderRow}>
                <span className={`${styles.stepNumber} ${styles.stepNumberActive}`}>2</span>
                <div className={styles.stepHeaderText}>
                  <h2 className={styles.stepTitle}>Link to products</h2>
                  <p className={styles.stepSubtitle}>{step1Summary}</p>
                </div>
              </div>

              <div className={styles.productToolbar}>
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
                <button
                  type="button"
                  className={styles.createProductBtn}
                  onClick={() => {
                    setModalError("");
                    setIsProductModalOpen(true);
                  }}
                >
                  + Create new digital product
                </button>
              </div>

              <div className={styles.productListBox}>
                {filteredProducts.length === 0 ? (
                  <div className={styles.emptyProductList}>
                    No products match &ldquo;{productSearch}&rdquo;.
                  </div>
                ) : (
                  filteredProducts.map((product) => {
                    const sel = selections[product.id];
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
                                className={styles.productThumbImg}
                              />
                            ) : (
                              <span
                                className={styles.productThumbFallback}
                                style={{ backgroundColor: getPastelColor(product.id) }}
                              />
                            )}
                            <span className={styles.productMetaCol}>
                              <span className={styles.productTitle}>{product.title}</span>
                              <span className={styles.productSubmeta}>
                                {product.variantCount}{" "}
                                {product.variantCount === 1 ? "variant" : "variants"}
                                {product.status === "DRAFT" ? " · Draft" : ""}
                                {product.status === "ARCHIVED" ? " · Archived" : ""}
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

              <div className={styles.stepFooterBetween}>
                <span className={styles.selectionCount}>
                  {selectedProductsCount}{" "}
                  {selectedProductsCount === 1 ? "product" : "products"} selected
                </span>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={handleStep2Continue}
                >
                  Continue
                </button>
              </div>
            </section>
          ) : completedSteps[2] ? (
            <section className={styles.stepCardCollapsed}>
              <div className={styles.collapsedLeft}>
                <span className={`${styles.stepNumber} ${styles.stepNumberDone}`}>
                  <CheckIcon />
                </span>
                <div className={styles.stepHeaderText}>
                  <h2 className={styles.stepTitle}>Link to products</h2>
                  <p className={styles.stepSubtitle}>{step2Summary}</p>
                </div>
              </div>
              <button
                type="button"
                className={styles.editLinkBtn}
                onClick={() => setActiveStep(2)}
              >
                Edit
              </button>
            </section>
          ) : (
            <section className={styles.stepCardCollapsed}>
              <div className={styles.collapsedLeft}>
                <span className={`${styles.stepNumber} ${styles.stepNumberIdle}`}>2</span>
                <div className={styles.stepHeaderText}>
                  <h2 className={styles.stepTitleMuted}>Link to products</h2>
                  <p className={styles.stepSubtitle}>Choose which products unlock this asset</p>
                </div>
              </div>
            </section>
          )}

          {/* STEP 3 */}
          {activeStep === 3 ? (
            <section className={`${styles.stepCard} ${styles.stepCardActive}`}>
              <div className={styles.stepHeaderRow}>
                <span className={`${styles.stepNumber} ${styles.stepNumberActive}`}>3</span>
                <div className={styles.stepHeaderText}>
                  <h2 className={styles.stepTitle}>Access</h2>
                  <p className={styles.stepSubtitle}>{storeDefaultLabel}</p>
                </div>
              </div>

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
                    <label htmlFor="custom-downloads" className={styles.accessTileLabel}>
                      DOWNLOADS
                    </label>
                    <input
                      id="custom-downloads"
                      type="number"
                      min="1"
                      className={styles.accessTileInput}
                      placeholder="Unlimited"
                      value={customMaxDownloads}
                      onChange={(e) => setCustomMaxDownloads(e.target.value)}
                    />
                  </div>
                  <div className={styles.accessInputTile}>
                    <label htmlFor="custom-expiry" className={styles.accessTileLabel}>
                      EXPIRES (DAYS)
                    </label>
                    <input
                      id="custom-expiry"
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

              <div className={styles.stepFooterRightGap}>
                <button
                  type="button"
                  className={styles.cancelButton}
                  onClick={() => navigate(buildAppUrl("/app/dashboard", searchParams))}
                  disabled={isSaving}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={handleSaveAssets}
                  disabled={isSaving}
                >
                  {isSaving ? "Saving..." : "Save asset"}
                </button>
              </div>
            </section>
          ) : (
            <section className={styles.stepCardCollapsed}>
              <div className={styles.collapsedLeft}>
                <span className={`${styles.stepNumber} ${styles.stepNumberIdle}`}>3</span>
                <div className={styles.stepHeaderText}>
                  <h2 className={styles.stepTitleMuted}>Access</h2>
                  <p className={styles.stepSubtitle}>{storeDefaultLabel}</p>
                </div>
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Hidden Multi-file Input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          addFilesToStage(e.target.files);
          e.target.value = "";
        }}
      />

      {/* New Digital Product Modal */}
      {isProductModalOpen && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-digital-product-title"
        >
          <div className={styles.modalCard}>
            <div className={styles.modalHeader}>
              <div className={styles.modalHeaderLeft}>
                <span className={styles.modalIconBox}>
                  <TagIcon />
                </span>
                <h2 id="new-digital-product-title" className={styles.modalTitle}>
                  New digital product
                </h2>
              </div>
              <button
                type="button"
                className={styles.modalCloseBtn}
                onClick={() => setIsProductModalOpen(false)}
                aria-label="Close modal"
              >
                ×
              </button>
            </div>

            <form onSubmit={handleCreateProductSubmit} className={styles.modalForm}>
              <div className={styles.fieldGroup}>
                <label htmlFor="new-product-name" className={styles.fieldLabel}>
                  Product name
                </label>
                <input
                  id="new-product-name"
                  type="text"
                  required
                  className={styles.input}
                  placeholder="e.g. Summer Planner"
                  value={newProductTitle}
                  onChange={(e) => setNewProductTitle(e.target.value)}
                />
              </div>

              <div className={styles.modalTwoCol}>
                <div className={styles.fieldGroup}>
                  <label htmlFor="new-product-price" className={styles.fieldLabel}>
                    Price
                  </label>
                  <div className={styles.priceInputWrap}>
                    <span className={styles.pricePrefix}>{currencyPrefix}</span>
                    <input
                      id="new-product-price"
                      type="number"
                      step="0.01"
                      min="0"
                      className={styles.priceInput}
                      value={newProductPrice}
                      onChange={(e) => setNewProductPrice(e.target.value)}
                    />
                  </div>
                </div>
                <div className={styles.fieldGroup}>
                  <label htmlFor="new-product-status" className={styles.fieldLabel}>
                    Status
                  </label>
                  <select
                    id="new-product-status"
                    className={styles.selectInput}
                    value={newProductStatus}
                    onChange={(e) => setNewProductStatus(e.target.value)}
                  >
                    <option value="ACTIVE">Active</option>
                    <option value="DRAFT">Draft</option>
                  </select>
                </div>
              </div>

              <div className={styles.modalInfoBox}>
                Created in Shopify as a digital product. No shipping needed.
              </div>

              {modalError && <div className={styles.modalError}>{modalError}</div>}

              <div className={styles.modalFooter}>
                <button
                  type="button"
                  className={styles.cancelButton}
                  onClick={() => setIsProductModalOpen(false)}
                  disabled={isCreatingProduct}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={styles.primaryButton}
                  disabled={isCreatingProduct || !newProductTitle.trim()}
                >
                  {isCreatingProduct ? "Creating..." : "Create and select"}
                </button>
              </div>
            </form>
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
