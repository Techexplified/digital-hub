import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";

const onboardedShops = new Set();

export const loader = async ({ request }) => {
  const { session, redirect } = await authenticate.admin(request);
  const url = new URL(request.url);

  if (!url.pathname.startsWith("/app/onboarding") && !onboardedShops.has(session.shop)) {
    const shopRecord = await prisma.shop.findUnique({
      where: { shop: session.shop },
      select: { onboardingCompleted: true },
    });

    if (!shopRecord || !shopRecord.onboardingCompleted) {
      throw redirect("/app/onboarding");
    }

    onboardedShops.add(session.shop);
  }

  // eslint-disable-next-line no-undef
  return { apiKey: process.env.SHOPIFY_API_KEY || "" };
};

export default function App() {
  const { apiKey } = useLoaderData();

  return (
    <AppProvider embedded apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app/dashboard">Dashboard</s-link>
        <s-link href="/app/analytics">Analytics</s-link>
        <s-link href="/app/activity">Activity</s-link>
        <s-link href="/app/settings">Settings</s-link>
        {/* <s-link href="/app/orders">Orders</s-link> */}
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
