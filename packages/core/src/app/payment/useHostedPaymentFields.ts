import { type PaymentMethod } from '@bigcommerce/checkout-sdk';
import { useState } from 'react';

import { PaymentMethodId } from '@bigcommerce/checkout/payment-integration-api';

// Hosted card fields belong to the mounted payment method. Only the form that started
// this attempt keeps its selection while the SDK finishes using those fields.
export default function useHostedPaymentFields(
    cartId: string | undefined,
    methods: PaymentMethod[],
    defaultMethod?: PaymentMethod,
) {
    const [retained, setRetained] = useState<{ cartId: string; method: PaymentMethod }>();
    const active = retained && retained.cartId === cartId ? retained.method : undefined;

    const retainHostedPaymentFields = (
        attemptCartId: string,
        methodId: string | undefined,
        method?: PaymentMethod,
    ) => {
        if (methodId !== 'bigpaypay' && methodId !== PaymentMethodId.BigCommercePaymentsCreditCards)
            return undefined;

        if (attemptCartId !== cartId || method?.id !== methodId || method.gateway != null)
            throw new Error('The selected card payment method has changed. Review your checkout.');

        setRetained({ cartId: attemptCartId, method });

        return () => setRetained(undefined);
    };

    return {
        methods: active ? [active] : methods,
        defaultMethod: active ?? defaultMethod,
        retainHostedPaymentFields,
    };
}
