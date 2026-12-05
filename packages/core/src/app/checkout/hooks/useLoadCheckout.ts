import { type CheckoutInitialState } from '@bigcommerce/checkout-sdk';
import { useEffect, useState } from 'react';

import { useCheckout, useExtensions } from '@bigcommerce/checkout/contexts';

import { yieldToMain } from '../../common/utility';

export const useLoadCheckout = (
    checkoutId: string,
    initialState?: CheckoutInitialState,
): { isLoadingCheckout: boolean; loadError?: Error } => {
    // no reason to subscribe to getCheckout() here because we only use it to set isLoadingCheckout state on mount
    const {
        checkoutService,
        checkoutState: { data },
    } = useCheckout(() => undefined);
    const [isLoadingCheckout, setIsLoadingCheckout] = useState(!data.getCheckout());
    const [loadError, setLoadError] = useState<Error>();
    const { extensionService } = useExtensions();

    const fetchData = async () => {
        await Promise.all([
            checkoutService.loadCheckout(checkoutId, {
                params: {
                    include: [
                        'cart.lineItems.physicalItems.categoryNames',
                        'cart.lineItems.digitalItems.categoryNames',
                    ] as any, // FIXME: Currently the enum is not exported so it can't be used here.
                },
            }),
            extensionService.loadExtensions(),
        ]);
    };

    const fetchDataWithRetry = async (maxRetries = 3): Promise<void> => {
        const attemptFetch = async (attemptSequence = 1): Promise<void> => {
            try {
                await fetchData();
            } catch {
                if (attemptSequence >= maxRetries) {
                    throw new Error('Failed to load checkout after 3 attempts, please try again.');
                }

                const delay = attemptSequence ** 2 * 1000;

                await new Promise((resolve) => setTimeout(resolve, delay));

                await attemptFetch(attemptSequence + 1);
            }
        };

        await attemptFetch();
    };

    const hydrateInitialState = async (initialState: CheckoutInitialState) => {
        await yieldToMain();
        await checkoutService.hydrateInitialState(initialState);
    };

    useEffect(() => {
        if (!isLoadingCheckout) {
            return;
        }

        let active = true;
        // Surface async failures through the existing error boundary, replacing the spinner.
        const loading = initialState ? hydrateInitialState(initialState) : fetchDataWithRetry();

        void loading
            .then(() => {
                if (active) setIsLoadingCheckout(false);
            })
            .catch((error: unknown) => {
                if (active)
                    setLoadError(
                        error instanceof Error ? error : new Error('Checkout could not load.'),
                    );
            });

        return () => {
            active = false;
        };
    }, []);

    return { isLoadingCheckout, loadError };
};
