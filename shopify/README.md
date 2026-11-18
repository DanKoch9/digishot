# DigiShot storefront preview

This directory overlays the connected store’s Horizon theme. The homepage, camera detail, and cart use the DigiShot layout. Product data comes from Shopify at request time. The camera section also works before the draft product is published. It shows the reference editions and disables ordering until a published product is available.

## Updating the unpublished preview

From the repository root on `feature/eshop`, use a Shopify CLI session with access to the connected store. Verify that theme 211007799628 is unpublished in the first command, then upload only the overlay. The existing Cloudflare Worker serves the waitlist site separately.

```sh
shopify theme list --store x0x1ne-ee.myshopify.com
preview_dir=$(mktemp -d)
shopify theme pull --store x0x1ne-ee.myshopify.com --theme 211007799628 --path "$preview_dir"
cp -R shopify/assets shopify/layout shopify/sections shopify/snippets shopify/templates "$preview_dir/"
shopify theme push --store x0x1ne-ee.myshopify.com --theme 211007799628 \
  --path "$preview_dir" --nodelete --only "assets/digishot.*" --only "assets/camera-*.webp" \
  --only "assets/*.woff2" --only "assets/*-OFL.txt" --only "assets/logo-dark.webp" \
  --only "assets/shot*.webp" --only "layout/digishot.liquid" --only "sections/digishot-*.liquid" \
  --only "snippets/digishot-*.liquid" --only templates/index.json --only templates/product.json --only templates/cart.json
```

The storefront password applies to visitor previews. Staff can open the unpublished theme from **Online Store → Themes**. The camera must have confirmed merchant prices, inventory, and Online Store availability before the purchase flow can accept real orders.
