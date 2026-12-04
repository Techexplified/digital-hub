import { authenticate } from "../shopify.server";
import prisma from "../db.server";

export const loader = async ({ request }) => {
  try {
    const { session } = await authenticate.public.appProxy(request);

    if (!session) {
      return new Response("Unauthorized", { status: 401 });
    }

    const url = new URL(request.url);
    const token = url.searchParams.get("token");
    const assetId = parseInt(String(url.searchParams.get("asset") || ""), 10);
    const format = url.searchParams.get("format");

    if (!token || !assetId) {
      return new Response("Missing token or asset", { status: 400 });
    }

    // Fetch only lightweight metadata first (never pull BYTEA blobs before validation)
    const downloadToken = await prisma.downloadToken.findUnique({
      where: { token },
      select: {
        id: true,
        orderId: true,
        customerEmail: true,
        expiresAt: true,
        downloadCount: true,
        maxDownloads: true,
        assetId: true,
        asset: {
          select: {
            id: true,
            shop: true,
            type: true,
            name: true,
            fileName: true,
            size: true,
            mimeType: true,
            storageUrl: true,
            url: true,
          },
        },
        group: {
          select: {
            shop: true,
            accessLimit: true,
            assets: {
              where: { id: assetId },
              select: {
                id: true,
                shop: true,
                type: true,
                name: true,
                fileName: true,
                size: true,
                mimeType: true,
                storageUrl: true,
                url: true,
              },
            },
          },
        },
      },
    });

    if (!downloadToken) {
      return new Response("Invalid download token", { status: 404 });
    }

    const tokenShop = downloadToken.asset?.shop || downloadToken.group?.shop;
    if (tokenShop && tokenShop !== session.shop) {
      return new Response("Unauthorized", { status: 403 });
    }

    if (downloadToken.expiresAt && downloadToken.expiresAt <= new Date()) {
      return new Response("Download link expired", { status: 403 });
    }

    const limit = downloadToken.assetId
      ? downloadToken.maxDownloads
      : (downloadToken.maxDownloads ?? downloadToken.group?.accessLimit ?? null);

    if (limit != null && downloadToken.downloadCount >= limit) {
      return new Response("Download limit reached", { status: 403 });
    }

    const asset =
      downloadToken.asset?.id === assetId
        ? downloadToken.asset
        : downloadToken.group?.assets?.[0] || null;

    if (!asset) {
      return new Response("Asset not found", { status: 404 });
    }

    if (asset.type === "link") {
      if (!asset.url || !/^https?:\/\//i.test(asset.url)) {
        return new Response("Invalid external link", { status: 400 });
      }
    }

    // Atomically enforce download limit under concurrent requests
    const updated = await prisma.downloadToken.updateMany({
      where: {
        id: downloadToken.id,
        ...(limit != null ? { downloadCount: { lt: limit } } : {}),
      },
      data: { downloadCount: { increment: 1 } },
    });

    if (updated.count === 0) {
      return new Response("Download limit reached", { status: 403 });
    }

    const newDownloadCount = (downloadToken.downloadCount || 0) + 1;

    // Record download log in parallel with reading fileData (if needed)
    const logPromise = prisma.downloadLog
      .create({
        data: {
          shop: session.shop,
          tokenId: downloadToken.id,
          assetId: asset.id,
          orderId: downloadToken.orderId,
          customerEmail: downloadToken.customerEmail,
        },
      })
      .catch((logErr) => console.error("DownloadLog write failed:", logErr));

    if (asset.type === "link") {
      await logPromise;
      if (format === "json") {
        return Response.json({
          ok: true,
          redirectUrl: asset.url,
          downloadCount: newDownloadCount,
        });
      }
      return Response.redirect(asset.url, 302);
    }

    if (asset.storageUrl) {
      await logPromise;
      if (format === "json") {
        return Response.json({
          ok: true,
          redirectUrl: asset.storageUrl,
          downloadCount: newDownloadCount,
        });
      }
      return Response.redirect(asset.storageUrl, 302);
    }

    const fileRecord = await prisma.asset.findUnique({
      where: { id: asset.id },
      select: { fileData: true },
    });

    await logPromise;

    if (!fileRecord?.fileData) {
      return new Response("File not found", { status: 404 });
    }

    const rawName = asset.fileName || asset.name || "download";
    const asciiFallback =
      rawName.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_") || "download";
    const encodedName = encodeURIComponent(rawName).replace(
      /['()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    const contentType =
      asset.mimeType && /^[\x20-\x7E]+$/.test(asset.mimeType)
        ? asset.mimeType
        : "application/octet-stream";

    return new Response(fileRecord.fileData, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
        "Content-Length": String(asset.size || fileRecord.fileData.length),
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("=== FILE ROUTE ERROR ===", err);
    return new Response("Internal error", {
      status: 500,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
};
