import { validateWarehouseCheckout, type WarehouseCheckoutConfig } from './config';

// One current checkout per tab/origin. The stored endpoint and cart must also
// match the active deployment before anything can be restored.
const storageKey = 'warehouse-checkout-authorization:v1';

export function clearWarehouseAuthorization(cartId?: string): void {
    try {
        const saved = window.sessionStorage.getItem(storageKey);

        if (!saved) return;
        if (cartId && (JSON.parse(saved) as WarehouseCheckoutConfig | null)?.cartId !== cartId)
            return;
        window.sessionStorage.removeItem(storageKey);
    } catch {
        // Storage may be unavailable, or its contents may be malformed.
        try {
            window.sessionStorage.removeItem(storageKey);
        } catch {
            // Authorization can still proceed through the storefront popup.
        }
    }
}

export function restoreWarehouseAuthorization(cartId: string): WarehouseCheckoutConfig | undefined {
    try {
        const saved = window.sessionStorage.getItem(storageKey);

        if (!saved) return;

        const config = JSON.parse(saved) as WarehouseCheckoutConfig;

        // Treat storage as untrusted. This checks cart, expiry and the configured
        // backend. The caller must also revalidate with Catalyst before mounting.
        validateWarehouseCheckout(config, cartId);

        return config;
    } catch {
        clearWarehouseAuthorization();

        return undefined;
    }
}

// Call only after successful server validation. Persist only the warehouse
// credential, never payment grants, shopper identity tokens or payment details.
export function rememberWarehouseAuthorization(config: WarehouseCheckoutConfig): void {
    try {
        validateWarehouseCheckout(config, config.cartId);

        const { validation, warehouse } = config;

        window.sessionStorage.setItem(
            storageKey,
            JSON.stringify({
                version: 1,
                preview: true,
                cartId: config.cartId,
                validation: {
                    endpoint: validation.endpoint,
                    token: validation.token,
                    revision: validation.revision,
                    // Revalidation does not renew the original 30-minute lifetime.
                    expiresAt: validation.expiresAt,
                },
                warehouse: {
                    id: warehouse.id,
                    label: warehouse.label,
                    pickupLabel: warehouse.pickupLabel,
                    locationId: warehouse.locationId,
                    pickupMethodId: warehouse.pickupMethodId,
                    allowShipping: warehouse.allowShipping,
                },
            }),
        );
    } catch {
        // Storage is optional. A refresh can fall back to Proceed to Checkout.
        clearWarehouseAuthorization(config.cartId);
    }
}
