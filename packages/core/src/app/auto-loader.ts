import type { BrowserOptions } from '@sentry/browser';

import { createStartupLoading } from './checkout/startupLoading';
import { loadFiles } from './loader';

enum OrderPermalinkStatus {
    Valid = 'valid',
    Expired = 'expired',
    RateLimited = 'rate_limited',
}

export interface CustomCheckoutWindow extends Window {
    checkoutConfig: {
        containerId: string;
        orderId?: number;
        checkoutId?: string;
        publicPath?: string;
        sentryConfig?: BrowserOptions;
        permalinkStatus?: OrderPermalinkStatus | null;
    };
}

function isCustomCheckoutWindow(window: Window): window is CustomCheckoutWindow {
    const customCheckoutWindow: CustomCheckoutWindow = window as CustomCheckoutWindow;

    return !!customCheckoutWindow.checkoutConfig;
}

(async function autoLoad() {
    if (!isCustomCheckoutWindow(window)) {
        throw new Error('Checkout config is missing.');
    }

    const { orderId, checkoutId, ...appProps } = window.checkoutConfig;
    const container = checkoutId && !orderId ? document.getElementById(appProps.containerId) : null;

    // Paint immediately, before requesting the checkout JavaScript and stylesheets.
    container?.replaceChildren(createStartupLoading());

    try {
        const { renderOrderConfirmation, renderCheckout } = await loadFiles();

        if (orderId) {
            await renderOrderConfirmation({ ...appProps, orderId });
        } else if (checkoutId) {
            await renderCheckout({ ...appProps, checkoutId });
        }
    } catch (error) {
        if (!container) throw error;

        const notice = document.createElement('div');

        notice.setAttribute('role', 'alert');
        notice.textContent = 'Checkout could not load. Please refresh the page to try again.';
        container.replaceChildren(notice);
        // eslint-disable-next-line no-console -- The application error logger has not loaded yet.
        console.error('Checkout failed to load.', error);
    }
})();
