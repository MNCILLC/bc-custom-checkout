import {
    type BillingAddress,
    type CheckoutService,
    createCheckoutService,
    createEmbeddedCheckoutMessenger,
    type EmbeddedCheckoutMessenger,
    type PaymentMethod,
} from '@bigcommerce/checkout-sdk';
import { createGooglePayCheckoutComPaymentStrategy } from '@bigcommerce/checkout-sdk/integrations/google-pay';
import userEvent from '@testing-library/user-event';
import { noop } from 'lodash';
import { http, HttpResponse } from 'msw';
import React, { act, type FunctionComponent } from 'react';

import { ExtensionService } from '@bigcommerce/checkout/checkout-extension';
import {
    type AnalyticsEvents,
    AnalyticsProviderMock,
    CheckoutProvider,
    defaultCapabilities,
    ExtensionProvider,
    type ExtensionServiceInterface,
    LocaleProvider,
    ThemeProvider,
} from '@bigcommerce/checkout/contexts';
import { replaceLocation } from '@bigcommerce/checkout/dom-utils';
import { getLanguageService } from '@bigcommerce/checkout/locale';
import { CHECKOUT_ROOT_NODE_ID } from '@bigcommerce/checkout/payment-integration-api';
import {
    CheckoutPageNodeObject,
    CheckoutPreset,
    checkoutSettings,
    checkoutWithBillingEmail,
    checkoutWithShipping,
    checkoutWithShippingAndBilling,
    customer,
    orderResponse,
    payments,
} from '@bigcommerce/checkout/test-framework';
import {
    renderWithoutWrapper as render,
    screen,
    waitFor,
    within,
} from '@bigcommerce/checkout/test-utils';
import { B2BSessionStorage } from '@bigcommerce/checkout/utility';

import Checkout, { type CheckoutProps } from '../checkout/Checkout';
import { createErrorLogger } from '../common/error';
import {
    createEmbeddedCheckoutStylesheet,
    createEmbeddedCheckoutSupport,
} from '../embeddedCheckout';
import * as warehouseDeployment from '../warehouse/deployment';
import { acceptPaymentGrants, paymentGrants } from '../warehouse/paymentAuthorization';
import { installPurchaseGuards } from '../warehouse/purchaseGuards';
import * as warehouseSubmission from '../warehouse/submission';
import { assertTestPayment } from '../warehouse/testPayment';
import { validateCurrentWarehouse } from '../warehouse/validation';

import mapToOrderRequestBody from './mapToOrderRequestBody';
import { type PaymentContextProps } from './PaymentContext';

// Controllable billing save for the enhancedThemeV1 pre-submit gate. Other tests keep
// enhancedThemeV1 off, so the block never renders and this stays unused there.

let mockEnsureBillingAddressSaved: jest.Mock<Promise<boolean>>;

jest.mock('../warehouse/deployment', () => ({
    __esModule: true,
    ...jest.requireActual('../warehouse/deployment'),
}));

jest.mock('@bigcommerce/checkout/dom-utils', () => ({
    ...jest.requireActual('@bigcommerce/checkout/dom-utils'),
    replaceLocation: jest.fn(),
}));

jest.mock('./billingForm', () => {
    const ReactActual = require('react');

    const { default: PaymentContextActual } = require('./PaymentContext');

    return {
        PaymentBillingBlock: ({
            onAddressEditingChange,
        }: {
            onAddressEditingChange?: (isEditing: boolean) => void;
        }) => {
            const context = ReactActual.useContext(PaymentContextActual);

            ReactActual.useEffect(() => {
                context?.setEnsureBillingAddressSaved(mockEnsureBillingAddressSaved);
            }, [context]);

            return ReactActual.createElement(
                'div',
                { 'data-test': 'payment-billing-block' },
                ReactActual.createElement('input', {
                    'data-test': 'billing-block-probe',
                    onFocus: () => onAddressEditingChange?.(true),
                    onBlur: () => onAddressEditingChange?.(false),
                }),
            );
        },
    };
});

let mockPaymentContextEffect: ((context: PaymentContextProps) => void) | undefined;

jest.mock('./PaymentRedeemables', () => {
    const ReactActual = require('react');

    const { default: PaymentContextActual } = require('./PaymentContext');

    const PaymentRedeemablesMock = () => {
        const context = ReactActual.useContext(PaymentContextActual);

        ReactActual.useEffect(() => {
            mockPaymentContextEffect?.(context);
        }, []);

        return null;
    };

    return {
        __esModule: true,
        default: PaymentRedeemablesMock,
    };
});

describe('Payment step', () => {
    let checkout: CheckoutPageNodeObject;
    let CheckoutTest: FunctionComponent<CheckoutProps>;
    let checkoutService: CheckoutService;
    let extensionService: ExtensionServiceInterface;
    let defaultProps: CheckoutProps;
    let embeddedMessengerMock: EmbeddedCheckoutMessenger;
    let analyticsTracker: Partial<AnalyticsEvents>;

    const enhancedThemeV1Config = {
        ...checkoutSettings,
        storeConfig: {
            ...checkoutSettings.storeConfig,
            checkoutSettings: {
                ...checkoutSettings.storeConfig.checkoutSettings,
                checkoutUserExperienceSettings: {
                    ...checkoutSettings.storeConfig.checkoutSettings.checkoutUserExperienceSettings,
                    enhancedCheckoutThemeV1: true,
                },
            },
        },
    };

    beforeAll(() => {
        checkout = new CheckoutPageNodeObject();
        checkout.goto();
    });

    afterEach(() => {
        checkout.resetHandlers();
        sessionStorage.clear();
        mockPaymentContextEffect = undefined;
    });

    afterAll(() => {
        checkout.close();
    });

    beforeEach(() => {
        window.scrollTo = jest.fn();

        (replaceLocation as jest.Mock).mockClear();

        checkoutService = createCheckoutService();
        extensionService = new ExtensionService(checkoutService, createErrorLogger());
        embeddedMessengerMock = createEmbeddedCheckoutMessenger({
            parentOrigin: 'https://store.url',
        });
        defaultProps = {
            checkoutId: checkoutWithBillingEmail.id,
            containerId: CHECKOUT_ROOT_NODE_ID,
            createEmbeddedMessenger: () => embeddedMessengerMock,
            embeddedStylesheet: createEmbeddedCheckoutStylesheet(),
            embeddedSupport: createEmbeddedCheckoutSupport(getLanguageService()),
            errorLogger: createErrorLogger(),
        };

        jest.spyOn(defaultProps.errorLogger, 'log').mockImplementation(noop);
        analyticsTracker = {
            selectedPaymentMethod: jest.fn(),
        };

        CheckoutTest = (props) => (
            <CheckoutProvider checkoutService={checkoutService}>
                <LocaleProvider
                    checkoutService={checkoutService}
                    languageService={getLanguageService()}
                >
                    <AnalyticsProviderMock analyticsTracker={analyticsTracker}>
                        <ExtensionProvider extensionService={extensionService}>
                            <ThemeProvider>
                                <Checkout {...props} />
                            </ThemeProvider>
                        </ExtensionProvider>
                    </AnalyticsProviderMock>
                </LocaleProvider>
            </CheckoutProvider>
        );
    });

    it.each(['normal SDK', 'payment-specific callback'])(
        'runs warehouse preflight before %s and stops on failure',
        async (path) => {
            const custom = jest.fn();

            if (path === 'payment-specific callback') {
                mockPaymentContextEffect = (context) => {
                    context.setSubmit({ id: 'instore' } as PaymentMethod, custom);
                };
            }

            mockEnsureBillingAddressSaved = jest.fn<Promise<boolean>, []>().mockResolvedValue(true);
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            const nativeSubmit = jest.spyOn(checkoutService, 'submitOrder');
            const guard = jest
                .spyOn(warehouseSubmission, 'submitWithWarehouseValidation')
                .mockRejectedValue(new Error('Warehouse changed. Return to cart.'));

            try {
                render(<CheckoutTest {...defaultProps} />);
                await checkout.waitForPaymentStep();
                await userEvent.click(screen.getByRole('button', { name: /place order/i }));
                await waitFor(() => expect(guard).toHaveBeenCalledTimes(1));
                expect(nativeSubmit).not.toHaveBeenCalled();
                expect(custom).not.toHaveBeenCalled();
                await waitFor(() =>
                    expect(screen.queryByTestId('loading-overlay')).not.toBeInTheDocument(),
                );
                expect(
                    await screen.findByText('Warehouse changed. Return to cart.'),
                ).toBeInTheDocument();
            } finally {
                guard.mockRestore();
            }
        },
    );

    it('never invokes payment finalization in a warehouse preview', async () => {
        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            checkout: {
                ...checkoutWithShippingAndBilling,
                consignments: checkoutWithShippingAndBilling.consignments.map((consignment) => ({
                    ...consignment,
                    selectedShippingOption: consignment.selectedShippingOption && {
                        ...consignment.selectedShippingOption,
                        type: 'shipping_carrier',
                    },
                })),
            },
        });

        const finalize = jest.spyOn(checkoutService, 'finalizeOrderIfNeeded');

        window.warehouseCheckout = {
            version: 1,
            preview: true,
            cartId: defaultProps.checkoutId,
            validation: {
                endpoint: 'https://validator.example/validate',
                token: 'test',
                revision: 'revision',
                expiresAt: 9999999999,
            },
            warehouse: {
                id: 'origin',
                label: 'Origin',
                pickupLabel: 'Origin pickup',
                locationId: 72,
                pickupMethodId: 83,
                allowShipping: true,
            },
        };

        try {
            render(<CheckoutTest {...defaultProps} />);
            await checkout.waitForPaymentStep();
            expect(finalize).not.toHaveBeenCalled();
        } finally {
            delete window.warehouseCheckout;
        }
    });

    it('renders payment step with 2 offline payment methods', async () => {
        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(screen.getByRole('radio', { name: 'Pay in Store' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'Cash on Delivery' })).toBeInTheDocument();
    });

    it('opens the Direct card before billing and updates card, Check and ACH as grants change', async () => {
        const savedBilling = checkoutWithShippingAndBilling.billingAddress;

        if (!savedBilling) throw new Error('Expected saved billing in the checkout fixture.');

        const fixture = {
            ...checkoutWithShippingAndBilling,
            billingAddress: {
                ...savedBilling,
                firstName: '',
                address1: '',
                city: '',
            },
            consignments: checkoutWithShippingAndBilling.consignments.map((consignment) => ({
                ...consignment,
                selectedShippingOption: undefined,
                selectedPickupOption: { pickupMethodId: 2 },
            })),
        };
        const cardId = 'bigcommerce_payments_creditcards';
        const endpoint = 'https://warehouse.example/validate';
        const sdkMethods = [
            {
                ...payments[0],
                id: 'cheque',
                config: { ...payments[0].config, displayName: 'Check' },
            },
            {
                ...payments[0],
                id: 'bankdeposit',
                config: { ...payments[0].config, displayName: 'ACH' },
            },
            {
                ...payments[2],
                id: cardId,
                config: {
                    ...payments[2].config,
                    displayName: 'Standard card',
                    isHostedFormEnabled: true,
                },
            },
        ];

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            config: enhancedThemeV1Config,
            checkout: fixture,
        });
        jest.spyOn(checkoutService, 'initializePayment').mockResolvedValue(
            checkoutService.getState(),
        );
        checkout.setRequestHandler(
            http.get('/api/storefront/checkout/*', () => HttpResponse.json(fixture)),
        );
        checkout.setRequestHandler(
            http.get('/api/storefront/payments', () => HttpResponse.json(sdkMethods)),
        );
        window.warehouseCheckout = {
            version: 1,
            preview: true,
            cartId: fixture.id,
            warehouse: {
                id: 'forney',
                label: 'Forney',
                pickupLabel: 'Forney pickup',
                locationId: 1,
                pickupMethodId: 2,
                allowShipping: true,
            },
            validation: { endpoint, token: 'synthetic', revision: 'r1', expiresAt: 9999999999 },
        };

        const deployment = jest
            .spyOn(warehouseDeployment, 'getWarehouseDeployment')
            .mockReturnValue({
                mode: 'staging',
                stores: [
                    {
                        checkoutOrigin: window.location.origin,
                        validationEndpoint: endpoint,
                        allowDirectStandardCard: true,
                        allowDirectOfflinePayments: true,
                    },
                ],
            });
        const removeGuard = installPurchaseGuards();
        const grant = {
            version: 1 as const,
            methodId: cardId,
            gatewayId: null,
            expiresAt: 9999999999,
            token: 'synthetic-grant',
            allowSubmission: true,
        };

        try {
            acceptPaymentGrants([]);
            render(<CheckoutTest {...defaultProps} />);
            await screen.findByTestId('payment-billing-block');
            await waitFor(() =>
                expect(checkoutService.getState().data.getPaymentMethods()).toHaveLength(3),
            );
            expect(screen.queryByRole('radio', { name: /^Check$/i })).not.toBeInTheDocument();
            expect(screen.queryByRole('radio', { name: /standard card/i })).not.toBeInTheDocument();
            await act(async () =>
                acceptPaymentGrants([
                    { ...grant, methodId: 'bankdeposit' },
                    { ...grant, allowSubmission: false },
                ]),
            );

            const card = await screen.findByRole('radio', { name: /standard card/i });

            await waitFor(() => expect(card).toBeChecked());
            expect(screen.getByRole('button', { name: /place order/i })).toBeDisabled();
            expect(paymentGrants()?.map((method) => method.methodId)).toEqual(['bankdeposit']);

            const achOption = screen.getByRole('radio', { name: /^ACH$/i });

            await userEvent.click(achOption);
            expect(achOption).toBeChecked();
            Object.assign(fixture.billingAddress, savedBilling);
            await act(async () => {
                await checkoutService.loadCheckout(fixture.id);
                acceptPaymentGrants([grant, { ...grant, methodId: 'bankdeposit' }]);
            });
            expect(achOption).toBeChecked();
            await act(async () => acceptPaymentGrants([grant]));
            expect(
                await screen.findByRole('radio', { name: /standard card/i }),
            ).toBeInTheDocument();
            expect(screen.queryByRole('radio', { name: /^Check$/i })).not.toBeInTheDocument();

            const cheque = { ...grant, methodId: 'cheque' };
            const ach = { ...grant, methodId: 'bankdeposit' };

            await act(async () => acceptPaymentGrants([grant, cheque, ach]));
            expect(await screen.findByRole('radio', { name: /^Check$/i })).toBeEnabled();
            expect(screen.getByRole('radio', { name: /^ACH$/i })).toBeEnabled();
            await act(async () => acceptPaymentGrants([grant, ach]));
            expect(screen.queryByRole('radio', { name: /^Check$/i })).not.toBeInTheDocument();
            expect(screen.getByRole('radio', { name: /^ACH$/i })).toBeEnabled();
            await act(async () => acceptPaymentGrants([]));
            await waitFor(() =>
                expect(
                    screen.queryByRole('radio', { name: /standard card/i }),
                ).not.toBeInTheDocument(),
            );
        } finally {
            removeGuard?.();
            acceptPaymentGrants(undefined);
            deployment.mockRestore();
            delete window.warehouseCheckout;
        }
    });

    it.each([
        { methodId: 'fixture_card', gatewayId: 'fixture_gateway' },
        { methodId: 'fixture-card', gatewayId: 'fixture-gateway' },
    ])('rehearses withdrawal of the selected local card $methodId', async (pair) => {
        const fixture = {
            ...checkoutWithShippingAndBilling,
            consignments: checkoutWithShippingAndBilling.consignments.map((item) => ({
                ...item,
                selectedShippingOption: undefined,
                selectedPickupOption: { pickupMethodId: 2 },
            })),
        };
        const fixtureMethod = {
            ...payments[2],
            id: pair.methodId,
            gateway: pair.gatewayId,
            config: { ...payments[2].config, displayName: 'Fixture card' },
        };
        const cheque = {
            ...payments[0],
            id: 'cheque',
            config: { ...payments[0].config, displayName: 'Check' },
        };
        const known = [cheque, payments[2]];
        const endpoint = 'https://validator.example/validate';
        const warehouse = {
            id: 'powell',
            label: 'Powell',
            pickupLabel: 'Powell pickup',
            locationId: 2,
            pickupMethodId: 2,
            allowShipping: false,
        };
        const revision = 'synthetic-revision';
        let offered = [...known, fixtureMethod];
        let reads = 0;
        let claims = 0;

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            checkout: fixture,
        });
        checkout.setRequestHandler(
            http.get('/api/storefront/checkout/*', () => HttpResponse.json(fixture)),
        );
        checkout.setRequestHandler(
            http.get('/api/storefront/payments', () =>
                HttpResponse.json([...known, fixtureMethod]),
            ),
        );
        checkout.setRequestHandler(
            http.post(endpoint, async ({ request }) => {
                const body = (await request.json()) as {
                    cartId: string;
                    submission?: unknown;
                    payment?: unknown;
                };

                if (body.payment) {
                    claims++;

                    return HttpResponse.json({}, { status: 409 });
                }

                reads++;

                return HttpResponse.json({
                    version: 1,
                    cartId: body.cartId,
                    revision,
                    warehouse,
                    submission: body.submission,
                    paymentAuthorizations: offered.map((m) => ({
                        version: 1,
                        methodId: m.id,
                        gatewayId: m.gateway,
                        testMode: m.id !== 'cheque',
                        token: `synthetic-${m.id}`,
                        expiresAt: 9999999999,
                    })),
                });
            }),
        );

        const native = jest
            .spyOn(checkoutService, 'submitOrder')
            .mockRejectedValue(new Error('Forbidden test order'));
        const init = jest
            .spyOn(checkoutService, 'initializePayment')
            .mockImplementation(async () => checkoutService.getState());

        window.warehouseCheckout = {
            version: 1,
            preview: true,
            cartId: fixture.id,
            warehouse,
            validation: { endpoint, revision, token: 'fixture', expiresAt: 9999999999 },
        };

        const deployment = jest
            .spyOn(warehouseDeployment, 'getWarehouseDeployment')
            .mockReturnValue({
                mode: 'development',
                stores: [
                    {
                        checkoutOrigin: window.location.origin,
                        validationEndpoint: endpoint,
                        localCardPreview: pair,
                        allowCheckTest: true,
                        allowTestProvider: true,
                    },
                ],
            });

        try {
            await validateCurrentWarehouse();
            expect(paymentGrants()?.map((g) => g.methodId)).toEqual([
                'cheque',
                'bigpaypay',
                pair.methodId,
            ]);
            render(<CheckoutTest {...defaultProps} />);

            const radio = await screen.findByRole('radio', { name: /^Fixture card/ });

            await userEvent.click(radio);
            expect(radio).toBeChecked();

            const button = screen.getByRole('button', { name: /place order/i });
            const warning =
                'This payment method is no longer available. Please choose another payment method.';

            expect(button).toBeEnabled();
            expect(screen.queryByText(warning)).not.toBeInTheDocument();
            expect(
                mapToOrderRequestBody(
                    { paymentProviderRadio: (radio as HTMLInputElement).value },
                    true,
                ).payment,
            ).toEqual(pair);
            offered = known;
            await act(async () => validateCurrentWarehouse());
            expect(paymentGrants()?.map((g) => g.methodId)).toEqual(['cheque', 'bigpaypay']);
            expect(
                screen.getByRole('radio', { name: /^Fixture card/, checked: true }),
            ).toBeInTheDocument();

            const readsBeforeClick = reads;

            expect(screen.getByText(warning)).toBeVisible();
            expect(button).toHaveAccessibleDescription(warning);
            expect(button).toBeDisabled();
            await userEvent.click(button);
            expect(reads).toBe(readsBeforeClick);

            const selectRemainingMethod = async (name: RegExp) => {
                const alternate = screen.getByRole('radio', { name });

                await userEvent.click(alternate);
                expect(alternate).toBeChecked();
                expect(screen.queryByText(warning)).not.toBeInTheDocument();
                expect(button).toBeEnabled();

                const methodId = (alternate as HTMLInputElement).value;

                expect(() =>
                    assertTestPayment({
                        methodId,
                        selectedMethodId: methodId,
                        customSubmit: false,
                        usesStoredInstrument: false,
                        shouldSaveInstrument: false,
                    }),
                ).not.toThrow();
            };

            await selectRemainingMethod(/^Check$/);
            await userEvent.click(radio);
            expect(button).toBeDisabled();
            await selectRemainingMethod(/^Test Payment Provider/i);

            const noMethods = 'No payment methods are available for this checkout right now.';

            checkout.setRequestHandler(
                http.post(endpoint, () => HttpResponse.json({}, { status: 503 }), { once: true }),
            );
            await expect(validateCurrentWarehouse()).rejects.toThrow(
                'Warehouse verification failed',
            );
            expect(screen.queryByText(noMethods)).not.toBeInTheDocument();

            offered = [];
            await act(async () => validateCurrentWarehouse());
            expect(screen.getByText(noMethods)).toBeVisible();
            expect(button).toBeDisabled();
            expect(button).toHaveAccessibleDescription(noMethods);

            const check = screen.getByRole('radio', { name: /^Check$/ });

            await userEvent.click(check);
            expect(check).toBeChecked();
            expect(button).toBeDisabled();
            expect(button).toHaveAccessibleDescription(noMethods);

            offered = [cheque];
            await act(async () => validateCurrentWarehouse());
            expect(check).toBeChecked();
            expect(screen.queryByText(noMethods)).not.toBeInTheDocument();
            expect(button).toBeEnabled();
            expect(button).not.toHaveAttribute('aria-describedby');
        } finally {
            acceptPaymentGrants(undefined);
            delete window.warehouseCheckout;
            deployment.mockRestore();
            init.mockRestore();

            const nativeCalls = native.mock.calls.length;

            native.mockRestore();
            expect(claims).toBe(0);
            expect(nativeCalls).toBe(0);
        }
    });

    it('tracks selected payment method on initial load', async () => {
        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(analyticsTracker.selectedPaymentMethod).toHaveBeenCalledWith(
            'Pay in Store',
            'instore',
        );
        expect(analyticsTracker.selectedPaymentMethod).toHaveBeenCalledTimes(1);
    });

    it('selects another payment method and places the order successfully', async () => {
        checkout.setRequestHandler(
            http.post('/internalapi/v1/checkout/order', () => HttpResponse.json(orderResponse)),
        );
        checkout.setRequestHandler(
            http.get('/api/storefront/orders/*', () => HttpResponse.json(orderResponse)),
        );

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(
            screen.getByRole('radio', { name: 'Pay in Store', checked: true }),
        ).toBeInTheDocument();

        await act(async () =>
            userEvent.click(screen.getByRole('radio', { name: 'Cash on Delivery' })),
        );

        expect(
            await screen.findByRole('radio', { name: 'Cash on Delivery', checked: true }),
        ).toBeInTheDocument();

        await act(async () => userEvent.click(screen.getByText('Place Order')));

        expect(replaceLocation).toHaveBeenCalledWith('/order-confirmation');
    });

    it('does not place the order when embedded billing (enhancedThemeV1) is invalid', async () => {
        const enhancedThemeV1Config = {
            ...checkoutSettings,
            storeConfig: {
                ...checkoutSettings.storeConfig,
                checkoutSettings: {
                    ...checkoutSettings.storeConfig.checkoutSettings,
                    checkoutUserExperienceSettings: {
                        ...checkoutSettings.storeConfig.checkoutSettings
                            .checkoutUserExperienceSettings,
                        enhancedCheckoutThemeV1: true,
                    },
                },
            },
        };

        mockEnsureBillingAddressSaved = jest.fn<Promise<boolean>, []>().mockResolvedValue(false);

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            config: enhancedThemeV1Config,
        });

        const submitOrderSpy = jest.spyOn(checkoutService, 'submitOrder');

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        await act(async () => userEvent.click(screen.getByText('Place order')));

        expect(mockEnsureBillingAddressSaved).toHaveBeenCalled();
        expect(submitOrderSpy).not.toHaveBeenCalled();
        expect(replaceLocation).not.toHaveBeenCalled();
        expect(screen.queryByTestId('loading-overlay')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /place order/i })).toBeEnabled();
    });

    describe('when saving the billing address on submit changes the total (enhancedThemeV1)', () => {
        const scrollIntoViewMock = jest.fn();

        beforeAll(() => {
            window.HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;
        });

        beforeEach(() => {
            scrollIntoViewMock.mockClear();

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            // Typed postal code saved by the pre-submit save, with a tax change.
            checkout.updateCheckout('put', '/checkouts/*/billing-address/*', {
                ...checkoutWithShippingAndBilling,
                grandTotal: checkoutWithShippingAndBilling.grandTotal + 1,
                billingAddress: {
                    ...checkoutWithShippingAndBilling.billingAddress,
                    postalCode: '90210',
                } as BillingAddress,
            });

            mockEnsureBillingAddressSaved = jest.fn(async () => {
                await checkoutService.updateBillingAddress({ postalCode: '90210' });

                return true;
            });
        });

        it('does not place the order and scrolls the price changed alert into view', async () => {
            const submitOrderSpy = jest.spyOn(checkoutService, 'submitOrder');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await act(async () => userEvent.click(screen.getByText('Place order')));

            expect(mockEnsureBillingAddressSaved).toHaveBeenCalled();
            expect(submitOrderSpy).not.toHaveBeenCalled();

            const alert = await screen.findByTestId('price-changed-alert');

            // The alert scrolls last, so the methods reload doesn't pull the page away.
            await waitFor(() => expect(scrollIntoViewMock).toHaveBeenCalled());
            expect(scrollIntoViewMock.mock.instances.at(-1)).toBe(alert);
            await waitFor(() =>
                expect(screen.queryByTestId('loading-overlay')).not.toBeInTheDocument(),
            );
            expect(screen.getByRole('button', { name: /place order/i })).toBeEnabled();
        });

        it('places the order on the next click once the total is unchanged', async () => {
            const submitOrderSpy = jest.spyOn(checkoutService, 'submitOrder');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await act(async () => userEvent.click(screen.getByText('Place order')));

            await screen.findByTestId('price-changed-alert');

            mockEnsureBillingAddressSaved.mockResolvedValue(true);

            await act(async () => userEvent.click(screen.getByText('Place order')));

            await waitFor(() => expect(submitOrderSpy).toHaveBeenCalled());
            expect(screen.queryByTestId('price-changed-alert')).not.toBeInTheDocument();
        });
    });

    describe('when a billing address save changes the total outside submit (enhancedThemeV1)', () => {
        const scrollIntoViewMock = jest.fn();

        beforeAll(() => {
            window.HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;
        });

        beforeEach(() => {
            scrollIntoViewMock.mockClear();
            mockEnsureBillingAddressSaved = jest.fn<Promise<boolean>, []>().mockResolvedValue(true);

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });
        });

        it('does not show the price changed alert or scroll away while the shopper edits the billing address', async () => {
            checkout.updateCheckout('put', '/checkouts/*/billing-address/*', {
                ...checkoutWithShippingAndBilling,
                grandTotal: checkoutWithShippingAndBilling.grandTotal + 1,
                billingAddress: {
                    ...checkoutWithShippingAndBilling.billingAddress,
                    postalCode: '90210',
                } as BillingAddress,
            });

            const loadPaymentMethodsSpy = jest.spyOn(checkoutService, 'loadPaymentMethods');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            act(() => screen.getByTestId('billing-block-probe').focus());

            await act(async () => {
                await checkoutService.updateBillingAddress({ postalCode: '90210' });
            });

            await waitFor(() => expect(loadPaymentMethodsSpy).toHaveBeenCalledTimes(2));
            expect(screen.queryByTestId('price-changed-alert')).not.toBeInTheDocument();
            expect(scrollIntoViewMock).not.toHaveBeenCalled();
        });

        it('scrolls to the payment methods without the price changed alert when the total changes for another reason', async () => {
            checkout.updateCheckout('put', '/checkout/*', {
                ...checkoutWithShippingAndBilling,
                grandTotal: checkoutWithShippingAndBilling.grandTotal + 1,
            });

            const loadPaymentMethodsSpy = jest.spyOn(checkoutService, 'loadPaymentMethods');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await act(async () => {
                await checkoutService.updateCheckout({ customerMessage: 'gift wrap please' });
            });

            await waitFor(() => expect(loadPaymentMethodsSpy).toHaveBeenCalledTimes(2));
            expect(screen.queryByTestId('price-changed-alert')).not.toBeInTheDocument();
            expect(scrollIntoViewMock).toHaveBeenCalled();
        });
    });

    it('disables Place Order while the embedded billing (enhancedThemeV1) address is being persisted', async () => {
        const enhancedThemeV1Config = {
            ...checkoutSettings,
            storeConfig: {
                ...checkoutSettings.storeConfig,
                checkoutSettings: {
                    ...checkoutSettings.storeConfig.checkoutSettings,
                    checkoutUserExperienceSettings: {
                        ...checkoutSettings.storeConfig.checkoutSettings
                            .checkoutUserExperienceSettings,
                        enhancedCheckoutThemeV1: true,
                    },
                },
            },
        };

        mockEnsureBillingAddressSaved = jest.fn<Promise<boolean>, []>().mockResolvedValue(true);

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            config: enhancedThemeV1Config,
        });

        // Keep the billing-address update in flight so isUpdatingBillingAddress
        // stays true while we assert the submit button is disabled.
        checkout.setRequestHandler(
            http.put(
                '/api/storefront/checkouts/*/billing-address/*',
                () => new Promise<never>(() => undefined),
            ),
        );

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        await act(async () => {
            void checkoutService.updateBillingAddress({});
        });

        await waitFor(() =>
            // eslint-disable-next-line jest-dom/prefer-to-have-attribute
            expect(
                screen.getByRole('button', { name: /place order/i }).hasAttribute('disabled'),
            ).toBeTruthy(),
        );
    });

    it('keeps the overlay from billing save through verification and order submission', async () => {
        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            config: enhancedThemeV1Config,
        });

        let finishBilling!: (valid: boolean) => void;
        let finishVerification!: () => void;
        let finishOrder!: () => void;
        const verification = new Promise<void>((resolve) => {
            finishVerification = resolve;
        });
        const order = new Promise<void>((resolve) => {
            finishOrder = resolve;
        });

        mockEnsureBillingAddressSaved = jest.fn(
            () =>
                new Promise<boolean>((resolve) => {
                    finishBilling = resolve;
                }),
        );

        const guard = jest
            .spyOn(warehouseSubmission, 'submitWithWarehouseValidation')
            .mockImplementation(async (_service, prepare, execute) => {
                if (!(await prepare())) return;
                await verification;

                return execute();
            });
        const submitOrder = jest
            .spyOn(checkoutService, 'submitOrder')
            .mockImplementation(async () => {
                await order;

                return checkoutService.getState();
            });

        try {
            render(<CheckoutTest {...defaultProps} />);
            await checkout.waitForPaymentStep();
            await userEvent.click(screen.getByRole('button', { name: /place order/i }));

            const overlay = await screen.findByTestId('loading-overlay');

            expect(screen.getByRole('button', { name: /place order/i })).toBeDisabled();
            await act(async () => finishBilling(true));
            expect(submitOrder).not.toHaveBeenCalled();
            expect(screen.getByTestId('loading-overlay')).toBe(overlay);

            await act(async () => finishVerification());
            expect(submitOrder).toHaveBeenCalledTimes(1);
            // This mock leaves every SDK loading flag false, exposing the original gap.
            expect(checkoutService.getState().statuses.isSubmittingOrder()).toBe(false);
            expect(screen.getByTestId('loading-overlay')).toBe(overlay);

            await act(async () => finishOrder());
            await waitFor(() =>
                expect(replaceLocation).toHaveBeenCalledWith('/order-confirmation'),
            );
            expect(screen.queryByRole('button', { name: /place order/i })).not.toBeInTheDocument();
        } finally {
            guard.mockRestore();
            submitOrder.mockRestore();
        }
    });

    it('clears the submission overlay after a payment error and allows retry', async () => {
        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            config: enhancedThemeV1Config,
        });
        mockEnsureBillingAddressSaved = jest.fn<Promise<boolean>, []>().mockResolvedValue(true);

        const submitOrder = jest
            .spyOn(checkoutService, 'submitOrder')
            .mockRejectedValue(new Error('Payment could not be completed.'));

        try {
            render(<CheckoutTest {...defaultProps} />);
            await checkout.waitForPaymentStep();
            await userEvent.click(screen.getByRole('button', { name: /place order/i }));
            await waitFor(() => expect(submitOrder).toHaveBeenCalledTimes(1));
            await waitFor(() =>
                expect(screen.queryByTestId('loading-overlay')).not.toBeInTheDocument(),
            );
            expect(screen.getByRole('button', { name: /place order/i })).toBeEnabled();
            expect(replaceLocation).not.toHaveBeenCalled();
            await userEvent.click(screen.getByRole('button', { name: /place order/i }));
            await waitFor(() => expect(submitOrder).toHaveBeenCalledTimes(2));
        } finally {
            submitOrder.mockRestore();
        }
    });

    it('overlays the payment form while the order is being placed (enhancedThemeV1)', async () => {
        mockEnsureBillingAddressSaved = jest.fn<Promise<boolean>, []>().mockResolvedValue(true);

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            config: enhancedThemeV1Config,
        });

        checkout.setRequestHandler(
            http.post('/internalapi/v1/checkout/order', () => new Promise<never>(() => undefined)),
        );

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(screen.queryByTestId('loading-overlay')).not.toBeInTheDocument();

        await act(async () => userEvent.click(screen.getByText('Place order')));

        expect(await screen.findByTestId('loading-overlay')).toBeInTheDocument();
    });

    it('overlays the payment form and disables Place Order while methods reload for a cart total change', async () => {
        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        let resolvePaymentsResponse!: () => void;
        const paymentsResponseBlocker = new Promise<void>((resolve) => {
            resolvePaymentsResponse = resolve;
        });

        checkout.setRequestHandler(
            http.get('/api/storefront/payments', async () => {
                await paymentsResponseBlocker;

                return HttpResponse.json(payments);
            }),
        );
        checkout.updateCheckout('put', '/checkout/*', {
            ...checkoutWithShippingAndBilling,
            grandTotal: checkoutWithShippingAndBilling.grandTotal + 1,
        });

        await act(async () => {
            await checkoutService.updateCheckout({ customerMessage: 'gift wrap please' });
        });

        await screen.findByTestId('loading-overlay');

        const placeOrderButton = screen.getByRole<HTMLButtonElement>('button', {
            name: /place order/i,
        });

        expect(placeOrderButton.disabled).toBe(true);

        await act(async () => {
            resolvePaymentsResponse();
        });

        await waitFor(() =>
            expect(screen.queryByTestId('loading-overlay')).not.toBeInTheDocument(),
        );
        expect(placeOrderButton.disabled).toBe(false);
    });

    describe('billing country change (enhancedThemeV1)', () => {
        const scrollIntoViewMock = jest.fn();

        beforeAll(() => {
            window.HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;
        });

        const mockBillingAddressPut = (countryCode: string, country: string) => {
            checkout.updateCheckout('put', '/checkouts/*/billing-address/*', {
                ...checkoutWithShippingAndBilling,
                billingAddress: {
                    ...checkoutWithShippingAndBilling.billingAddress,
                    country,
                    countryCode,
                    stateOrProvince: '',
                    stateOrProvinceCode: '',
                } as BillingAddress,
            });
        };

        beforeEach(() => {
            scrollIntoViewMock.mockClear();
            mockEnsureBillingAddressSaved = jest.fn<Promise<boolean>, []>().mockResolvedValue(true);
        });

        it('does not reload payment methods or show the refresh note on initial load', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            const loadPaymentMethodsSpy = jest.spyOn(checkoutService, 'loadPaymentMethods');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            expect(loadPaymentMethodsSpy).toHaveBeenCalledTimes(1);
            expect(screen.queryByTestId('payment-methods-refresh-alert')).not.toBeInTheDocument();
        });

        it('reloads payment methods without the refresh note when the billing form requests it', async () => {
            let reloadPaymentMethods: (() => Promise<void>) | undefined;

            mockPaymentContextEffect = (context) => {
                reloadPaymentMethods = context.reloadPaymentMethods;
            };

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            const loadPaymentMethodsSpy = jest.spyOn(checkoutService, 'loadPaymentMethods');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            const initialCalls = loadPaymentMethodsSpy.mock.calls.length;

            await act(async () => {
                await reloadPaymentMethods?.();
            });

            expect(loadPaymentMethodsSpy).toHaveBeenCalledTimes(initialCalls + 1);
            expect(screen.queryByTestId('payment-methods-refresh-alert')).not.toBeInTheDocument();
        });

        it('reloads payment methods in place when the billing country changes', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            const loadPaymentMethodsSpy = jest.spyOn(checkoutService, 'loadPaymentMethods');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            const initialCalls = loadPaymentMethodsSpy.mock.calls.length;

            await userEvent.type(screen.getByTestId('billing-block-probe'), 'still-mounted');

            mockBillingAddressPut('US', 'United States');

            await act(async () => {
                await checkoutService.updateBillingAddress({ countryCode: 'US' });
            });

            await waitFor(() =>
                expect(loadPaymentMethodsSpy).toHaveBeenCalledTimes(initialCalls + 1),
            );

            expect(screen.getByTestId<HTMLInputElement>('billing-block-probe').value).toBe(
                'still-mounted',
            );
            expect(screen.getByRole('radio', { name: 'Pay in Store' })).toBeInTheDocument();
        });

        it('disables Place Order and overlays the method list while the reload is in flight', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            mockBillingAddressPut('US', 'United States');

            let resolvePaymentsResponse!: () => void;
            const paymentsResponseBlocker = new Promise<void>((resolve) => {
                resolvePaymentsResponse = resolve;
            });

            checkout.setRequestHandler(
                http.get('/api/storefront/payments', async () => {
                    await paymentsResponseBlocker;

                    return HttpResponse.json(payments);
                }),
            );

            await act(async () => {
                await checkoutService.updateBillingAddress({ countryCode: 'US' });
            });

            await screen.findByTestId('loading-overlay');

            const placeOrderButton = screen.getByRole<HTMLButtonElement>('button', {
                name: /place order/i,
            });

            expect(placeOrderButton.disabled).toBe(true);
            expect(scrollIntoViewMock).toHaveBeenCalled();

            await act(async () => {
                resolvePaymentsResponse();
            });

            await waitFor(() =>
                expect(screen.queryByTestId('loading-overlay')).not.toBeInTheDocument(),
            );
            expect(placeOrderButton.disabled).toBe(false);
        });

        it('does not reload payment methods for a billing update that keeps the same country', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            const loadPaymentMethodsSpy = jest.spyOn(checkoutService, 'loadPaymentMethods');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            const initialCalls = loadPaymentMethodsSpy.mock.calls.length;

            mockBillingAddressPut('AU', 'Australia');

            await act(async () => {
                await checkoutService.updateBillingAddress({});
            });

            expect(loadPaymentMethodsSpy).toHaveBeenCalledTimes(initialCalls);
        });

        it('shows a dismissible note when the list refreshes and the selection survives', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            mockBillingAddressPut('US', 'United States');

            await act(async () => {
                await checkoutService.updateBillingAddress({ countryCode: 'US' });
            });

            expect(
                await screen.findByText(
                    'Payment options updated for United States as the billing country.',
                ),
            ).toBeInTheDocument();
            expect(
                screen.getByRole('radio', { name: 'Pay in Store', checked: true }),
            ).toBeInTheDocument();

            await act(async () =>
                userEvent.click(
                    within(screen.getByTestId('payment-methods-refresh-alert')).getByRole(
                        'button',
                        {
                            name: 'Close',
                        },
                    ),
                ),
            );

            expect(screen.queryByTestId('payment-methods-refresh-alert')).not.toBeInTheDocument();
        });

        it('prompts to select another method when the selection is gone after the refresh', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await waitFor(() => {
                expect(screen.getByRole('radio', { name: 'Pay in Store' })).toHaveFocus();
            });

            mockBillingAddressPut('US', 'United States');
            checkout.setRequestHandler(
                http.get('/api/storefront/payments', () =>
                    HttpResponse.json(payments.filter(({ id }) => id !== 'instore')),
                ),
            );

            await act(async () => {
                await checkoutService.updateBillingAddress({ countryCode: 'US' });
            });

            expect(
                await screen.findByText(
                    "Payment options reloaded for United States as the billing country. Pay in Store isn't available in this country, please select another payment method.",
                ),
            ).toBeInTheDocument();
            await waitFor(() => {
                expect(screen.getByTestId('payment-methods-refresh-alert')).toHaveFocus();
            });

            expect(
                await screen.findByRole('radio', { name: 'Cash on Delivery', checked: true }),
            ).toBeInTheDocument();
        });

        it('falls back to the default method when the selected method is removed by the refresh', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            // Move off the default method so the fallback is observable.
            await act(async () =>
                userEvent.click(screen.getByRole('radio', { name: 'Cash on Delivery' })),
            );

            expect(
                screen.getByRole('radio', { name: 'Cash on Delivery', checked: true }),
            ).toBeInTheDocument();

            jest.mocked(analyticsTracker.selectedPaymentMethod)?.mockClear();

            mockBillingAddressPut('US', 'United States');
            checkout.setRequestHandler(
                http.get('/api/storefront/payments', () =>
                    HttpResponse.json(payments.filter(({ id }) => id !== 'cod')),
                ),
            );

            await act(async () => {
                await checkoutService.updateBillingAddress({ countryCode: 'US' });
            });

            expect(
                await screen.findByRole('radio', { name: 'Pay in Store', checked: true }),
            ).toBeInTheDocument();
            expect(
                screen.queryByRole('radio', { name: 'Cash on Delivery' }),
            ).not.toBeInTheDocument();

            // The automatic fallback must not dismiss the refresh alert...
            expect(screen.getByTestId('payment-methods-refresh-alert')).toBeInTheDocument();
            // ...nor surface an error modal from deinitializing the removed method.
            expect(screen.queryByText("Something's gone wrong")).not.toBeInTheDocument();

            // Exactly one analytics event for the fallback, despite the checklist echo.
            expect(analyticsTracker.selectedPaymentMethod).toHaveBeenCalledTimes(1);
            expect(analyticsTracker.selectedPaymentMethod).toHaveBeenCalledWith(
                'Pay in Store',
                'instore',
            );
        });

        it('keeps the selected method after a cart total reload', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            const loadPaymentMethodsSpy = jest.spyOn(checkoutService, 'loadPaymentMethods');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await act(async () =>
                userEvent.click(screen.getByRole('radio', { name: 'Cash on Delivery' })),
            );

            const callsBeforeTotalChange = loadPaymentMethodsSpy.mock.calls.length;

            checkout.updateCheckout('put', '/checkout/*', {
                ...checkoutWithShippingAndBilling,
                grandTotal: checkoutWithShippingAndBilling.grandTotal + 1,
            });

            await act(async () => {
                await checkoutService.updateCheckout({ customerMessage: 'gift wrap please' });
            });

            await waitFor(() =>
                expect(loadPaymentMethodsSpy.mock.calls.length).toBeGreaterThan(
                    callsBeforeTotalChange,
                ),
            );

            expect(
                screen.getByRole('radio', { name: 'Cash on Delivery', checked: true }),
            ).toBeInTheDocument();
        });

        it('falls back to the default method after a cart total reload', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await act(async () =>
                userEvent.click(screen.getByRole('radio', { name: 'Cash on Delivery' })),
            );

            checkout.setRequestHandler(
                http.get('/api/storefront/payments', () =>
                    HttpResponse.json(payments.filter(({ id }) => id !== 'cod')),
                ),
            );

            checkout.updateCheckout('put', '/checkout/*', {
                ...checkoutWithShippingAndBilling,
                grandTotal: checkoutWithShippingAndBilling.grandTotal + 1,
            });

            await act(async () => {
                await checkoutService.updateCheckout({ customerMessage: 'gift wrap please' });
            });

            expect(
                await screen.findByRole('radio', { name: 'Pay in Store', checked: true }),
            ).toBeInTheDocument();
            expect(screen.queryByText("Something's gone wrong")).not.toBeInTheDocument();
        });

        it('falls back to the default method when the order is rejected with payment_method_invalid', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            const loadPaymentMethodsSpy = jest.spyOn(checkoutService, 'loadPaymentMethods');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await act(async () =>
                userEvent.click(screen.getByRole('radio', { name: 'Cash on Delivery' })),
            );

            const callsBeforeSubmit = loadPaymentMethodsSpy.mock.calls.length;

            checkout.setRequestHandler(
                // Shaped as an internal error response so the SDK maps it to a
                // PaymentMethodInvalidError (type: 'payment_method_invalid').
                http.post('/internalapi/v1/checkout/order', () =>
                    HttpResponse.json(
                        {
                            errors: {},
                            status: 400,
                            title: 'Payment method is invalid.',
                            type: 'invalid_payment_provider',
                        },
                        { status: 400 },
                    ),
                ),
            );
            checkout.setRequestHandler(
                http.get('/api/storefront/payments', () =>
                    HttpResponse.json(payments.filter(({ id }) => id !== 'cod')),
                ),
            );

            await act(async () => {
                await userEvent.click(screen.getByText(/place order/i));
            });

            await waitFor(() =>
                expect(loadPaymentMethodsSpy.mock.calls.length).toBeGreaterThan(callsBeforeSubmit),
            );

            expect(
                await screen.findByRole('radio', { name: 'Pay in Store', checked: true }),
            ).toBeInTheDocument();

            // Only the intended payment_method_invalid modal - tearing down the removed
            // method must not add a MissingPaymentMethod error on top of it.
            expect(screen.getByRole('dialog')).toHaveTextContent(
                'The selected payment method is no longer valid. Click OK to see the most up-to-date payment methods.',
            );
        });

        it('does not re-track the selection when it survives a country reload', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await act(async () =>
                userEvent.click(screen.getByRole('radio', { name: 'Cash on Delivery' })),
            );

            jest.mocked(analyticsTracker.selectedPaymentMethod)?.mockClear();

            mockBillingAddressPut('US', 'United States');

            await act(async () => {
                await checkoutService.updateBillingAddress({ countryCode: 'US' });
            });

            await screen.findByTestId('payment-methods-refresh-alert');

            expect(analyticsTracker.selectedPaymentMethod).not.toHaveBeenCalled();
        });

        it('clears the refresh note when the methods reload for a cart total change', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            mockBillingAddressPut('US', 'United States');

            await act(async () => {
                await checkoutService.updateBillingAddress({ countryCode: 'US' });
            });

            await screen.findByTestId('payment-methods-refresh-alert');

            checkout.updateCheckout('put', '/checkout/*', {
                ...checkoutWithShippingAndBilling,
                billingAddress: {
                    ...checkoutWithShippingAndBilling.billingAddress,
                    country: 'United States',
                    countryCode: 'US',
                } as BillingAddress,
                grandTotal: checkoutWithShippingAndBilling.grandTotal + 1,
            });

            await act(async () => {
                await checkoutService.updateCheckout({ customerMessage: 'gift wrap please' });
            });

            await waitFor(() =>
                expect(
                    screen.queryByTestId('payment-methods-refresh-alert'),
                ).not.toBeInTheDocument(),
            );
        });

        it('dismisses the refresh note once the shopper selects a payment method', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            mockBillingAddressPut('US', 'United States');

            await act(async () => {
                await checkoutService.updateBillingAddress({ countryCode: 'US' });
            });

            await screen.findByTestId('payment-methods-refresh-alert');

            await act(async () =>
                userEvent.click(screen.getByRole('radio', { name: 'Cash on Delivery' })),
            );

            expect(screen.queryByTestId('payment-methods-refresh-alert')).not.toBeInTheDocument();
        });

        it('stops watching the billing country after unmount', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            const loadPaymentMethodsSpy = jest.spyOn(checkoutService, 'loadPaymentMethods');

            const { unmount } = render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            const initialCalls = loadPaymentMethodsSpy.mock.calls.length;

            unmount();

            mockBillingAddressPut('US', 'United States');

            await act(async () => {
                await checkoutService.updateBillingAddress({ countryCode: 'US' });
            });

            expect(loadPaymentMethodsSpy).toHaveBeenCalledTimes(initialCalls);
        });
    });

    describe('geo billing country fallback (enhancedThemeV1)', () => {
        const checkoutWithGeoBillingCountry = {
            ...checkoutWithShipping,
            billingAddress: {
                ...checkoutWithShipping.billingAddress,
                country: 'Australia',
                countryCode: 'AU',
            },
        };

        let requestOrder: string[];
        let billingAddressPutBody: Record<string, unknown> | undefined;

        const trackPaymentMethodsRequest = () =>
            checkout.setRequestHandler(
                http.get('/api/storefront/payments', () => {
                    requestOrder.push('payment-methods');

                    return HttpResponse.json(payments);
                }),
            );

        beforeEach(() => {
            requestOrder = [];
            billingAddressPutBody = undefined;
            mockEnsureBillingAddressSaved = jest.fn<Promise<boolean>, []>().mockResolvedValue(true);
        });

        it('persists the geo country as billing country before loading payment methods', async () => {
            checkout.setRequestHandler(
                http.put('/api/storefront/checkouts/*/billing-address/*', async ({ request }) => {
                    requestOrder.push('billing-address');
                    billingAddressPutBody = (await request.json()) as Record<string, unknown>;

                    return HttpResponse.json(checkoutWithGeoBillingCountry);
                }),
            );
            trackPaymentMethodsRequest();

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShipping, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            expect(billingAddressPutBody).toEqual(
                expect.objectContaining({
                    countryCode: checkoutSettings.context.geoCountryCode,
                    email: checkoutWithShipping.billingAddress?.email,
                }),
            );
            expect(requestOrder.slice(0, 2)).toEqual(['billing-address', 'payment-methods']);
            expect(checkoutService.getState().data.getCheckout()?.billingAddress?.countryCode).toBe(
                'AU',
            );
        });

        it('does not persist the billing country when one is already saved', async () => {
            const updateBillingAddressSpy = jest.fn();

            checkout.setRequestHandler(
                http.put('/api/storefront/checkouts/*/billing-address/*', () => {
                    updateBillingAddressSpy();

                    return HttpResponse.json(checkoutWithShippingAndBilling);
                }),
            );

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            expect(updateBillingAddressSpy).not.toHaveBeenCalled();
        });

        it('still loads payment methods and logs a warning when persisting fails', async () => {
            checkout.setRequestHandler(
                http.put('/api/storefront/checkouts/*/billing-address/*', () => {
                    requestOrder.push('billing-address');

                    return HttpResponse.json({ type: 'unknown_error' }, { status: 500 });
                }),
            );
            trackPaymentMethodsRequest();

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShipping, {
                config: enhancedThemeV1Config,
            });

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            expect(requestOrder).toContain('payment-methods');
            expect(screen.getByRole('radio', { name: 'Pay in Store' })).toBeInTheDocument();
            expect(defaultProps.errorLogger.log).toHaveBeenCalledWith(
                expect.anything(),
                undefined,
                'warning',
                expect.objectContaining({ stage: 'persist-geo-billing-country' }),
            );
        });
    });

    it('does not submit the order when disableSubmit is called for another method right after the selected one', async () => {
        const paypal = {
            ...payments[0],
            id: 'paypal',
            config: { ...payments[0].config, displayName: 'PayPal' },
        };
        const stripe = {
            ...payments[0],
            id: 'stripe',
            config: { ...payments[0].config, displayName: 'Stripe' },
        };

        checkout.setRequestHandler(
            http.get('/api/storefront/payments', () => HttpResponse.json([paypal, stripe])),
        );

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        // PayPal is first in the list above, so it's selected by default.
        // disableSubmit only reads id/gateway, so minimal stand-ins are enough.
        // Calling disableSubmit for a second, different method straight after it
        // used to wipe out the first method's disabled state before Payment
        // re-rendered.
        const paypalMethod = { id: 'paypal', gateway: null } as unknown as PaymentMethod;
        const stripeMethod = { id: 'stripe', gateway: null } as unknown as PaymentMethod;

        mockPaymentContextEffect = (context) => {
            context.disableSubmit(paypalMethod, true);
            context.disableSubmit(stripeMethod, true);
        };

        const submitOrderSpy = jest.spyOn(checkoutService, 'submitOrder');

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        await userEvent.click(screen.getByText('Place Order'));

        expect(submitOrderSpy).not.toHaveBeenCalled();
    });

    it('goes back to billing step after unmounting the component', async () => {
        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        await userEvent.click(screen.getByRole('radio', { name: 'Pay in Store' }));
        await userEvent.click(screen.getAllByRole('button', { name: 'Edit' })[2]);

        expect(screen.queryByRole('radio')).not.toBeInTheDocument();
        expect(screen.queryByText('Pay in Store')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument();
    });

    it('applies store credit automatically', async () => {
        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            checkout: {
                ...checkoutWithShippingAndBilling,
                customer: {
                    ...customer,
                    storeCredit: 1000,
                },
            },
        });

        checkout.setRequestHandler(
            http.post('api/storefront/checkouts/*/store-credit', () =>
                HttpResponse.json({
                    ...checkoutWithShippingAndBilling,
                    isStoreCreditApplied: true,
                    outstandingBalance: 0,
                    customer: {
                        ...customer,
                        storeCredit: 1000,
                    },
                }),
            ),
        );

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(screen.getByText(/Payment is not required/)).toBeInTheDocument();
    });

    it('does not apply store credit automatically when disableStoreCredit is true', async () => {
        const configWithDisableStoreCredit = {
            ...checkoutSettings,
            storeConfig: {
                ...checkoutSettings.storeConfig,
                checkoutSettings: {
                    ...checkoutSettings.storeConfig.checkoutSettings,
                    capabilities: {
                        ...defaultCapabilities,
                        userJourney: {
                            ...defaultCapabilities.userJourney,
                            disableStoreCredit: true,
                        },
                    },
                },
            },
        };

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            config: configWithDisableStoreCredit,
            checkout: {
                ...checkoutWithShippingAndBilling,
                isStoreCreditApplied: false,
                customer: {
                    ...customer,
                    storeCredit: 1000,
                },
            },
        });

        const applyStoreCreditSpy = jest.spyOn(checkoutService, 'applyStoreCredit');

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(applyStoreCreditSpy).not.toHaveBeenCalledWith(true);
    });

    it('does not render amazon if multi-shipping', async () => {
        const amazonPay = {
            ...payments[0],
            id: 'amazonpay',
            config: {
                ...payments[0].config,
                displayName: 'Amazon Pay',
            },
        };

        checkout.setRequestHandler(
            http.get('/api/storefront/payments', () => HttpResponse.json([payments[0], amazonPay])),
        );

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithMultiShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(screen.getByRole('radio')).toBeInTheDocument();
        expect(screen.queryByText('Amazon Pay')).not.toBeInTheDocument();
    });

    it('does not render bolt if showInCheckout is false', async () => {
        const bolt = {
            ...payments[0],
            id: 'bolt',
            initializationData: { showInCheckout: false },
            config: {
                ...payments[0].config,
                displayName: 'Bolt',
            },
        };

        checkout.setRequestHandler(
            http.get('/api/storefront/payments', () => HttpResponse.json([payments[0], bolt])),
        );

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(screen.getByRole('radio')).toBeInTheDocument();
        expect(screen.queryByText('Bolt')).not.toBeInTheDocument();
    });

    it('does not render methods with braintreelocalmethods id', async () => {
        const braintree = {
            ...payments[0],
            id: 'braintreelocalmethods',
            config: {
                ...payments[0].config,
                displayName: 'BrainTree Local Methods',
            },
        };

        checkout.setRequestHandler(
            http.get('/api/storefront/payments', () => HttpResponse.json([payments[0], braintree])),
        );

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(screen.getByRole('radio')).toBeInTheDocument();
        expect(screen.queryByText(/BrainTree/)).not.toBeInTheDocument();
    });

    it('groups payment methods that match configured prefix when PAYMENTS-5142 experiment is enabled', async () => {
        const facilypay3 = {
            ...payments[0],
            id: 'facilypay_3',
            config: {
                ...payments[0].config,
                displayName: '3x Oney',
            },
        };
        const facilypay6 = {
            ...payments[0],
            id: 'facilypay_6',
            config: {
                ...payments[0].config,
                displayName: '6x Oney',
            },
        };
        const card = {
            ...payments[0],
            id: 'card',
            config: {
                ...payments[0].config,
                displayName: 'Card',
            },
        };

        const configWithGroupingExperiment = {
            ...checkoutSettings,
            storeConfig: {
                ...checkoutSettings.storeConfig,
                checkoutSettings: {
                    ...checkoutSettings.storeConfig.checkoutSettings,
                    features: {
                        ...checkoutSettings.storeConfig.checkoutSettings.features,
                        'PAYMENTS-5142.payment_method_grouping': true,
                    },
                },
            },
        };

        checkout.setRequestHandler(
            http.get('/api/storefront/payments', () =>
                HttpResponse.json([card, facilypay6, facilypay3]),
            ),
        );

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            config: configWithGroupingExperiment,
        });

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(screen.getByRole('radio', { name: 'Oney' })).toBeInTheDocument();
        expect(screen.queryByRole('radio', { name: '3x Oney' })).not.toBeInTheDocument();
        expect(screen.queryByRole('radio', { name: '6x Oney' })).not.toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'Card' })).toBeInTheDocument();
    });

    it('does not group prefixed payment methods when PAYMENTS-5142 experiment is disabled', async () => {
        const facilypay3 = {
            ...payments[0],
            id: 'facilypay_3',
            config: {
                ...payments[0].config,
                displayName: '3x Oney',
            },
        };
        const facilypay6 = {
            ...payments[0],
            id: 'facilypay_6',
            config: {
                ...payments[0].config,
                displayName: '6x Oney',
            },
        };

        const configWithoutGroupingExperiment = {
            ...checkoutSettings,
            storeConfig: {
                ...checkoutSettings.storeConfig,
                checkoutSettings: {
                    ...checkoutSettings.storeConfig.checkoutSettings,
                    features: {
                        ...checkoutSettings.storeConfig.checkoutSettings.features,
                        'PAYMENTS-5142.payment_method_grouping': false,
                    },
                },
            },
        };

        checkout.setRequestHandler(
            http.get('/api/storefront/payments', () => HttpResponse.json([facilypay6, facilypay3])),
        );

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
            config: configWithoutGroupingExperiment,
        });

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(screen.getByRole('radio', { name: '3x Oney' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: '6x Oney' })).toBeInTheDocument();
        expect(screen.queryByRole('radio', { name: 'Oney' })).not.toBeInTheDocument();
    });

    it('does not group payment methods when no configured prefix matches', async () => {
        const installments3 = {
            ...payments[0],
            id: 'installments_3',
            config: {
                ...payments[0].config,
                displayName: '3x Installments',
            },
        };
        const installments6 = {
            ...payments[0],
            id: 'installments_6',
            config: {
                ...payments[0].config,
                displayName: '6x Installments',
            },
        };

        checkout.setRequestHandler(
            http.get('/api/storefront/payments', () =>
                HttpResponse.json([installments3, installments6]),
            ),
        );

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();

        expect(screen.getByRole('radio', { name: '3x Installments' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: '6x Installments' })).toBeInTheDocument();
    });

    it('does not render payment form if there are no methods', async () => {
        checkout.setRequestHandler(
            http.get('/api/storefront/payments', () => HttpResponse.json([])),
        );

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        expect(await screen.findByText('Payment')).toBeInTheDocument();
        expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    });

    it('renders error modal if there is error when submitting order', async () => {
        checkout.setRequestHandler(
            http.post('/internalapi/v1/checkout/order', () =>
                HttpResponse.json(
                    {
                        title: 'The tax provider is unavailable.',
                        type: 'order_error',
                    },
                    { status: 500 },
                ),
            ),
        );

        checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

        render(<CheckoutTest {...defaultProps} />);

        await checkout.waitForPaymentStep();
        await userEvent.click(screen.getByText('Place Order'));

        expect(screen.getByText("Something's gone wrong")).toBeInTheDocument();

        await userEvent.click(screen.getByText('Ok'));

        expect(screen.queryByText("Something's gone wrong")).not.toBeInTheDocument();
    });

    describe('B2B payment methods refresh', () => {
        const createConfigWithPersistB2BMetadata = () => ({
            ...checkoutSettings,
            storeConfig: {
                ...checkoutSettings.storeConfig,
                checkoutSettings: {
                    ...checkoutSettings.storeConfig.checkoutSettings,
                    capabilities: {
                        ...defaultCapabilities,
                        orderConfirmation: {
                            ...defaultCapabilities.orderConfirmation,
                            persistB2BMetadata: true,
                        },
                    },
                },
            },
        });

        it('refreshes B2B payment methods on mount when persistB2BMetadata capability is enabled and orderId is present on checkout', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: createConfigWithPersistB2BMetadata(),
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                    orderId: 12345,
                },
            });

            const refreshSpy = jest
                .spyOn(checkoutService, 'refreshB2BPaymentMethods')
                .mockImplementation(() => Promise.resolve(checkoutService.getState()));

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            expect(refreshSpy).toHaveBeenCalled();
        });

        it('does not refresh B2B payment methods on mount when checkout has no orderId', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: createConfigWithPersistB2BMetadata(),
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                },
            });

            const refreshSpy = jest
                .spyOn(checkoutService, 'refreshB2BPaymentMethods')
                .mockImplementation(() => Promise.resolve(checkoutService.getState()));

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            expect(refreshSpy).not.toHaveBeenCalled();
        });

        it('does not refresh B2B payment methods on mount when persistB2BMetadata capability is disabled even when orderId is present', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    orderId: 12345,
                },
            });

            const refreshSpy = jest
                .spyOn(checkoutService, 'refreshB2BPaymentMethods')
                .mockImplementation(() => Promise.resolve(checkoutService.getState()));

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            expect(refreshSpy).not.toHaveBeenCalled();
        });

        it('refreshes B2B payment methods before submitting order when persistB2BMetadata capability is enabled', async () => {
            checkout.setRequestHandler(
                http.post('/internalapi/v1/checkout/order', () => HttpResponse.json(orderResponse)),
            );
            checkout.setRequestHandler(
                http.get('/api/storefront/orders/*', () => HttpResponse.json(orderResponse)),
            );

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: createConfigWithPersistB2BMetadata(),
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                },
            });

            const refreshSpy = jest
                .spyOn(checkoutService, 'refreshB2BPaymentMethods')
                .mockImplementation(() => Promise.resolve(checkoutService.getState()));
            const submitOrderSpy = jest.spyOn(checkoutService, 'submitOrder');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            refreshSpy.mockClear();

            await act(async () => userEvent.click(screen.getByText('Place Order')));

            expect(refreshSpy).toHaveBeenCalledTimes(1);
            expect(submitOrderSpy).toHaveBeenCalledTimes(1);

            const refreshCallOrder = refreshSpy.mock.invocationCallOrder[0];
            const submitOrderCallOrder = submitOrderSpy.mock.invocationCallOrder[0];

            expect(refreshCallOrder).toBeLessThan(submitOrderCallOrder);
        });

        it('does not refresh B2B payment methods before submitting order when persistB2BMetadata capability is disabled', async () => {
            checkout.setRequestHandler(
                http.post('/internalapi/v1/checkout/order', () => HttpResponse.json(orderResponse)),
            );
            checkout.setRequestHandler(
                http.get('/api/storefront/orders/*', () => HttpResponse.json(orderResponse)),
            );

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

            const refreshSpy = jest
                .spyOn(checkoutService, 'refreshB2BPaymentMethods')
                .mockImplementation(() => Promise.resolve(checkoutService.getState()));

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await act(async () => userEvent.click(screen.getByText('Place Order')));

            expect(refreshSpy).not.toHaveBeenCalled();
        });

        it('completes initialization and renders the payment step when mount-time B2B refresh fails', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: createConfigWithPersistB2BMetadata(),
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                    orderId: 12345,
                },
            });

            jest.spyOn(checkoutService, 'refreshB2BPaymentMethods').mockRejectedValue(
                new Error('B2B payments refresh failed'),
            );

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            expect(screen.getByText(/place order/i)).toBeInTheDocument();
        });

        it('does not submit the order when B2B payment methods refresh fails before submit', async () => {
            checkout.setRequestHandler(
                http.post('/internalapi/v1/checkout/order', () => HttpResponse.json(orderResponse)),
            );

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: createConfigWithPersistB2BMetadata(),
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                },
            });

            jest.spyOn(checkoutService, 'refreshB2BPaymentMethods').mockRejectedValue(
                new Error('B2B payments refresh failed'),
            );

            const submitOrderSpy = jest.spyOn(checkoutService, 'submitOrder');

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await act(async () => userEvent.click(screen.getByText('Place Order')));

            expect(submitOrderSpy).not.toHaveBeenCalled();
        });

        it('persists B2B metadata after finalizing the order on mount when persistB2BMetadata capability is enabled', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: createConfigWithPersistB2BMetadata(),
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                    orderId: 12345,
                },
            });

            jest.spyOn(checkoutService, 'refreshB2BPaymentMethods').mockImplementation(() =>
                Promise.resolve(checkoutService.getState()),
            );
            jest.spyOn(checkoutService, 'finalizeOrderIfNeeded').mockResolvedValue(
                checkoutService.getState(),
            );

            const persistSpy = jest
                .spyOn(checkoutService, 'persistB2BMetadata')
                .mockImplementation(() => Promise.resolve(checkoutService.getState()));

            render(<CheckoutTest {...defaultProps} />);

            await waitFor(() =>
                expect(persistSpy).toHaveBeenCalledWith({
                    isInvoice: false,
                    invoiceComment: undefined,
                    poNumber: undefined,
                    referenceNumber: undefined,
                    extraFields: [],
                    extraInfo: {},
                }),
            );
        });

        it('persists the address extra fields from the checkout object after finalizing on mount', async () => {
            const { billingAddress } = checkoutWithShippingAndBilling;
            const [consignment] = checkoutWithShippingAndBilling.consignments;

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: createConfigWithPersistB2BMetadata(),
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                    orderId: 12345,
                    billingAddress: billingAddress && {
                        ...billingAddress,
                        extraFields: [{ fieldId: '30', fieldValue: 'Finance' }],
                    },
                    consignments: [
                        {
                            ...consignment,
                            shippingAddress: {
                                ...consignment.shippingAddress,
                                extraFields: [{ fieldId: '31', fieldValue: 'B7' }],
                            },
                        },
                    ],
                },
            });

            jest.spyOn(checkoutService, 'refreshB2BPaymentMethods').mockImplementation(() =>
                Promise.resolve(checkoutService.getState()),
            );
            jest.spyOn(checkoutService, 'finalizeOrderIfNeeded').mockResolvedValue(
                checkoutService.getState(),
            );

            const persistSpy = jest
                .spyOn(checkoutService, 'persistB2BMetadata')
                .mockImplementation(() => Promise.resolve(checkoutService.getState()));

            render(<CheckoutTest {...defaultProps} />);

            await waitFor(() =>
                expect(persistSpy).toHaveBeenCalledWith(
                    expect.objectContaining({
                        extraInfo: {
                            addressExtraFields: {
                                billingAddressExtraFields: [
                                    { fieldName: '30', fieldValue: 'Finance' },
                                ],
                                shippingAddressExtraFields: [{ fieldName: '31', fieldValue: 'B7' }],
                            },
                        },
                    }),
                ),
            );
        });

        it('stores the address IDs returned by the order endpoint, persists them and clears them afterwards', async () => {
            checkout.setRequestHandler(
                http.post('/internalapi/v1/checkout/order', () =>
                    HttpResponse.json({
                        ...orderResponse,
                        data: {
                            ...orderResponse.data,
                            order: {
                                ...orderResponse.data.order,
                                b2bMetadata: {
                                    billingAddressId: 111,
                                    shippingAddressId: 222,
                                },
                            },
                        },
                    }),
                ),
            );
            checkout.setRequestHandler(
                http.get('/api/storefront/orders/*', () => HttpResponse.json(orderResponse)),
            );

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: createConfigWithPersistB2BMetadata(),
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                },
            });

            jest.spyOn(checkoutService, 'refreshB2BPaymentMethods').mockImplementation(() =>
                Promise.resolve(checkoutService.getState()),
            );

            const persistSpy = jest
                .spyOn(checkoutService, 'persistB2BMetadata')
                .mockImplementation(() => Promise.resolve(checkoutService.getState()));

            render(<CheckoutTest {...defaultProps} />);

            await checkout.waitForPaymentStep();

            await act(async () => userEvent.click(screen.getByText('Place Order')));

            await waitFor(() =>
                expect(persistSpy).toHaveBeenCalledWith(
                    expect.objectContaining({
                        extraInfo: {
                            billingAddressId: 111,
                            shipppingAddressId: 222,
                        },
                    }),
                ),
            );

            await waitFor(() =>
                expect(B2BSessionStorage.getAddressIds()).toEqual({
                    billingAddressId: undefined,
                    shippingAddressId: undefined,
                }),
            );
        });

        it('persists B2B metadata with isInvoice true and the captured form values when the invoiceRedirect capability is enabled', async () => {
            B2BSessionStorage.setPaymentValues({ invoicePaymentComment: 'Invoice me' });

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: {
                    ...checkoutSettings,
                    storeConfig: {
                        ...checkoutSettings.storeConfig,
                        checkoutSettings: {
                            ...checkoutSettings.storeConfig.checkoutSettings,
                            capabilities: {
                                ...defaultCapabilities,
                                orderConfirmation: {
                                    ...defaultCapabilities.orderConfirmation,
                                    persistB2BMetadata: true,
                                    invoiceRedirect: true,
                                },
                            },
                        },
                    },
                },
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                    orderId: 12345,
                },
            });

            jest.spyOn(checkoutService, 'refreshB2BPaymentMethods').mockImplementation(() =>
                Promise.resolve(checkoutService.getState()),
            );
            jest.spyOn(checkoutService, 'finalizeOrderIfNeeded').mockResolvedValue(
                checkoutService.getState(),
            );

            const persistSpy = jest
                .spyOn(checkoutService, 'persistB2BMetadata')
                .mockImplementation(() => Promise.resolve(checkoutService.getState()));

            render(<CheckoutTest {...defaultProps} />);

            await waitFor(() =>
                expect(persistSpy).toHaveBeenCalledWith(
                    expect.objectContaining({
                        isInvoice: true,
                        invoiceComment: 'Invoice me',
                    }),
                ),
            );
        });

        it('clears B2B sessionStorage even when persisting metadata fails', async () => {
            B2BSessionStorage.setAddressIds({ billingAddressId: 111, shippingAddressId: 222 });

            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: createConfigWithPersistB2BMetadata(),
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                    orderId: 12345,
                },
            });

            jest.spyOn(checkoutService, 'refreshB2BPaymentMethods').mockImplementation(() =>
                Promise.resolve(checkoutService.getState()),
            );
            jest.spyOn(checkoutService, 'finalizeOrderIfNeeded').mockResolvedValue(
                checkoutService.getState(),
            );

            const persistSpy = jest
                .spyOn(checkoutService, 'persistB2BMetadata')
                .mockRejectedValue(new Error('Persist failed'));

            render(<CheckoutTest {...defaultProps} />);

            await waitFor(() => expect(persistSpy).toHaveBeenCalled());

            await waitFor(() =>
                expect(B2BSessionStorage.getAddressIds()).toEqual({
                    billingAddressId: undefined,
                    shippingAddressId: undefined,
                }),
            );
        });

        it('does not persist B2B metadata after finalizing the order on mount when persistB2BMetadata capability is disabled', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                checkout: {
                    ...checkoutWithShippingAndBilling,
                    customer,
                    orderId: 12345,
                },
            });

            const finalizeSpy = jest
                .spyOn(checkoutService, 'finalizeOrderIfNeeded')
                .mockResolvedValue(checkoutService.getState());
            const persistSpy = jest
                .spyOn(checkoutService, 'persistB2BMetadata')
                .mockImplementation(() => Promise.resolve(checkoutService.getState()));

            render(<CheckoutTest {...defaultProps} />);

            await waitFor(() => expect(finalizeSpy).toHaveBeenCalled());

            expect(persistSpy).not.toHaveBeenCalled();
        });
    });

    describe('PI-5643.google_pay_handle_unsuccessful_3ds_check experiment', () => {
        const createConfigWithExperimentOn = () => ({
            ...checkoutSettings,
            storeConfig: {
                ...checkoutSettings.storeConfig,
                checkoutSettings: {
                    ...checkoutSettings.storeConfig.checkoutSettings,
                    features: {
                        ...checkoutSettings.storeConfig.checkoutSettings.features,
                        'PI-5643.google_pay_handle_unsuccessful_3ds_check': true,
                    },
                },
            },
        });

        it('registers the Google Pay gateway-variant strategies for finalizeOrderIfNeeded when the experiment is on', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling, {
                config: createConfigWithExperimentOn(),
            });

            const finalizeSpy = jest
                .spyOn(checkoutService, 'finalizeOrderIfNeeded')
                .mockResolvedValue(checkoutService.getState());

            render(<CheckoutTest {...defaultProps} />);

            await waitFor(() =>
                expect(finalizeSpy).toHaveBeenCalledWith(
                    expect.objectContaining({
                        integrations: expect.arrayContaining([
                            createGooglePayCheckoutComPaymentStrategy,
                        ]),
                    }),
                ),
            );
        });

        it('does not register the Google Pay gateway-variant strategies for finalizeOrderIfNeeded when the experiment is off', async () => {
            checkoutService = checkout.use(CheckoutPreset.CheckoutWithShippingAndBilling);

            const finalizeSpy = jest
                .spyOn(checkoutService, 'finalizeOrderIfNeeded')
                .mockResolvedValue(checkoutService.getState());

            render(<CheckoutTest {...defaultProps} />);

            await waitFor(() => expect(finalizeSpy).toHaveBeenCalled());

            const [{ integrations } = {}] = finalizeSpy.mock.calls[0];

            expect(integrations).not.toEqual(
                expect.arrayContaining([createGooglePayCheckoutComPaymentStrategy]),
            );
        });
    });
});
