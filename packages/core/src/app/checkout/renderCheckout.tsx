import React from 'react';
import { render, unmountComponentAtNode } from 'react-dom';

import { configurePublicPath } from '../common/bundler';
import {
    clearWarehouseAuthorization,
    rememberWarehouseAuthorization,
    restoreWarehouseAuthorization,
} from '../warehouse/authorizationStorage';
import { getWarehouseCheckout, validateWarehouseCheckout } from '../warehouse/config';
import { getWarehouseDeployment } from '../warehouse/deployment';
import { restorePickupReview } from '../warehouse/freight';
import {
    cancelWarehouseInitialization,
    initializeWarehouseCheckout,
    warehouseInitializationEndpoint,
    WarehouseInventoryConflict,
} from '../warehouse/initialization';
import { LocalCheckoutConnectionError } from '../warehouse/local-catalyst';
import { showLocalCheckoutNotice } from '../warehouse/local-navigation';
import { installPurchaseGuards } from '../warehouse/purchaseGuards';
import { RECOVERY_MESSAGE, submissionNeedsReview } from '../warehouse/recovery';
import { RecoveryUnavailableError, validateCurrentWarehouse } from '../warehouse/validation';

import { type CheckoutAppProps } from './CheckoutApp';
import { createStartupLoading } from './startupLoading';
import { initWhyDidYouRender } from './wdyr';

export type RenderCheckoutOptions = Omit<CheckoutAppProps, 'resolvedStockWarning'>;
export type RenderCheckout = typeof renderCheckout;

const initializations = new WeakMap<Element, symbol>();

export default function renderCheckout({
    containerId,
    publicPath,
    ...props
}: RenderCheckoutOptions): void {
    initWhyDidYouRender();
    installPurchaseGuards();

    const container = document.getElementById(containerId);
    let configuredPublicPath = publicPath;

    if (!container) throw new Error('Checkout container is unavailable.');

    cancelWarehouseInitialization();

    const attempt = Symbol('warehouse-initialization');

    initializations.set(container, attempt);

    const current = () => initializations.get(container) === attempt;
    const recoveryRequired = () => {
        try {
            return getWarehouseCheckout()?.cartId === props.checkoutId && submissionNeedsReview();
        } catch {
            // Missing or invalid initialization stays blocked by the ordinary authorization screen.
            return false;
        }
    };
    const message = (failed: boolean, error?: unknown) => {
        if (!current()) return;
        unmountComponentAtNode(container);

        const recovery = failed && recoveryRequired();
        const notice = failed || recovery ? document.createElement('div') : createStartupLoading();

        const failureMessage =
            error instanceof RecoveryUnavailableError ||
            error instanceof WarehouseInventoryConflict ||
            error instanceof LocalCheckoutConnectionError
                ? error.message
                : 'Warehouse checkout is unavailable. Return to your cart and try again.';

        notice.setAttribute('role', failed || recovery ? 'alert' : 'status');
        notice.setAttribute('data-test', 'warehouse-initialization');
        if (recovery || failed) notice.textContent = recovery ? RECOVERY_MESSAGE : failureMessage;
        container.replaceChildren(notice);

        if (recovery) {
            const check = document.createElement('button');

            check.type = 'button';
            check.className = 'button button--primary optimizedCheckout-buttonPrimary';
            check.textContent = 'Check again';

            check.onclick = () => {
                if (!current()) return;
                check.disabled = true;
                void initialize(true);
            };

            container.appendChild(check);
        }

        if (failed && !recovery && warehouseInitializationEndpoint()) {
            const retry = document.createElement('button');

            retry.type = 'button';
            retry.className = 'button button--primary optimizedCheckout-buttonPrimary';

            const stockConflict = error instanceof WarehouseInventoryConflict;

            retry.textContent = stockConflict
                ? 'Retry verification'
                : 'Retry warehouse authorization';

            retry.onclick = () => {
                if (!current()) return;
                delete window.warehouseCheckout;
                clearWarehouseAuthorization(props.checkoutId);
                retry.remove();

                if (!stockConflict) {
                    notice.setAttribute('role', 'status');
                    notice.textContent = 'Reopening checkout…';
                }

                // A stock retry opens the storefront popup directly from this click.
                void initialize(stockConflict, stockConflict ? error.message : undefined);
            };

            container.appendChild(retry);
        }
    };
    const mount = (freshCheckout = false, resolvedStockWarning?: string) => {
        if (!current()) return;

        // A persisted hint or a recovery event during validation must not mount payment UI.
        if (recoveryRequired()) {
            message(true);

            return;
        }

        // Recheck after async validation, including cart binding and expiry.
        const warehouseConfig = getWarehouseCheckout();

        if (warehouseConfig) validateWarehouseCheckout(warehouseConfig, props.checkoutId);

        // The asset path and checkout stylesheet are initialized before authorization.
        const { default: CheckoutApp } = require('./CheckoutApp');

        render(
            <CheckoutApp
                containerId={containerId}
                publicPath={configuredPublicPath}
                {...props}
                initialState={freshCheckout ? undefined : props.initialState}
                resolvedStockWarning={resolvedStockWarning}
            />,
            container,
        );
    };

    const initialize = async (fromRetryClick: boolean, resolvedStockWarning?: string) => {
        let restored = false;

        try {
            const freshHandoff = new URLSearchParams(window.location.hash.slice(1)).has(
                'warehouseHandoff',
            );

            if (freshHandoff || fromRetryClick) {
                clearWarehouseAuthorization();
            } else if (window.warehouseCheckout === undefined) {
                const saved = restoreWarehouseAuthorization(props.checkoutId);

                if (saved) {
                    window.warehouseCheckout = saved;
                    restored = true;
                }
            }

            await initializeWarehouseCheckout(container, props.checkoutId, current, fromRetryClick);
            if (!current()) return;
            await validateCurrentWarehouse();
            if (current() && fromRetryClick) await restorePickupReview();
            if (!current()) return;
            if (recoveryRequired()) throw new Error(RECOVERY_MESSAGE);

            const verified = getWarehouseCheckout();

            if (verified) rememberWarehouseAuthorization(verified);
            // Refreshes and successful retries must use current checkout data.
            mount(fromRetryClick || restored, resolvedStockWarning);
        } catch (error) {
            if (!current()) return;
            clearWarehouseAuthorization(props.checkoutId);
            message(true, error);
        }
    };

    try {
        configuredPublicPath = configurePublicPath(publicPath);
        // Development injects CSS when the module executes. Load it before the
        // authorization button, while keeping asset URLs configured first.
        require('../../scss/App.scss');
        showLocalCheckoutNotice(container);

        if (getWarehouseDeployment().mode !== 'off') {
            message(false);
            void initialize(false);
        } else {
            mount();
        }
    } catch {
        message(true);
    }
}
