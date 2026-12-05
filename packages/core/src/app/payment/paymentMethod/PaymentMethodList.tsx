import { type PaymentMethod } from '@bigcommerce/checkout-sdk';
import { find, noop } from 'lodash';
import React, { type FunctionComponent, memo, useCallback, useMemo } from 'react';

import { useCheckout, useLocale, useThemeContext } from '@bigcommerce/checkout/contexts';
import {
    Alert,
    AlertType,
    Checklist,
    ChecklistItem,
    LoadingOverlay,
    PaymentMethodSkeleton,
} from '@bigcommerce/checkout/ui';

import { connectFormik, type ConnectFormikProps } from '../../common/form';

import CustomChecklistItem from './CustomChecklistItem';
import getPaymentMethodName from './getPaymentMethodName';
import getUniquePaymentMethodId, { parseUniquePaymentMethodId } from './getUniquePaymentMethodId';
import PaymentMethodProviderType from './PaymentMethodProviderType';
import PaymentMethodTitle, { getPaymentMethodTitle } from './PaymentMethodTitle';
import PaymentMethodType from './PaymentMethodType';
import PaymentMethodV2 from './PaymentMethodV2';
import { type PoDisabledReason, usePoMethodDisabledReason } from './usePoMethodDisabledReason';

const EXPRESS_PAYMENT_METHOD_TYPES = new Set<string>([
    PaymentMethodType.ApplePay,
    PaymentMethodType.GooglePay,
    PaymentMethodType.PayWithGoogle,
    PaymentMethodType.Paypal,
    PaymentMethodType.PaypalCredit,
    PaymentMethodType.PaypalVenmo,
    PaymentMethodType.VisaCheckout,
]);

export interface PaymentMethodListProps {
    isEmbedded?: boolean;
    isInitializingPayment?: boolean;
    isUsingMultiShipping?: boolean;
    methods: PaymentMethod[];
    onSelect?(method: PaymentMethod): void;
    onUnhandledError?(error: Error): void;
}

function getPaymentMethodFromListValue(methods: PaymentMethod[], value: string): PaymentMethod {
    const { gatewayId: gateway, methodId: id } = parseUniquePaymentMethodId(value);
    const method = methods.find(
        (candidate) => candidate.id === id && (candidate.gateway || undefined) === gateway,
    );

    if (!method) {
        throw new Error(`Unable to find payment method with id: ${id}`);
    }

    return method;
}

const PaymentMethodList: FunctionComponent<
    PaymentMethodListProps & ConnectFormikProps<{ paymentProviderRadio?: string }>
> = ({
    formik: { values },
    isEmbedded,
    isInitializingPayment,
    isUsingMultiShipping,
    methods,
    onSelect = noop,
    onUnhandledError,
}) => {
    const { language } = useLocale();
    const { selectedState: config } = useCheckout(({ data }) => data.getConfig());
    const { enhancedThemeV1 } = useThemeContext();

    const chequeMethod = find(methods, { id: 'cheque' });
    const chequeDisabledReason = usePoMethodDisabledReason(chequeMethod);

    const titleText = useMemo(() => {
        if (config && values.paymentProviderRadio) {
            const checkoutSettings = config.checkoutSettings;
            const cdnBasePath = config.cdnPath;
            const storeCountryCode = config.storeProfile.storeCountryCode;
            const paymentMethod = getPaymentMethodFromListValue(
                methods,
                values.paymentProviderRadio,
            );
            const methodName = getPaymentMethodName(language)(paymentMethod);
            const { titleText } = getPaymentMethodTitle(
                language,
                cdnBasePath,
                checkoutSettings,
                storeCountryCode,
            )(paymentMethod);

            return titleText || methodName;
        }

        return '';
    }, [config, values.paymentProviderRadio]);

    const handleSelect = useCallback(
        (value: string) => {
            onSelect(getPaymentMethodFromListValue(methods, value));
        },
        [methods, onSelect],
    );

    const checklist = (
        <Checklist
            defaultSelectedItemId={values.paymentProviderRadio}
            name="paymentProviderRadio"
            onSelect={handleSelect}
        >
            {methods.map((method) => {
                const value = getUniquePaymentMethodId(method.id, method.gateway);

                return (
                    <PaymentMethodListItem
                        disabledReason={method === chequeMethod ? chequeDisabledReason : undefined}
                        isEmbedded={isEmbedded}
                        isInitializingPayment={isInitializingPayment}
                        isSelected={value === values.paymentProviderRadio}
                        isUsingMultiShipping={isUsingMultiShipping}
                        key={value}
                        method={method}
                        onUnhandledError={onUnhandledError}
                        value={value}
                    />
                );
            })}
        </Checklist>
    );

    return (
        <>
            <div aria-live="assertive" className="is-srOnly" role="status">
                {titleText}
            </div>
            {enhancedThemeV1 ? (
                checklist
            ) : (
                <LoadingOverlay isLoading={Boolean(isInitializingPayment)}>
                    {checklist}
                </LoadingOverlay>
            )}
        </>
    );
};

interface PaymentMethodListItemProps {
    disabledReason?: PoDisabledReason;
    isEmbedded?: boolean;
    isInitializingPayment?: boolean;
    isSelected: boolean;
    isUsingMultiShipping?: boolean;
    method: PaymentMethod;
    value: string;
    onUnhandledError?(error: Error): void;
}

const PaymentMethodListItem: FunctionComponent<PaymentMethodListItemProps> = ({
    disabledReason,
    isEmbedded,
    isInitializingPayment,
    isSelected,
    isUsingMultiShipping,
    method,
    onUnhandledError,
    value,
}) => {
    const { enhancedThemeV1 } = useThemeContext();
    const isCustomChecklistItem = Boolean(method.initializationData?.isCustomChecklistItem);
    const isExpressPaymentMethod = EXPRESS_PAYMENT_METHOD_TYPES.has(method.method);

    const renderPaymentMethod = useMemo(() => {
        const paymentMethod = (
            <PaymentMethodV2
                isEmbedded={isEmbedded}
                isUsingMultiShipping={isUsingMultiShipping}
                method={method}
                onUnhandledError={onUnhandledError || noop}
            />
        );

        // Express methods do not have a body — the skeleton would flash in and out.
        const shouldShowSkeleton =
            enhancedThemeV1 && !isCustomChecklistItem && !isExpressPaymentMethod;

        return shouldShowSkeleton ? (
            <LoadingOverlay
                hideContentWhenLoading
                isLoading={isSelected && Boolean(isInitializingPayment)}
                loadingSkeleton={<PaymentMethodSkeleton />}
            >
                {paymentMethod}
            </LoadingOverlay>
        ) : (
            paymentMethod
        );
    }, [
        enhancedThemeV1,
        isCustomChecklistItem,
        isExpressPaymentMethod,
        isEmbedded,
        isInitializingPayment,
        isSelected,
        isUsingMultiShipping,
        method,
        onUnhandledError,
    ]);

    const renderPaymentMethodTitle = useCallback(
        (isSelected: boolean) => (
            <PaymentMethodTitle
                disabledReason={disabledReason}
                isSelected={isSelected}
                method={method}
                onUnhandledError={onUnhandledError}
            />
        ),
        [disabledReason, method],
    );

    if (isCustomChecklistItem) {
        return <CustomChecklistItem content={renderPaymentMethod} htmlId={`radio-${value}`} />;
    }

    return (
        <>
            <ChecklistItem
                content={renderPaymentMethod}
                htmlId={`radio-${value}`}
                isDisabled={Boolean(disabledReason)}
                isReadOnly={isInitializingPayment}
                label={renderPaymentMethodTitle}
                value={value}
            />
            {isSelected &&
                (method.method === PaymentMethodType.CreditCard ||
                    method.type === PaymentMethodProviderType.Api ||
                    method.initializationStrategy?.type === 'card_ui') && (
                    <li className="creditCardPaymentHelp">
                        <Alert testId="credit-card-payment-help" type={AlertType.Info}>
                            If you have trouble with a card payment, don't worry. You can still
                            place an order and reserve your stock. Just select "Check" as your
                            payment method and a sales rep will contact you to arrange payment.
                        </Alert>
                    </li>
                )}
        </>
    );
};

export default connectFormik(memo(PaymentMethodList));
