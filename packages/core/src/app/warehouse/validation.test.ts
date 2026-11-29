import { getConsignment } from '../shipping/consignment.mock';
import isWarehousePickup from '../shipping/isWarehousePickup';

import { type WarehouseCheckoutConfig, warehouseConsignmentsValid } from './config';
import { validateCurrentWarehouse } from './validation';

const config: WarehouseCheckoutConfig = {
    version: 1,
    preview: true,
    cartId: 'cart-a',
    validation: {
        endpoint: 'https://validator.example/validate',
        token: 'private-test-token',
        revision: 'revision-a',
        expiresAt: 9999999999,
    },
    warehouse: {
        id: 'north',
        label: 'North',
        pickupLabel: 'Collect at North',
        locationId: 73,
        pickupMethodId: 94,
        allowShipping: true,
    },
};
const originalFetch = global.fetch;

beforeEach(() => {
    window.warehouseCheckout = JSON.parse(JSON.stringify(config)) as WarehouseCheckoutConfig;
});
afterEach(() => {
    delete window.warehouseCheckout;
    global.fetch = originalFetch;
});
it('sends a cart-bound capability without storefront cookies and uses server policy', async () => {
    const serverWarehouse = { ...config.warehouse, allowShipping: false };
    const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: () =>
            Promise.resolve({
                version: 1,
                cartId: 'cart-a',
                revision: 'revision-a',
                warehouse: serverWarehouse,
            }),
    });

    global.fetch = fetchMock;
    await validateCurrentWarehouse();
    expect(fetchMock).toHaveBeenCalledWith(
        config.validation.endpoint,
        expect.objectContaining({
            credentials: 'omit',
            headers: expect.objectContaining({ Authorization: 'Bearer private-test-token' }),
            body: JSON.stringify({ cartId: 'cart-a', revision: 'revision-a' }),
        }),
    );
    expect(window.warehouseCheckout?.warehouse.allowShipping).toBe(false);
});
it.each([401, 409, 503])('fails closed on status %s', async (status) => {
    global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status,
        json: () => Promise.resolve({ message: 'Return to cart' }),
    });
    await expect(validateCurrentWarehouse()).rejects.toThrow('Return to cart');
});
it('rejects a successful response for another cart or revision', async () => {
    global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: () =>
            Promise.resolve({
                version: 1,
                cartId: 'cart-b',
                revision: 'revision-a',
                warehouse: config.warehouse,
            }),
    });
    await expect(validateCurrentWarehouse()).rejects.toThrow('did not match');
});
it('reports unavailable validation instead of continuing', async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError('network'));
    await expect(validateCurrentWarehouse()).rejects.toThrow('Cannot reach');
});

it('recognizes only the current verified free pickup rate and its bound destination and items', async () => {
    const base = getConsignment();

    if (!base.selectedShippingOption) throw new Error('Missing shipping option in fixture');

    const option = {
        ...base.selectedShippingOption,
        id: 'free-pickup',
        type: 'shipping_pickupinstore',
        description: 'Pick up at warehouse',
        cost: 0,
        costAfterDiscount: 0,
    };
    const consignment = { ...base, selectedShippingOption: option };
    const pickup = {
        cartId: config.cartId,
        locationId: config.warehouse.locationId,
        consignmentId: base.id,
        optionId: option.id,
        description: option.description,
        address: base.shippingAddress,
        lineItemIds: base.lineItemIds,
    };
    const verify = (verifiedInStorePickup?: typeof pickup) => {
        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                version: 1,
                cartId: config.cartId,
                revision: config.validation.revision,
                warehouse: config.warehouse,
                verifiedInStorePickup,
            }),
        });

        return validateCurrentWarehouse();
    };

    expect(warehouseConsignmentsValid([consignment])).toBe(false);
    await verify(pickup);
    expect(isWarehousePickup([consignment])).toBe(true);
    expect(warehouseConsignmentsValid([consignment])).toBe(true);

    for (const change of [
        { id: 'other-consignment' },
        { shippingCost: 1 },
        { lineItemIds: ['other'] },
        { selectedShippingOption: { ...option, id: 'other-option' } },
        { selectedShippingOption: { ...option, type: 'custom' } },
        { selectedShippingOption: { ...option, cost: 1 } },
        { selectedShippingOption: { ...option, costAfterDiscount: 1 } },
        { selectedShippingOption: { ...option, description: 'Other pickup' } },
        { shippingAddress: { ...base.shippingAddress, address1: 'Other destination' } },
        { shippingAddress: { ...base.shippingAddress, address2: 'Other suite' } },
        { selectedPickupOption: { pickupMethodId: config.warehouse.pickupMethodId } },
    ]) {
        expect(warehouseConsignmentsValid([{ ...consignment, ...change }])).toBe(false);
    }

    await verify({ ...pickup, cartId: 'other-cart' });
    expect(warehouseConsignmentsValid([consignment])).toBe(false);
    await verify({ ...pickup, locationId: 99 });
    expect(warehouseConsignmentsValid([consignment])).toBe(false);
    await verify();
    expect(warehouseConsignmentsValid([consignment])).toBe(false);
});
