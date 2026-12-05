import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Button, ButtonVariant, Tooltip, TooltipTrigger } from '@bigcommerce/checkout/ui';

import {
    freightApproved,
    freightEndpoint,
    type FreightResponse,
    invalidateFreight,
    loadFreightPreferences,
} from './freight';
import { setShippingQuoteStatus } from './shippingQuoteState';

export default function FreightDelivery({
    pickup,
    ready,
    busy = false,
    shippingActionsTarget,
    onApply,
    onPreferencesLoaded,
    onReady,
    onUnready,
}: {
    pickup: boolean;
    ready: boolean;
    busy?: boolean;
    shippingActionsTarget?: HTMLElement | null;
    onApply(codes: string[]): Promise<boolean>;
    onPreferencesLoaded?(response?: FreightResponse): void;
    onUnready(): void;
    onReady(): void;
}) {
    const [data, setData] = useState<FreightResponse>();
    const [codes, setCodes] = useState<string[]>([]);
    const [loadingPhase, setLoadingPhase] = useState<'preferences' | 'confirmation' | undefined>(
        'preferences',
    );
    const loading = loadingPhase !== undefined;
    const [error, setError] = useState('');
    const latestRead = useRef(0);
    const enabled = !!freightEndpoint();
    const reload = async (reset = true) => {
        const read = ++latestRead.current;

        setLoadingPhase('preferences');
        setError('');
        setData(undefined);
        onPreferencesLoaded?.(undefined);
        if (reset) invalidateFreight();
        onUnready();
        setShippingQuoteStatus('loading');

        try {
            const result = await loadFreightPreferences();

            if (read !== latestRead.current) return;
            setData(result);
            onPreferencesLoaded?.(result);
            setCodes(result.preferences?.accessorials ?? []);

            if (freightApproved(pickup)) {
                onReady();
                setShippingQuoteStatus('ready');
            } else {
                setShippingQuoteStatus('review');
            }
        } catch {
            if (read !== latestRead.current) return;
            setShippingQuoteStatus('failed');
            setError(
                pickup
                    ? 'Unable to load pickup preferences. Please retry.'
                    : 'Unable to load delivery preferences. Choose a shipping address, then select Reset shipping.',
            );
        } finally {
            if (read === latestRead.current) setLoadingPhase(undefined);
        }
    };

    useEffect(() => {
        if (enabled) void reload(false);

        return () => {
            latestRead.current++;
        };
    }, [enabled, pickup]);
    if (!enabled) return null;

    const actions = (
        <div className="warehouseDelivery-actions">
            <Button
                aria-busy={loading}
                className={
                    pickup
                        ? 'warehouseDelivery-confirmPickup'
                        : 'body-bold warehouseDelivery-getRates'
                }
                disabled={!data || loading || busy || (pickup && ready)}
                onClick={async () => {
                    setLoadingPhase('confirmation');
                    setError('');
                    onUnready();
                    setShippingQuoteStatus('loading');

                    try {
                        const success = await onApply(pickup ? [] : codes);

                        setShippingQuoteStatus(success ? 'ready' : 'failed');
                        if (!success)
                            setError('Delivery options were not confirmed. Please retry.');
                    } catch {
                        invalidateFreight();
                        setShippingQuoteStatus('failed');
                        onUnready();
                        setError('Delivery options were not confirmed. Please retry.');
                    } finally {
                        setLoadingPhase(undefined);
                    }
                }}
                type="button"
                variant={ButtonVariant.Primary}
            >
                {pickup ? (
                    loading ? (
                        loadingPhase === 'confirmation' ? (
                            'Confirming pickup'
                        ) : (
                            'Loading pickup preferences'
                        )
                    ) : ready ? (
                        'Pickup confirmed'
                    ) : (
                        'Confirm pickup'
                    )
                ) : (
                    <span>Get rates</span>
                )}
            </Button>
            {(!pickup || error) && (
                <button
                    className="warehouseDelivery-reload"
                    disabled={loading || busy}
                    onClick={() => {
                        void reload();
                    }}
                    type="button"
                >
                    {pickup ? 'Retry pickup preferences' : 'Reset shipping'}
                </button>
            )}
        </div>
    );

    return (
        <section
            className={
                pickup ? 'warehouseDelivery' : 'warehouseDelivery warehouseDelivery--shipping'
            }
            data-test="freight-delivery"
        >
            <div className="warehouseDelivery-heading">
                <h3 className="warehouseDelivery-title">
                    {pickup ? 'Pickup confirmation' : 'Delivery services'}
                </h3>
                {!pickup && (
                    <TooltipTrigger
                        ariaLabel="Delivery services guidance"
                        tooltip={<Tooltip>Select services to ensure proper delivery</Tooltip>}
                    >
                        <svg
                            aria-hidden="true"
                            className="warehouseDelivery-warningIcon"
                            fill="none"
                            height="18"
                            stroke="currentColor"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="1.8"
                            viewBox="0 0 24 24"
                            width="18"
                        >
                            <path d="M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v4m0 3v.1" />
                        </svg>
                    </TooltipTrigger>
                )}
            </div>
            <fieldset
                aria-label={pickup ? 'Pickup preferences' : 'Freight preferences'}
                className="warehouseDelivery-fields"
                disabled={loading || busy}
            >
                {!pickup && (
                    <div className="warehouseDelivery-services">
                        {data?.services.map((service) => (
                            <div className="warehouseDelivery-service" key={service.code}>
                                <label>
                                    <input
                                        checked={codes.includes(service.code)}
                                        onChange={(event) => {
                                            setCodes(
                                                event.target.checked
                                                    ? [...codes, service.code]
                                                    : codes.filter((code) => code !== service.code),
                                            );
                                            invalidateFreight();
                                            onUnready();
                                        }}
                                        type="checkbox"
                                    />
                                    {service.label}
                                </label>
                                {service.description && (
                                    <TooltipTrigger
                                        ariaLabel={`About ${service.label}`}
                                        tooltip={<Tooltip>{service.description}</Tooltip>}
                                    >
                                        <span aria-hidden="true" className="warehouseDelivery-info">
                                            i
                                        </span>
                                    </TooltipTrigger>
                                )}
                            </div>
                        ))}
                    </div>
                )}
                {error && <p role="alert">{error}</p>}
                {pickup
                    ? actions
                    : shippingActionsTarget && createPortal(actions, shippingActionsTarget)}
            </fieldset>
        </section>
    );
}
