import React from 'react';

import { STARTUP_LOADING_MESSAGE, STARTUP_LOADING_STYLES } from './startupLoading';

export default function CheckoutStartupLoading() {
    return (
        <div
            aria-busy="true"
            aria-live="polite"
            className="checkoutStartupLoading"
            data-test="checkout-startup-loading"
            role="status"
        >
            <style>{STARTUP_LOADING_STYLES}</style>
            <span aria-hidden="true" className="checkoutStartupLoading-spinner" />
            <span>{STARTUP_LOADING_MESSAGE}</span>
        </div>
    );
}
