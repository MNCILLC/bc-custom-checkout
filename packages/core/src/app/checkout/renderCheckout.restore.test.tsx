/** @jest-environment-options {"url":"https://checkout-restore.example/checkout"} */
/* eslint jsdoc/check-tag-names: ["error", { "definedTags": ["jest-environment-options"] }] */
import { act, screen } from '@testing-library/react';

import {
    rememberWarehouseAuthorization,
    restoreWarehouseAuthorization,
} from '../warehouse/authorizationStorage';
import { type WarehouseCheckoutConfig } from '../warehouse/config';
import { cancelWarehouseInitialization } from '../warehouse/initialization';
import { RECOVERY_MESSAGE, requireSubmissionReview } from '../warehouse/recovery';

import renderCheckout from './renderCheckout';

jest.mock('./CheckoutApp', () => ({ default: jest.fn(() => null) }));
jest.mock('./wdyr', () => ({ initWhyDidYouRender: jest.fn() }));
jest.mock('../common/bundler', () => ({ configurePublicPath: jest.fn((url) => url) }));

const originalFetch = global.fetch;
const originalMode = process.env.WAREHOUSE_CHECKOUT_MODE;
const originalStores = process.env.WAREHOUSE_CHECKOUT_STORES;
const app = () => require('./CheckoutApp').default as jest.Mock;
let config: WarehouseCheckoutConfig;
let sequence = 0;
let open: jest.SpyInstance;
const success = () =>
    Response.json({
        version: 1,
        cartId: config.cartId,
        revision: config.validation.revision,
        warehouse: config.warehouse,
    });
const mount = () =>
    renderCheckout({ containerId: 'app', checkoutId: config.cartId, initialState: {} });
const resetPage = () => {
    delete window.warehouseCheckout;
    document.body.innerHTML = '<div id="app"></div>';
    app().mockClear();
};

beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState(null, '', '/checkout');
    config = {
        version: 1,
        preview: true,
        cartId: `restore-cart-${++sequence}`,
        validation: {
            endpoint: 'https://restore-backend.example/api/warehouse/validate',
            token: 'synthetic-only',
            revision: 'r1',
            expiresAt: Math.floor(Date.now() / 1000) + 1800,
        },
        warehouse: {
            id: 'north',
            label: 'North',
            pickupLabel: 'Pickup North',
            locationId: 1,
            pickupMethodId: 2,
            allowShipping: false,
        },
    };
    process.env.WAREHOUSE_CHECKOUT_MODE = 'staging';
    process.env.WAREHOUSE_CHECKOUT_STORES = JSON.stringify([
        {
            checkoutOrigin: window.location.origin,
            validationEndpoint: config.validation.endpoint,
            initializationEndpoint: 'https://restore-backend.example/warehouse-initialize/',
        },
    ]);
    resetPage();
    open = jest
        .spyOn(window, 'open')
        .mockReturnValue({ close: jest.fn(), closed: false } as unknown as Window);
    global.fetch = jest.fn().mockImplementation(async () => success());
});
afterEach(() => {
    cancelWarehouseInitialization();
    jest.restoreAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    delete window.warehouseCheckout;
    document.body.innerHTML = '';
    global.fetch = originalFetch;
    if (originalMode === undefined) delete process.env.WAREHOUSE_CHECKOUT_MODE;
    else process.env.WAREHOUSE_CHECKOUT_MODE = originalMode;
    if (originalStores === undefined) delete process.env.WAREHOUSE_CHECKOUT_STORES;
    else process.env.WAREHOUSE_CHECKOUT_STORES = originalStores;
});

it('persists only after validation and automatically revalidates after a refresh without renewing expiry', async () => {
    window.warehouseCheckout = config;

    let finish!: (response: Response) => void;

    (global.fetch as jest.Mock).mockReturnValueOnce(
        new Promise<Response>((resolve) => {
            finish = resolve;
        }),
    );
    await act(async () => mount());
    expect(window.sessionStorage.length).toBe(0);
    expect(app()).not.toHaveBeenCalled();
    await act(async () => {
        finish(success());
    });
    expect(restoreWarehouseAuthorization(config.cartId)?.validation.expiresAt).toBe(
        config.validation.expiresAt,
    );
    resetPage();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60 * 1000);
    (global.fetch as jest.Mock).mockReturnValueOnce(
        new Promise<Response>((resolve) => {
            finish = resolve;
        }),
    );
    await act(async () => mount());
    expect(screen.getByRole('status')).toHaveTextContent('Loading checkout…');
    expect(open).not.toHaveBeenCalled();
    expect(app()).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenLastCalledWith(
        config.validation.endpoint,
        expect.objectContaining({
            method: 'POST',
            credentials: 'omit',
            headers: expect.objectContaining({ Authorization: 'Bearer synthetic-only' }),
            body: JSON.stringify({ cartId: config.cartId, revision: 'r1' }),
        }),
    );
    await act(async () => {
        finish(success());
    });
    expect(app()).toHaveBeenCalledTimes(1);
    expect(app().mock.calls[0][0].initialState).toBeUndefined();
    expect(restoreWarehouseAuthorization(config.cartId)?.validation.expiresAt).toBe(
        config.validation.expiresAt,
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it.each(['missing', 'expired', 'other-cart', 'other-backend', 'malformed', 'storage-denied'])(
    'shows the styled fallback for %s authorization without trusting saved data',
    async (reason) => {
        if (reason !== 'missing') rememberWarehouseAuthorization(config);

        const key = window.sessionStorage.key(0);

        if (reason === 'expired')
            jest.spyOn(Date, 'now').mockReturnValue(config.validation.expiresAt * 1000);
        if (reason === 'other-cart') config = { ...config, cartId: 'other-cart' };
        if (reason === 'other-backend')
            process.env.WAREHOUSE_CHECKOUT_STORES = JSON.stringify([
                {
                    checkoutOrigin: window.location.origin,
                    validationEndpoint: 'https://other-backend.example/api/warehouse/validate',
                    initializationEndpoint: 'https://other-backend.example/warehouse-initialize/',
                },
            ]);
        if (reason === 'malformed' && key) window.sessionStorage.setItem(key, '{bad json');
        if (reason === 'storage-denied')
            jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
                throw new Error('Denied');
            });
        await act(async () => mount());

        const button = screen.getByRole('button', { name: 'Proceed to Checkout' });

        expect(button).toHaveClass('button', 'button--primary', 'optimizedCheckout-buttonPrimary');
        expect(button).toBeEnabled();
        expect(open).not.toHaveBeenCalled();
        expect(global.fetch).not.toHaveBeenCalled();
        expect(app()).not.toHaveBeenCalled();
    },
);

it('opens the existing authorized popup only when the fallback is clicked', async () => {
    await act(async () => mount());
    await act(async () => screen.getByRole('button', { name: 'Proceed to Checkout' }).click());
    expect(open).toHaveBeenCalledTimes(1);

    const url = new URL(open.mock.calls[0][0] as string);

    expect(url.origin).toBe('https://restore-backend.example');
    expect(url.searchParams.get('cartId')).toBe(config.cartId);
    await act(async () =>
        window.dispatchEvent(
            new MessageEvent('message', {
                origin: url.origin,
                source: open.mock.results[0].value,
                data: {
                    protocol: 'warehouse-initialization-v1',
                    requestId: url.searchParams.get('requestId'),
                    cartId: config.cartId,
                    warehouseCheckout: config,
                },
            }),
        ),
    );
    expect(app()).toHaveBeenCalledTimes(1);
    expect(restoreWarehouseAuthorization(config.cartId)).toEqual(config);
});

it.each([401, 403, 409, 503])(
    'blocks and discards saved authorization rejected with HTTP %s',
    async (status) => {
        rememberWarehouseAuthorization(config);
        (global.fetch as jest.Mock).mockResolvedValue(
            Response.json({ message: 'Rejected' }, { status }),
        );
        await act(async () => mount());
        expect(app()).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toBeInTheDocument();
        expect(restoreWarehouseAuthorization(config.cartId)).toBeUndefined();
        expect(open).not.toHaveBeenCalled();
        await act(async () =>
            screen.getByRole('button', { name: 'Retry warehouse authorization' }).click(),
        );
        expect(screen.getByRole('button', { name: 'Proceed to Checkout' })).toBeEnabled();
    },
);

it('retains inventory-shortage guidance instead of opening checkout or a popup', async () => {
    rememberWarehouseAuthorization(config);
    (global.fetch as jest.Mock).mockResolvedValue(
        Response.json(
            { code: 'INVENTORY_CONFLICT', message: 'Item is out of stock.' },
            { status: 409 },
        ),
    );
    await act(async () => mount());
    expect(screen.getByRole('alert')).toHaveTextContent('Item is out of stock.');
    expect(screen.getByRole('button', { name: 'Retry verification' })).toBeEnabled();
    expect(app()).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
});

it('fails closed when Catalyst is unreachable', async () => {
    rememberWarehouseAuthorization(config);
    (global.fetch as jest.Mock).mockRejectedValue(new TypeError('Offline'));
    await act(async () => mount());
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(app()).not.toHaveBeenCalled();
    expect(restoreWarehouseAuthorization(config.cartId)).toBeUndefined();
});

it('gives a new handoff priority over saved authorization', async () => {
    rememberWarehouseAuthorization(config);
    window.history.replaceState(null, '', '/checkout#warehouseHandoff=invalid');
    await act(async () => mount());
    expect(app()).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(restoreWarehouseAuthorization(config.cartId)).toBeUndefined();
});

it('restores recovery guidance and never reopens payment after a recorded order attempt', async () => {
    rememberWarehouseAuthorization(config);
    window.localStorage.setItem(
        `warehouse-submission-recovery:v1:${config.validation.endpoint}:${config.cartId}`,
        'attempted',
    );
    await act(async () => mount());
    expect(screen.getByRole('alert')).toHaveTextContent(RECOVERY_MESSAGE);
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
    expect(app()).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(restoreWarehouseAuthorization(config.cartId)).toBeUndefined();
});

it('honors authenticated server recovery even without a local hint', async () => {
    rememberWarehouseAuthorization(config);
    (global.fetch as jest.Mock).mockResolvedValue(
        Response.json(
            {
                version: 1,
                cartId: config.cartId,
                revision: 'r1',
                code: 'SUBMISSION_REVIEW_REQUIRED',
                recovery: { status: 'review_required' },
            },
            { status: 409 },
        ),
    );
    await act(async () => mount());
    expect(screen.getByRole('alert')).toHaveTextContent(RECOVERY_MESSAGE);
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
    expect(app()).not.toHaveBeenCalled();
    expect(restoreWarehouseAuthorization(config.cartId)).toBeUndefined();
});

it('stores only the warehouse credential and clears it on submission review', () => {
    rememberWarehouseAuthorization({
        ...config,
        paymentAuthorizations: [{ token: 'do-not-store' }],
        shopperToken: 'do-not-store',
    } as WarehouseCheckoutConfig);
    expect(restoreWarehouseAuthorization(config.cartId)).toEqual(config);
    window.warehouseCheckout = config;
    requireSubmissionReview(config);
    expect(restoreWarehouseAuthorization(config.cartId)).toBeUndefined();
});

it('can still open checkout if saving to browser storage is denied', async () => {
    window.warehouseCheckout = config;
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('Denied');
    });
    await act(async () => mount());
    expect(app()).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.length).toBe(0);
});
