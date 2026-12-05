import React, { act } from 'react';

import { useCheckout } from '@bigcommerce/checkout/contexts';
import { renderWithoutWrapper as render, screen, waitFor } from '@bigcommerce/checkout/test-utils';

import { getWarehouseDeployment } from '../warehouse/deployment';

import CardPaymentHelp from './CardPaymentHelp';

jest.mock('@bigcommerce/checkout/contexts', () => ({
    ...jest.requireActual('@bigcommerce/checkout/contexts'),
    useCheckout: jest.fn(),
}));
jest.mock('../warehouse/deployment', () => ({ getWarehouseDeployment: jest.fn() }));

const originalFetch = global.fetch;
const fetchMock = jest.fn();
const settings = { storeHash: 'storea', enabled: true, text: 'Contact our sales team.' };
const renderNotice = () =>
    render(
        <ul>
            <CardPaymentHelp />
        </ul>,
    );

beforeEach(() => {
    jest.mocked(useCheckout).mockReturnValue({ selectedState: 'storea' } as never);
    jest.mocked(getWarehouseDeployment).mockReturnValue({
        stores: [
            {
                checkoutOrigin: window.location.origin,
                validationEndpoint: 'https://catalyst.example/api/warehouse/validate',
            },
        ],
    } as ReturnType<typeof getWarehouseDeployment>);
    fetchMock.mockReset();
    global.fetch = fetchMock;
});
afterEach(() => {
    global.fetch = originalFetch;
});

it('starts hidden and shows the resolved text as an information alert for the matching store', async () => {
    let resolve!: (response: Response) => void;

    fetchMock.mockReturnValue(
        new Promise<Response>((done) => {
            resolve = done;
        }),
    );
    renderNotice();
    expect(screen.queryByTestId('credit-card-payment-help')).not.toBeInTheDocument();
    await act(async () => {
        resolve(Response.json(settings));
    });
    expect(await screen.findByTestId('credit-card-payment-help')).toHaveTextContent(settings.text);
    expect(screen.getByTestId('credit-card-payment-help')).toHaveClass('alertBox--info');
    expect(fetchMock).toHaveBeenCalledWith(
        'https://catalyst.example/api/checkout/payment-help',
        expect.objectContaining({
            method: 'GET',
            credentials: 'omit',
            cache: 'no-store',
            signal: expect.any(AbortSignal),
        }),
    );
});

it.each([
    { ...settings, enabled: false },
    { ...settings, enabled: 'true' },
    { ...settings, storeHash: 'otherstore' },
    { ...settings, text: '  ' },
    { ...settings, text: null },
    {},
    null,
])('stays hidden for disabled, mismatched or invalid settings: %j', async (value) => {
    fetchMock.mockResolvedValue(Response.json(value));
    await act(async () => {
        renderNotice();
    });
    expect(screen.queryByTestId('credit-card-payment-help')).not.toBeInTheDocument();
});

it('renders custom text literally without interpreting markup', async () => {
    const text = '<b>Pay by Check</b>';

    fetchMock.mockResolvedValue(Response.json({ ...settings, text }));

    renderNotice();

    expect(await screen.findByTestId('credit-card-payment-help')).toHaveTextContent(text);
    expect(screen.getByRole('status').innerHTML).toContain('&lt;b&gt;');
});

it.each(['network', 'http', 'json'])(
    'hides without interrupting payment on %s errors',
    async (failure) => {
        if (failure === 'network') fetchMock.mockRejectedValue(new Error('Unavailable'));
        else if (failure === 'http')
            fetchMock.mockResolvedValue(Response.json(settings, { status: 500 }));
        else fetchMock.mockResolvedValue(new Response('invalid json'));
        await act(async () => {
            renderNotice();
        });
        expect(screen.queryByTestId('credit-card-payment-help')).not.toBeInTheDocument();
    },
);

it('does not fetch from an unmapped checkout origin', async () => {
    jest.mocked(getWarehouseDeployment).mockReturnValue({ stores: [] } as unknown as ReturnType<
        typeof getWarehouseDeployment
    >);
    await act(async () => {
        renderNotice();
    });
    expect(fetchMock).not.toHaveBeenCalled();
});

it('aborts outstanding reads when the component unmounts', async () => {
    fetchMock.mockReturnValue(new Promise(() => undefined));

    const { unmount } = renderNotice();
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;

    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
});

it('hides the previous notice when the active store changes', async () => {
    fetchMock.mockResolvedValue(Response.json(settings));

    const { rerender } = renderNotice();

    await screen.findByTestId('credit-card-payment-help');
    jest.mocked(useCheckout).mockReturnValue({ selectedState: 'storeb' } as never);
    fetchMock.mockResolvedValue(Response.json(settings));
    rerender(
        <ul>
            <CardPaymentHelp />
        </ul>,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('credit-card-payment-help')).not.toBeInTheDocument();
});
