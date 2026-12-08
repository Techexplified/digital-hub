CREATE TABLE IF NOT EXISTS "ShopSettings" (
    "id" SERIAL NOT NULL,
    "shop" TEXT NOT NULL,
    "portalHeaderText" TEXT NOT NULL DEFAULT 'My Digital Vault',
    "loginPromptMessage" TEXT NOT NULL DEFAULT 'Please log in to your customer account to access and download your purchased files.',
    "default_max_downloads" INTEGER DEFAULT 5,
    "default_expiry_days" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ShopSettings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ShopSettings_shop_key" ON "ShopSettings"("shop");

ALTER TABLE "ShopSettings"
  ADD COLUMN IF NOT EXISTS "welcome_message" TEXT NOT NULL DEFAULT 'Thanks for your purchase. Everything you''ve bought lives here.',
  ADD COLUMN IF NOT EXISTS "accent_color" TEXT NOT NULL DEFAULT '#4f3de0',
  ADD COLUMN IF NOT EXISTS "library_layout" TEXT NOT NULL DEFAULT 'cards',
  ADD COLUMN IF NOT EXISTS "default_max_downloads" INTEGER DEFAULT 5,
  ADD COLUMN IF NOT EXISTS "default_expiry_days" INTEGER;
