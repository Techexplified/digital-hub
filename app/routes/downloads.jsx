import { authenticate } from "../shopify.server";
import prisma from "../db.server";

// Short-lived in-memory cache for customer email lookups (avoids repeated Admin GraphQL calls)
const customerEmailCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

export const loader = async ({ request }) => {
  try {
    const { session, admin } = await authenticate.public.appProxy(request);

    const url = new URL(request.url);
    const loggedInCustomerId = url.searchParams.get("logged_in_customer_id");
    const now = new Date();

    if (!loggedInCustomerId) {
      return Response.json({ error: "Not logged in" }, { status: 401 });
    }

    if (!session) {
      return Response.json({ error: "No session found for shop" }, { status: 401 });
    }

    const cacheKey = `${session.shop}:${loggedInCustomerId}`;
    const cached = customerEmailCache.get(cacheKey);
    let customerEmail = cached && cached.expiresAt > Date.now() ? cached.email : null;

    if (!customerEmail) {
      const customerResponse = await admin.graphql(
        `#graphql
        query getCustomer($id: ID!) {
          customer(id: $id) {
            email
          }
        }`,
        { variables: { id: `gid://shopify/Customer/${loggedInCustomerId}` } },
      );

      const customerData = await customerResponse.json();
      customerEmail = customerData?.data?.customer?.email || null;

      if (customerEmail) {
        customerEmailCache.set(cacheKey, {
          email: customerEmail,
          expiresAt: Date.now() + CACHE_TTL_MS,
        });
      }
    }

    if (!customerEmail) {
      return Response.json({ error: "Customer not found" }, { status: 404 });
    }

    const tokens = await prisma.downloadToken.findMany({
      where: {
        customerEmail: { equals: customerEmail, mode: "insensitive" },
        OR: [{ asset: { shop: session.shop } }, { group: { shop: session.shop } }],
      },
      select: {
        token: true,
        orderId: true,
        expiresAt: true,
        downloadCount: true,
        maxDownloads: true,
        assetId: true,
        asset: {
          select: {
            id: true,
            type: true,
            name: true,
            fileName: true,
            size: true,
            url: true,
            linkName: true,
            instructions: true,
            version: true,
          },
        },
        group: {
          select: {
            accessLimit: true,
            assets: {
              select: {
                id: true,
                type: true,
                name: true,
                fileName: true,
                size: true,
                url: true,
                linkName: true,
                instructions: true,
                version: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    const downloads = tokens.map((t) => {
      const limit = t.assetId ? t.maxDownloads : (t.maxDownloads ?? t.group?.accessLimit ?? null);
      const isExpired = Boolean(t.expiresAt && t.expiresAt <= now);
      const isLimitReached = Boolean(limit != null && t.downloadCount >= limit);
      const remainingDownloads =
        limit != null ? Math.max(0, limit - (t.downloadCount || 0)) : null;
      const assetList = t.asset ? [t.asset] : t.group?.assets || [];

      return {
        token: t.token,
        orderId: t.orderId,
        expiresAt: t.expiresAt,
        downloadCount: t.downloadCount,
        accessLimit: limit,
        remainingDownloads,
        isExpired,
        isLimitReached,
        assets: assetList.map((a) => ({
          id: a.id,
          type: a.type,
          name: a.name || a.linkName,
          fileName: a.fileName || a.name || "download",
          size: a.size,
          url: a.url,
          linkName: a.linkName,
          link_name: a.linkName,
          instructions: a.instructions,
          version: a.version || 1,
          isUpdated: (a.version || 1) > 1,
        })),
      };
    });

    return Response.json(
      { downloads },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    console.error("=== DOWNLOADS ROUTE ERROR ===", err);
    return Response.json({ error: "Internal error" }, { status: 500 });
  }
};
