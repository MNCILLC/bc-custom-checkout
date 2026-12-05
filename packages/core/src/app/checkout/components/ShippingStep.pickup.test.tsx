import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import React from 'react';

import * as contexts from '@bigcommerce/checkout/contexts';
import {
    getCart,
    getCheckout,
    getConsignment,
    getStoreConfig,
} from '@bigcommerce/checkout/test-mocks';
import { render } from '@bigcommerce/checkout/test-utils';

import * as warehouseConfig from '../../warehouse/config';
import * as freight from '../../warehouse/freight';
import * as validation from '../../warehouse/validation';
import CheckoutStepType from '../CheckoutStepType';

import ShippingStep, { type ShippingStepProps } from './ShippingStep';

jest.mock('../../shipping/Shipping', () => ({
    __esModule: true,
    default: () => <div data-test="shipping-address-form" />,
}));
jest.mock('../CheckoutStep', () => ({
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

function deferred() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
    });

    return { promise, resolve, reject };
}

function setup(initialPickup = true) {
    const checkout = getCheckout();
    const handoff = {
        cartId: checkout.id,
        validation: { revision: 'revision-a' },
        warehouse: {
            allowShipping: true,
            pickupMethodId: 3,
            pickupLabel: 'Pickup from Forney, TX',
        },
    } as warehouseConfig.WarehouseCheckoutConfig;
    const pickup = {
        ...getConsignment(),
        selectedShippingOption: undefined,
        selectedPickupOption: { pickupMethodId: 3 },
    };
    const deletion = deferred();
    const creation = deferred();
    const approval = deferred();
    const recovery = deferred();
    const service = {
        deleteConsignment: jest.fn(() => deletion.promise),
        createConsignments: jest.fn(() => creation.promise),
        loadCheckout: jest.fn(() => recovery.promise),
    };
    let approved = false;

    jest.spyOn(contexts, 'useCheckout').mockReturnValue({
        checkoutService: service,
        selectedState: { checkout, config: getStoreConfig() },
    } as unknown as ReturnType<typeof contexts.useCheckout>);
    jest.spyOn(warehouseConfig, 'getWarehouseCheckout').mockImplementation(() => handoff);
    jest.spyOn(warehouseConfig, 'warehouseConsignmentsValid').mockImplementation(
        (items) => items.length === 1 && items[0].selectedPickupOption?.pickupMethodId === 3,
    );
    jest.spyOn(freight, 'freightEndpoint').mockReturnValue('https://backend.invalid/freight');
    jest.spyOn(freight, 'loadFreightPreferences').mockResolvedValue({
        cartId: checkout.id,
        revision: 'revision-a',
        services: [],
        preferences: null,
    } as unknown as freight.FreightResponse);
    jest.spyOn(freight, 'freightApproved').mockImplementation(() => approved);
    jest.spyOn(freight, 'saveFreightPreferences').mockResolvedValue(undefined);
    jest.spyOn(freight, 'approveFreightPreferences').mockImplementation(async () => {
        await approval.promise;
        approved = true;
    });
    jest.spyOn(freight, 'hasRestoredPickupReview').mockReturnValue(false);
    jest.spyOn(freight, 'invalidateFreight').mockImplementation(() => {
        approved = false;
    });
    jest.spyOn(validation, 'beginWarehouseTransition').mockReturnValue(jest.fn());
    jest.spyOn(validation, 'validateCurrentWarehouse').mockResolvedValue(undefined);

    const props: ShippingStepProps = {
        step: {
            isActive: true,
            isBusy: false,
            isComplete: false,
            isEditable: true,
            isRequired: true,
            type: CheckoutStepType.Shipping,
        },
        cart: getCart(),
        consignments: initialPickup ? [pickup] : [getConsignment()],
        cartHasChanged: false,
        isBillingSameAsShipping: true,
        isMultiShippingMode: false,
        navigateNextStep: jest.fn(),
        onCreateAccount: jest.fn(),
        onEdit: jest.fn(),
        onExpanded: jest.fn(),
        onSignIn: jest.fn(),
        onToggleMultiShipping: jest.fn(),
        onUnhandledError: jest.fn(),
        setIsMultishippingMode: jest.fn(),
    };
    const view = render(<ShippingStep {...props} />);
    const update = (consignments: ShippingStepProps['consignments']) =>
        view.rerender(<ShippingStep {...props} consignments={consignments} />);

    return { checkout, handoff, pickup, service, deletion, creation, approval, recovery, update };
}

afterEach(() => {
    jest.restoreAllMocks();
});

function expectConfirming(panel: HTMLElement) {
    expect(screen.queryByText('Updating fulfillment…')).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Pickup at Warehouse/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Ship' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Ship' })).toBeDisabled();
    expect(screen.queryByTestId('shipping-address-form')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Delivery services' })).not.toBeInTheDocument();
    expect(screen.getByTestId('freight-delivery')).toBe(panel);
    expect(screen.getByRole('button', { name: 'Confirming pickup' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Confirming pickup' })).toHaveAttribute(
        'aria-busy',
        'true',
    );
    expect(screen.getByRole('button', { name: 'Confirming pickup' })).toHaveClass(
        'warehouseDelivery-confirmPickup',
    );
    expect(screen.getByRole('button', { name: 'Continue to payment' })).toBeDisabled();
}

it('keeps the pickup selection, panel and spinner through deletion, recreation and approval', async () => {
    const { pickup, service, deletion, creation, approval, update } = setup();
    const confirm = await screen.findByRole('button', { name: 'Confirm pickup' });
    const panel = screen.getByTestId('freight-delivery');

    fireEvent.click(confirm);
    await waitFor(() => expect(service.deleteConsignment).toHaveBeenCalledTimes(1));
    expectConfirming(panel);
    update([]);
    expectConfirming(panel);
    expect(screen.getByTestId('warehouse-pickup-summary')).toHaveTextContent(
        pickup.shippingAddress.address1,
    );
    await act(async () => deletion.resolve());
    expect(service.createConsignments).toHaveBeenCalledTimes(1);
    update([{ ...pickup, selectedPickupOption: undefined }]);
    expectConfirming(panel);
    update([{ ...pickup, id: 'replacement-pickup' }]);
    await act(async () => creation.resolve());
    expectConfirming(panel);
    await act(async () => approval.resolve());
    expect(screen.getByRole('button', { name: 'Pickup confirmed' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Pickup confirmed' })).toHaveAttribute(
        'aria-busy',
        'false',
    );
    expect(screen.getByRole('button', { name: 'Continue to payment' })).toBeEnabled();
    expect(screen.getByTestId('freight-delivery')).toBe(panel);
    expect(freight.loadFreightPreferences).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('shipping-address-form')).not.toBeInTheDocument();
});

it('holds the pickup display during failure recovery, then shows the error without enabling payment', async () => {
    const { pickup, service, deletion, creation, recovery, update } = setup();

    fireEvent.click(await screen.findByRole('button', { name: 'Confirm pickup' }));
    await waitFor(() => expect(service.deleteConsignment).toHaveBeenCalled());

    const panel = screen.getByTestId('freight-delivery');

    update([]);
    await act(async () => deletion.resolve());
    await act(async () => creation.reject(new Error('Pickup update failed.')));
    expect(service.loadCheckout).toHaveBeenCalled();
    expectConfirming(panel);
    update([pickup]);
    await act(async () => recovery.resolve());
    expect(screen.getByText('Pickup update failed.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Confirm pickup' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Continue to payment' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Confirming pickup' })).not.toBeInTheDocument();
});

it.each(['cart', 'revision'])(
    'does not display old pickup details after the %s changes',
    async (change) => {
        const { checkout, handoff, service, update } = setup();

        fireEvent.click(await screen.findByRole('button', { name: 'Confirm pickup' }));
        await waitFor(() => expect(service.deleteConsignment).toHaveBeenCalled());
        if (change === 'cart') checkout.id = 'replacement-cart';
        else handoff.validation.revision = 'replacement-revision';
        update([]);
        expect(screen.queryByTestId('warehouse-pickup-summary')).not.toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'Ship' })).toBeChecked();
    },
);

it.each([true, false])(
    'keeps the fulfillment message when switching modes from pickup=%s',
    async (initialPickup) => {
        const { service } = setup(initialPickup);
        const option = screen.getByRole('radio', {
            name: initialPickup ? 'Ship' : /Pickup at Warehouse/,
        });

        await waitFor(() => expect(option).toBeEnabled());
        fireEvent.click(option);
        await waitFor(() => expect(service.deleteConsignment).toHaveBeenCalled());
        expect(screen.getByRole('status')).toHaveTextContent('Updating fulfillment…');
    },
);

it.each([true, false])(
    'selects the requested mode immediately and keeps it selected while switching from pickup=%s',
    async (initialPickup) => {
        const { checkout, pickup, service, deletion, creation, approval, update } =
            setup(initialPickup);
        const verification = deferred();

        jest.mocked(validation.validateCurrentWarehouse).mockReturnValueOnce(verification.promise);
        sessionStorage.setItem(
            `warehouse-preview-address:${checkout.id}`,
            JSON.stringify(getConsignment().shippingAddress),
        );

        const target = () =>
            screen.getByRole('radio', {
                name: initialPickup ? /^Ship/ : /Pickup at Warehouse/,
            });
        const previous = () =>
            screen.getByRole('radio', {
                name: initialPickup ? /Pickup at Warehouse/ : /^Ship/,
            });

        await waitFor(() => expect(target()).toBeEnabled());
        fireEvent.click(target());
        expect(target()).toBeChecked();
        expect(previous()).not.toBeChecked();
        expect(target()).toBeDisabled();
        expect(previous()).toBeDisabled();
        expect(service.deleteConsignment).not.toHaveBeenCalled();

        await act(async () => verification.resolve());
        update([]);
        expect(target()).toBeChecked();
        await act(async () => deletion.resolve());
        expect(service.createConsignments).toHaveBeenCalledTimes(1);
        update(initialPickup ? [getConsignment()] : [pickup]);
        await act(async () => creation.resolve());
        expect(target()).toBeChecked();
        expect(target()).toBeDisabled();
        await act(async () => approval.resolve());
        expect(target()).toBeChecked();
        expect(previous()).not.toBeChecked();
        expect(target()).toBeEnabled();
        expect(previous()).toBeEnabled();
    },
);

it.each([true, false])(
    'restores the confirmed radio selection after a failed switch from pickup=%s',
    async (initialPickup) => {
        const { pickup, service, deletion, recovery, update } = setup(initialPickup);
        const target = () =>
            screen.getByRole('radio', {
                name: initialPickup ? /^Ship/ : /Pickup at Warehouse/,
            });
        const previous = () =>
            screen.getByRole('radio', {
                name: initialPickup ? /Pickup at Warehouse/ : /^Ship/,
            });

        await waitFor(() => expect(target()).toBeEnabled());
        fireEvent.click(target());
        expect(target()).toBeChecked();
        await waitFor(() => expect(service.deleteConsignment).toHaveBeenCalled());
        update([]);
        await act(async () => deletion.reject(new Error('Fulfillment update failed.')));
        expect(service.loadCheckout).toHaveBeenCalled();
        expect(target()).toBeChecked();
        expect(target()).toBeDisabled();
        expect(previous()).toBeDisabled();
        update(initialPickup ? [pickup] : [getConsignment()]);
        await act(async () => recovery.resolve());
        expect(previous()).toBeChecked();
        expect(target()).not.toBeChecked();
        expect(previous()).toBeEnabled();
        expect(target()).toBeEnabled();
        expect(screen.getByText('Fulfillment update failed.')).toBeVisible();
    },
);
