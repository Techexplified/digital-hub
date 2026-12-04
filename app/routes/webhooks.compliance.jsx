import { authenticate } from "../shopify.server";
import prisma from "../db.server";

export const action = async ({ request }) => {
  const { topic, shop, payload } = await authenticate.webhook(request);

  switch (topic) {
    case "CUSTOMERS_DATA_REQUEST":
      console.log(`Data request for customer ${payload.customer?.email} at shop ${shop}`);
      return new Response("OK", { status: 200 });

    case "CUSTOMERS_REDACT":
      await prisma.downloadLog.deleteMany({
        where: {
          shop,
          customerEmail: payload.customer?.email,
        },
      });
      await prisma.downloadToken.deleteMany({
        where: {
          customerEmail: payload.customer?.email,
          OR: [{ asset: { shop } }, { group: { shop } }],
        },
      });
      console.log(`Redacted customer data for ${payload.customer?.email} at shop ${shop}`);
      return new Response("OK", { status: 200 });

    case "SHOP_REDACT":
      await prisma.downloadLog.deleteMany({ where: { shop } });
      await prisma.downloadToken.deleteMany({
        where: { OR: [{ asset: { shop } }, { group: { shop } }] },
      });
      await prisma.assetProductLink.deleteMany({ where: { shop } });
      await prisma.asset.deleteMany({
        where: { OR: [{ shop }, { group: { shop } }] },
      });
      await prisma.assetGroup.deleteMany({ where: { shop } });
      console.log(`Redacted all data for shop ${shop}`);
      return new Response("OK", { status: 200 });

    default:
      return new Response("Unhandled topic", { status: 404 });
  }
};
