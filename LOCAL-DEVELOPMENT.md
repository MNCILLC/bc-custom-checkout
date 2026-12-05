# Standalone local checkout

```sh
cd /Users/kylehurt/dev/bc-apps/bc-custom-checkout
npm run dev
```

This starts webpack on port 8080, loading the ignored `.env.local`. Visit Catalyst at http://localhost:3000 and enter checkout from its cart. Do not open port 8080 as a standalone shopping page: BigCommerce supplies the checkout session and native API context on its checkout origin.

The sandbox Catalyst channel loads `http://localhost:8080/auto-loader-dev.js`. Checkout uses enhanced styling, native pickup/shipping and the Checkout SDK. Local order submission remains blocked. Chrome may request permission for the sandbox checkout site to access localhost. Proceed to Checkout opens the authenticated storefront initialization popup; it closes after cart authorization.

Public configuration uses `WAREHOUSE_CHECKOUT_MODE=development` and `WAREHOUSE_CHECKOUT_STORES`, a JSON array mapping each checkoutOrigin to its validationEndpoint and initializationEndpoint. No BigCommerce access token or Redis credential belongs in this repository's browser configuration. Store-specific secrets and warehouse mappings are owned by the storefront/backend. The checkout has no imports or build dependency on Catalyst.

Development mode permits HTTP only for localhost:3000 backend endpoints and rejects production builds. Staging retains HTTPS requirements. For another store, supply its checkout-origin mapping and a compatible authenticated warehouse backend. Keep purchasing blocked until separately authorized and validated.

The prior checkout-powell-poc path is a compatibility symlink. Existing Git history and uncommitted work were preserved. `npm run dev:upstream` retains the original upstream dev command. The root Catalyst LOCAL-DEVELOPMENT.md documents the sandbox activation and private rollback backups.

## Checkout delivery preferences

The optional `freightEndpoint` on each `WAREHOUSE_CHECKOUT_STORES` entry enables delivery-service controls in the delivery step. It must use the same backend origin as `validationEndpoint`. The standalone checkout receives only a short-lived cart capability; the Freight App token stays on the backend. Other stores can omit this field or implement the same contract on their own backend.

For this local workflow, set `freightEndpoint` to `http://localhost:3000/api/warehouse/freight`. Catalyst also needs `WAREHOUSE_FREIGHT_ENABLED=true` and its existing private `FREIGHT_APP_URL`, `FREIGHT_APP_CHECKOUT_TOKEN`, and `BIGCOMMERCE_STORE_HASH`. Restart both dev servers after changing environment configuration.

The endpoint accepts POST `{cartId, revision}` to load preferences and POST `{cartId, revision, update:{selection:{fulfillmentMethod:"ship"|"pickup", accessorials:string[]}, expectedVersion:number}}` to save. Both require the initialized cart capability in the Authorization Bearer header and the allowed checkout Origin. The response is `{version:1, cartId, revision, preferences:null|{fulfillmentMethod,accessorials,version}, services:[{code,label,description}]}`. Responses are not cached. Conflicts return 409 and require the shopper to reload/review; outages fail closed.

Applying shipping options saves them first, replaces existing consignments to discard the previous selected rate, and confirms the preference version before showing native shipping. Pickup clears accessorials and creates a native pickup consignment. Dirty or unconfirmed options block the submission wrapper. Submission checks the preference version and fulfillment mode again before and after warehouse validation. The development preview still refuses to submit an order.

This is not an atomic transaction with BigCommerce order submission: the previously documented native SDK bypass/race boundary remains. Warehouse revision checks detect changes during remote preference writes but cannot undo a write already accepted by the Freight App. Equivalent immediate retries after a lost write response reuse the saved version; conflicting stale updates are rejected. A full page reload requires reviewing delivery preferences again.

Rollback locally: remove `freightEndpoint` from the checkout mapping and restart its dev server, then disable `WAREHOUSE_FREIGHT_ENABLED`. This does not migrate or delete saved preferences. The legacy non-warehouse cart flow remains available unchanged.

For fresh pickup-only carts, the storefront handoff must attach native pickup before redirecting to BigCommerce; otherwise native checkout loading can reject stock held only at that location. Catalyst performs this after session/stock authorization. The checkout opens delivery review once for a prepared cart, so a native completed consignment does not skip the preference confirmation UI. This requirement is part of the backend integration contract for other storefronts as well.

### One-click warehouse initialization

In Catalyst development mode set `WAREHOUSE_ONE_CLICK_ENABLED=true`,
`WAREHOUSE_CURRENT_CUSTOMER_CLIENT_ID`, and `WAREHOUSE_CURRENT_CUSTOMER_CLIENT_SECRET`.
Use an app-level BigCommerce credential pair. In the local checkout's
`WAREHOUSE_CHECKOUT_STORES` entry set `currentCustomerClientId` to the same **public client ID**
and set `handoffEndpoint` to `http://localhost:3000/api/warehouse/initialize` when
Catalyst uses `TRAILING_SLASH=false`. Include the trailing slash if Catalyst requires one.
Restart the local builds after changing their configuration. Keep the client secret on the backend.

For a hosted storefront, use Catalyst's `multi-location` mode (or its `staging`
alias) in a production build. The standalone checkout uses `WAREHOUSE_CHECKOUT_MODE=staging`.
Set `oneClickEnabled: true` in the intended store's `WAREHOUSE_CHECKOUT_STORES` entry,
alongside its public `currentCustomerClientId` and HTTPS `handoffEndpoint`. Use the
same origin as `validationEndpoint` and the exact initialization path, including
the trailing slash if required. Keep the existing `initializationEndpoint` for
manual authorization. Deploy the compatible loader before enabling Catalyst's
`WAREHOUSE_ONE_CLICK_ENABLED=true` and its server-side app credentials.

New cart handoffs use Proceed to Checkout when the Catalyst flag is unset or false.
For rollback, disable that flag first. A checkout already holding a one-click
reference can return to the cart and open Checkout again. Both purchase opt-ins
are independent of one-click and default to off.

The cart's Checkout button starts a two-minute handoff in the configured warehouse Redis.
The redirect carries its random ID in the URL fragment. Hosted checkout reads BigCommerce's
Current Customer token and sends it to the configured validation backend for a single exchange.
The backend checks the cart owner, channel, warehouse revision, items and stock. Starting a new
handoff or switching warehouse carts invalidates the previous attempt. A stale handoff requires
returning to the cart. Refreshes with valid saved authorization resume through server revalidation.
A direct visit without saved authorization uses Proceed to Checkout. The development purchase
block still applies.

## Checkout refresh authorization

After successful server validation, checkout saves a minimal warehouse authorization in the checkout tab's `sessionStorage`. Refreshing the same cart restores it only when its original expiry and configured Catalyst endpoint still match, then calls the existing validator before mounting checkout. The original 30-minute expiry is never extended. Restored checkout loads fresh data rather than hydrating the old page snapshot.

Missing, expired, malformed, mismatched or unavailable storage falls back to the primary-styled **Proceed to Checkout** button and the existing storefront authorization popup. A new URL handoff takes precedence over storage. Rejected validation discards saved authorization and retains the existing error/retry guidance; inventory shortages and order-recovery warnings remain blocking. Only the warehouse credential is saved; shopper identity tokens, card data, and payment grants are not. Order-attempt review and order confirmation clear the saved credential without clearing recovery protection.

The implementation changes checkout only; it uses the existing Catalyst validation API and does not change the configured Sandbox Cowboy checkout loader URL.
