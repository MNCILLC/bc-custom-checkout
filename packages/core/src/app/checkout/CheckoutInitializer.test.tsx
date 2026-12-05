import React from 'react';

import { renderWithoutWrapper as render, screen } from '@bigcommerce/checkout/test-utils';

import CheckoutInitializer, { type CheckoutInitializerProps } from './CheckoutInitializer';
import { useLoadCheckout } from './hooks';

jest.mock('@bigcommerce/checkout/contexts', () => ({
    ...jest.requireActual('@bigcommerce/checkout/contexts'),
    useThemeContext: () => ({ enhancedThemeV1: false }),
}));
jest.mock('./hooks', () => ({ useLoadCheckout: jest.fn() }));
jest.mock('./CheckoutPage', () => ({ __esModule: true, default: () => <div>Checkout ready</div> }));

const props = { checkoutId: 'cart-a' } as CheckoutInitializerProps;

it('shows the startup spinner until checkout data is ready', () => {
    jest.mocked(useLoadCheckout).mockReturnValue({ isLoadingCheckout: true });

    const { rerender } = render(<CheckoutInitializer {...props} />);

    expect(screen.getByRole('status')).toHaveTextContent('Loading checkout…');
    expect(screen.queryByText('Checkout ready')).not.toBeInTheDocument();
    jest.mocked(useLoadCheckout).mockReturnValue({ isLoadingCheckout: false });
    rerender(<CheckoutInitializer {...props} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText('Checkout ready')).toBeInTheDocument();
});

it('passes loading failures to the existing error boundary', () => {
    const error = new Error('Checkout could not load.');
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    jest.mocked(useLoadCheckout).mockReturnValue({ isLoadingCheckout: true, loadError: error });

    try {
        expect(() => render(<CheckoutInitializer {...props} />)).toThrow(error);
    } finally {
        log.mockRestore();
    }
});
