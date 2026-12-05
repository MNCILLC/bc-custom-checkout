/* eslint-disable testing-library/no-node-access -- The bootstrap runs directly in the DOM before React is available. */
import { screen, waitFor } from '@testing-library/react';

import { type CustomCheckoutWindow } from './auto-loader';

jest.mock('./loader', () => ({ loadFiles: jest.fn() }));

let loadFiles: jest.Mock;
const checkoutWindow = window as unknown as CustomCheckoutWindow;
const start = () => require('./auto-loader');

beforeEach(() => {
    jest.resetModules();
    loadFiles = require('./loader').loadFiles;
    document.body.innerHTML = '<div id="checkout"></div>';
    checkoutWindow.checkoutConfig = { containerId: 'checkout', checkoutId: 'cart-a' };
});
afterEach(() => {
    document.body.innerHTML = '';
    Reflect.deleteProperty(window, 'checkoutConfig');
    jest.restoreAllMocks();
});

it('shows a styled spinner before the checkout assets finish downloading', async () => {
    let finish!: (value: unknown) => void;
    const renderCheckout = jest.fn(() => {
        document
            .getElementById('checkout')
            ?.replaceChildren(document.createTextNode('Checkout ready'));
    });

    loadFiles.mockImplementation(() => {
        expect(screen.getByText('Loading checkout…')).toBeInTheDocument();

        return new Promise((resolve) => {
            finish = resolve;
        });
    });
    start();
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(document.querySelector('.checkoutStartupLoading-spinner')).toBeInTheDocument();
    expect(document.querySelector('style')?.textContent).toContain('prefers-reduced-motion');
    expect(renderCheckout).not.toHaveBeenCalled();
    finish({ renderCheckout });
    await waitFor(() =>
        expect(renderCheckout).toHaveBeenCalledWith({
            containerId: 'checkout',
            checkoutId: 'cart-a',
        }),
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText('Checkout ready')).toBeInTheDocument();
});

it.each(['download', 'render'])(
    'replaces the spinner with an error when %s fails',
    async (stage) => {
        jest.spyOn(console, 'error').mockImplementation(() => undefined);

        const error = new Error('Unavailable');

        if (stage === 'download') loadFiles.mockRejectedValue(error);
        else loadFiles.mockResolvedValue({ renderCheckout: jest.fn().mockRejectedValue(error) });
        start();
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'Checkout could not load. Please refresh the page to try again.',
        );
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    },
);

it('preserves the order confirmation startup path', async () => {
    checkoutWindow.checkoutConfig.orderId = 123;

    const renderOrderConfirmation = jest.fn();

    loadFiles.mockResolvedValue({ renderOrderConfirmation });
    start();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await waitFor(() =>
        expect(renderOrderConfirmation).toHaveBeenCalledWith({
            containerId: 'checkout',
            orderId: 123,
        }),
    );
});
