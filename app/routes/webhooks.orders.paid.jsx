import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import crypto from "crypto";

export const action = async ({ request }) => {
  const { topic, shop, payload } = await authenticate.webhook(request);

  if (topic !== "ORDERS_PAID") {
    return new Response("Unhandled topic", { status: 404 });
  }

  const order = payload;
  const customerEmail =
    order.email || order.contact_email || order.customer?.email || null;
  const orderId = String(order.id);
  const settings = await prisma.shopSettings.findUnique({ where: { shop } });
  const defaultMaxDownloads =
    settings?.defaultMaxDownloads !== undefined ? settings.defaultMaxDownloads : 5;
  const defaultExpiryDays = settings?.defaultExpiryDays ?? null;

  for (const lineItem of order.line_items || []) {
    if (!lineItem.product_id) continue;
    const shopifyProductId = `gid://shopify/Product/${lineItem.product_id}`;
    const shopifyVariantId = lineItem.variant_id
      ? `gid://shopify/ProductVariant/${lineItem.variant_id}`
      : null;

    // 1. V2 Multi-Asset & Multi-Product/Variant Links
    const productLinks = await prisma.assetProductLink.findMany({
      where: {
        shop,
        productId: shopifyProductId,
        OR: [
          { variantId: null },
          ...(shopifyVariantId ? [{ variantId: shopifyVariantId }] : []),
        ],
      },
      include: {
        asset: {
          select: {
            id: true,
            accessMode: true,
            maxDownloads: true,
            expiryDays: true,
          },
        },
      },
    });

    const seenAssetIds = new Set();
    for (const link of productLinks) {
      const asset = link.asset;
      if (!asset || seenAssetIds.has(asset.id)) continue;
      seenAssetIds.add(asset.id);

      // Idempotency guard against Shopify webhook retries
      const existingToken = await prisma.downloadToken.findFirst({
        where: { orderId, assetId: asset.id },
        select: { id: true },
      });
      if (existingToken) continue;

      const maxDownloads =
        asset.accessMode === "custom" ? asset.maxDownloads : defaultMaxDownloads;
      const expiryDays =
        asset.accessMode === "custom" ? asset.expiryDays : defaultExpiryDays;

      let expiresAt = null;
      if (expiryDays != null && expiryDays > 0) {
        expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + expiryDays);
      }

      const token = crypto.randomBytes(32).toString("hex");
      await prisma.downloadToken.create({
        data: {
          customerEmail,
          orderId,
          assetId: asset.id,
          token,
          expiresAt,
          maxDownloads,
          downloadCount: 0,
          saleAmount: lineItem.price,
          currency: order.currency,
        },
      });
    }

    // 2. V1 Backward-Compatible AssetGroup Lookup
    const assetGroup = await prisma.assetGroup.findFirst({
      where: {
        shop,
        productId: shopifyProductId,
      },
    });

    if (assetGroup) {
      const existingGroupToken = await prisma.downloadToken.findFirst({
        where: { orderId, groupId: assetGroup.id },
        select: { id: true },
      });
      if (!existingGroupToken) {
        const token = crypto.randomBytes(32).toString("hex");
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 7);

        await prisma.downloadToken.create({
          data: {
            customerEmail,
            orderId,
            groupId: assetGroup.id,
            token,
            expiresAt,
            maxDownloads: assetGroup.accessLimit,
            downloadCount: 0,
            saleAmount: lineItem.price,
            currency: order.currency,
          },
        });
      }
    }
  }

  return new Response("OK", { status: 200 });
};
