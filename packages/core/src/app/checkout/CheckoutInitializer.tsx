import {
    type CheckoutInitialState,
    type EmbeddedCheckoutMessenger,
    type EmbeddedCheckoutMessengerOptions,
} from '@bigcommerce/checkout-sdk';
import React from 'react';

import { useThemeContext } from '@bigcommerce/checkout/contexts';
import { type ErrorLogger } from '@bigcommerce/checkout/error-handling-utils';

import { type EmbeddedCheckoutStylesheet } from '../embeddedCheckout';

import CheckoutPage from './CheckoutPage';
import CheckoutStartupLoading from './CheckoutStartupLoading';
import type CheckoutSupport from './CheckoutSupport';
import { useLoadCheckout } from './hooks';

export interface CheckoutInitializerProps {
    checkoutId: string;
    resolvedStockWarning?: string;
    containerId: string;
    embeddedStylesheet: EmbeddedCheckoutStylesheet;
    embeddedSupport: CheckoutSupport;
    errorLogger: ErrorLogger;
    initialState?: CheckoutInitialState;
    createEmbeddedMessenger(options: EmbeddedCheckoutMessengerOptions): EmbeddedCheckoutMessenger;
}

const CheckoutInitializer: React.FC<CheckoutInitializerProps> = (props) => {
    const { checkoutId, initialState } = props;
    const { isLoadingCheckout, loadError } = useLoadCheckout(checkoutId, initialState);
    const { enhancedThemeV1 } = useThemeContext();

    if (loadError) throw loadError;

    if (isLoadingCheckout) {
        return <CheckoutStartupLoading />;
    }

    return (
        <CheckoutPage
            {...props}
            createEmbeddedMessenger={props.createEmbeddedMessenger}
            embeddedStylesheet={props.embeddedStylesheet}
            embeddedSupport={props.embeddedSupport}
            enhancedThemeV1={enhancedThemeV1}
            errorLogger={props.errorLogger}
        />
    );
};

export default CheckoutInitializer;
