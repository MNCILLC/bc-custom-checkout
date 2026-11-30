import { type PaymentMethod } from '@bigcommerce/checkout-sdk';
import React, { type ComponentType, lazy, Suspense, useEffect, useState } from 'react';

import { PaymentFormProvider, type PaymentFormValues } from '@bigcommerce/checkout/contexts';
import {
    TranslatedString,
    withLanguage,
    type WithLanguageProps,
} from '@bigcommerce/checkout/locale';
import { PaymentMethodId } from '@bigcommerce/checkout/payment-integration-api';
import { LazyContainer } from '@bigcommerce/checkout/ui';

import { withCheckout, type WithCheckoutProps } from '../../checkout';
import { isErrorWithType } from '../../common/error';
import { connectFormik, type WithFormikProps } from '../../common/form';
import { hasDirectCardFormPreview } from '../../warehouse/paymentAuthorization';
import createPaymentFormService from '../createPaymentFormService';
import resolvePaymentMethod from '../resolvePaymentMethod';
import withForm, { type WithFormProps } from '../withForm';
import withPayment, { type WithPaymentProps } from '../withPayment';

const PaymentMethodV1 = lazy(
    () => import(/* webpackChunkName: "payment-method-v1" */ './PaymentMethod'),
);

export interface PaymentMethodProps {
    method: PaymentMethod;
    isEmbedded?: boolean;
    isUsingMultiShipping?: boolean;
    onUnhandledError(error: Error): void;
}

const PaymentMethodContainer: ComponentType<
    PaymentMethodProps &
        WithCheckoutProps &
        WithLanguageProps &
        WithPaymentProps &
        WithFormProps &
        WithFormikProps<PaymentFormValues>
> = ({
    formik: formikContext,
    checkoutService,
    checkoutState,
    disableSubmit,
    ensureBillingAddressSaved,
    hidePaymentSubmitButton,
    isEmbedded,
    isSubmitted,
    isUsingMultiShipping,
    language,
    method,
    onUnhandledError,
    setSubmit,
    setSubmitted,
    setValidationSchema,
}) => {
    const previewingCard =
        method.id === PaymentMethodId.BigCommercePaymentsCreditCards && hasDirectCardFormPreview();
    const [needsBilling, setNeedsBilling] = useState(false);

    useEffect(() => {
        if (!previewingCard) setNeedsBilling(false);
    }, [previewingCard]);

    // The provider may decline to initialize hosted fields until billing is known.
    const handleProviderError = (error: Error) => {
        if (
            previewingCard &&
            hasDirectCardFormPreview() &&
            isErrorWithType(error) &&
            error.type === 'not_initialized'
        ) {
            setNeedsBilling(true);
            return;
        }

        onUnhandledError(error);
    };

    if (previewingCard && needsBilling)
        return (
            <p>
                <TranslatedString id="payment.select_billing_for_card" />
            </p>
        );

    const formContext = {
        isSubmitted,
        setSubmitted,
    };

    const paymentContext = {
        disableSubmit,
        ensureBillingAddressSaved,
        hidePaymentSubmitButton,
        setSubmit,
        setValidationSchema,
    };

    const config = checkoutState.data.getConfig();
    const ResolvedPaymentMethod = resolvePaymentMethod(
        {
            id: method.id,
            gateway: method.gateway,
            type: method.type,
        },
        config?.checkoutSettings,
    );

    if (!ResolvedPaymentMethod) {
        return (
            <LazyContainer>
                <PaymentMethodV1
                    isEmbedded={isEmbedded}
                    isUsingMultiShipping={isUsingMultiShipping}
                    method={method}
                    onUnhandledError={onUnhandledError}
                />
            </LazyContainer>
        );
    }

    const paymentForm = createPaymentFormService(formikContext, formContext, paymentContext);

    return (
        <PaymentFormProvider paymentForm={paymentForm}>
            <Suspense>
                <ResolvedPaymentMethod
                    checkoutService={checkoutService}
                    checkoutState={checkoutState}
                    language={language}
                    method={method}
                    onUnhandledError={previewingCard ? handleProviderError : onUnhandledError}
                    paymentForm={paymentForm}
                />
            </Suspense>
        </PaymentFormProvider>
    );
};

export default withCheckout((props) => props)(
    withLanguage(withPayment(withForm(connectFormik(PaymentMethodContainer)))),
) as ComponentType<PaymentMethodProps>;
