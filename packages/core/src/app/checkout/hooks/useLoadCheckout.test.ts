import { act, renderHook, waitFor } from '@testing-library/react';

import { useCheckout, useExtensions } from '@bigcommerce/checkout/contexts';

import { getCheckout } from '../checkouts.mock';

import { useLoadCheckout } from './useLoadCheckout';

jest.mock('@bigcommerce/checkout/contexts');

describe('useLoadCheckout', () => {
    const mockCheckoutService = {
        loadCheckout: jest.fn(),
        hydrateInitialState: jest.fn(),
    };
    const mockExtensionService = {
        loadExtensions: jest.fn(),
    };
    const checkoutId = 'xxxx-xxxx-xxxx-xxxx';

    beforeEach(() => {
        jest.clearAllMocks();
        jest.useFakeTimers();

        (useCheckout as jest.Mock).mockReturnValue({
            checkoutService: mockCheckoutService,
            checkoutState: {
                data: {
                    getCheckout: () => undefined,
                },
            },
        });

        (useExtensions as jest.Mock).mockReturnValue({
            extensionService: mockExtensionService,
        });

        mockCheckoutService.loadCheckout.mockResolvedValue(getCheckout());
        mockExtensionService.loadExtensions.mockResolvedValue([]);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('should initialize with isLoadingCheckout as true', async () => {
        const { result } = renderHook(() => useLoadCheckout(checkoutId));

        await act(async () => {
            await waitFor(() => {
                expect(mockExtensionService.loadExtensions).toHaveBeenCalled();
            });

            expect(result.current.isLoadingCheckout).toBe(true);
        });
    });

    it('reports an error after maximum retries so the spinner can be replaced', async () => {
        mockCheckoutService.loadCheckout.mockRejectedValue(new Error('Network error'));

        const { result } = renderHook(() => useLoadCheckout(checkoutId));

        await act(async () => {
            await jest.advanceTimersByTimeAsync(6000);
        });
        expect(mockCheckoutService.loadCheckout).toHaveBeenCalledTimes(3);
        expect(result.current.loadError?.message).toBe(
            'Failed to load checkout after 3 attempts, please try again.',
        );
    });

    it('finishes loading after checkout and extensions resolve', async () => {
        const { result } = renderHook(() => useLoadCheckout(checkoutId));

        await act(async () => {
            await Promise.resolve();
        });
        expect(result.current.isLoadingCheckout).toBe(false);
        expect(result.current.loadError).toBeUndefined();
    });

    it.each([false, true])(
        'finishes or reports failed initial-state hydration: %s',
        async (failed) => {
            const error = new Error('Hydration failed');

            if (failed) mockCheckoutService.hydrateInitialState.mockRejectedValue(error);
            else mockCheckoutService.hydrateInitialState.mockResolvedValue(undefined);

            const { result } = renderHook(() => useLoadCheckout(checkoutId, {}));

            await act(async () => {
                await jest.advanceTimersByTimeAsync(10);
            });
            expect(mockCheckoutService.hydrateInitialState).toHaveBeenCalledTimes(1);
            expect(result.current.loadError).toBe(failed ? error : undefined);
            expect(result.current.isLoadingCheckout).toBe(failed);
            expect(mockCheckoutService.loadCheckout).not.toHaveBeenCalled();
        },
    );

    it('does not load checkout if initial state is already loaded', async () => {
        const mockCheckoutState = {
            data: {
                getCheckout,
            },
        };

        (useCheckout as jest.Mock).mockReturnValue({
            checkoutService: mockCheckoutService,
            checkoutState: mockCheckoutState,
        });

        renderHook(() => useLoadCheckout(checkoutId));

        await act(async () => {
            expect(mockCheckoutService.loadCheckout).not.toHaveBeenCalled();
            expect(mockExtensionService.loadExtensions).not.toHaveBeenCalled();
        });
    });
});
