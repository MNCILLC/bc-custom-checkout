import React, { useEffect, useState } from 'react';

import { useCheckout } from '@bigcommerce/checkout/contexts';
import { Alert, AlertType } from '@bigcommerce/checkout/ui';

import { getWarehouseDeployment } from '../warehouse/deployment';

export default function CardPaymentHelp() {
    const { selectedState: storeHash } = useCheckout(
        ({ data }) => data.getConfig()?.storeProfile.storeHash,
    );
    const [notice, setNotice] = useState<{ storeHash: string; text: string }>();

    useEffect(() => {
        if (!storeHash) return;

        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 5000);
        let active = true;

        const load = async () => {
            try {
                const store = getWarehouseDeployment().stores.find(
                    (entry) => entry.checkoutOrigin === window.location.origin,
                );

                if (!store) return;

                const endpoint = new URL('/api/checkout/payment-help', store.validationEndpoint);
                const response = await fetch(endpoint.href, {
                    method: 'GET',
                    credentials: 'omit',
                    cache: 'no-store',
                    redirect: 'follow',
                    signal: controller.signal,
                });

                if (!response.ok) return;

                const result: { storeHash?: unknown; enabled?: unknown; text?: unknown } | null =
                    await response.json();

                if (
                    active &&
                    !controller.signal.aborted &&
                    result?.storeHash === storeHash &&
                    result.enabled === true &&
                    typeof result.text === 'string' &&
                    result.text.trim()
                ) {
                    setNotice({ storeHash, text: result.text.trim() });
                }
            } catch {
                // An unavailable optional notice never interrupts payment.
            } finally {
                window.clearTimeout(timeout);
            }
        };

        setNotice(undefined);
        void load();

        return () => {
            active = false;
            controller.abort();
            window.clearTimeout(timeout);
        };
    }, [storeHash]);

    if (!notice || notice.storeHash !== storeHash) return null;

    return (
        <li className="creditCardPaymentHelp">
            <Alert testId="credit-card-payment-help" type={AlertType.Info}>
                {notice.text}
            </Alert>
        </li>
    );
}
