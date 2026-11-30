import { type Checkout } from '@bigcommerce/checkout-sdk';
import { createContext } from 'react';

import { getWarehouseDeployment } from './deployment';

export function usesDirectStandardCard(): boolean {
    if (typeof window === 'undefined' || !window.warehouseCheckout) return false;

    return getWarehouseDeployment().stores.some(
        (store) =>
            store.allowDirectStandardCard &&
            store.checkoutOrigin === window.location.origin &&
            store.validationEndpoint === window.warehouseCheckout?.validation.endpoint,
    );
}

// A country and email can be present before the shopper has supplied a billing address.
export function cardBillingKey(checkout?: Checkout): string | undefined {
    const address = checkout?.billingAddress;

    if (
        !checkout ||
        !address?.firstName?.trim() ||
        !address.address1?.trim() ||
        !address.city?.trim() ||
        !address.countryCode?.trim()
    )
        return;

    return JSON.stringify([
        checkout.id,
        address.firstName,
        address.lastName,
        address.address1,
        address.address2,
        address.city,
        address.stateOrProvince,
        address.stateOrProvinceCode,
        address.postalCode,
        address.countryCode,
    ]);
}

export const VerifiedCardBillingContext = createContext<string | undefined>(undefined);
