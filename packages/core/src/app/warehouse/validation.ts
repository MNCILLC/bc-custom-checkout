import { acceptCheckTestAuthorization, type CheckTestAuthorization } from './checkTest';
import {
    acceptVerifiedInStorePickup,
    getWarehouseCheckout,
    validateWarehouseCheckout,
    type VerifiedInStorePickup,
} from './config';
import { WarehouseInventoryConflict } from './initialization';
import {
    acceptPaymentGrants,
    type PaymentGrant,
    warehousePaymentMediaType,
} from './paymentAuthorization';
import {
    acceptSubmissionPolicy,
    RECOVERY_MESSAGE,
    requireSubmissionReview,
    singleAttemptEnabled,
    submissionNeedsReview,
} from './recovery';
import { type SubmissionSnapshot } from './submission';
import { warehouseSubmissionInProgress } from './submissionState';
import { type PaymentAttempt } from './testPayment';
import {
    acceptTestProviderAuthorization,
    type TestProviderAuthorization,
    type TestProviderIneligibility,
} from './testProvider';

export class RecoveryUnavailableError extends Error {
    constructor() {
        super(
            'We can’t verify your order status right now. Do not submit again. Contact the store for help.',
        );
    }
}

let transitions = 0;

export const warehouseTransitionInProgress = () => transitions > 0;

export function beginWarehouseTransition(): () => void {
    if (warehouseSubmissionInProgress())
        throw new Error('Wait for checkout verification to finish before changing delivery.');

    transitions += 1;

    return () => {
        transitions -= 1;
    };
}

export async function validateCurrentWarehouse(
    requestedMode?: 'pickup' | 'shipping',
    submission?: SubmissionSnapshot,
    attempt?: PaymentAttempt,
): Promise<void> {
    const { checkTest, testProvider, payment } = attempt ?? {};

    const current = getWarehouseCheckout();

    if (!current) return;

    // Hold the exact capability used for this request even if bootstrap data changes in place.
    const config = {
        ...current,
        validation: { ...current.validation },
        warehouse: { ...current.warehouse },
    };

    validateWarehouseCheckout(config, config.cartId);

    const endpoint = new URL(config.validation.endpoint);

    if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(endpoint.hostname)) {
        throw new Error('Warehouse validation requires a secure endpoint. Return to your cart.');
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20000);

    try {
        const response = await fetch(endpoint.href, {
            method: 'POST',
            credentials: 'omit',
            cache: 'no-store',
            headers: {
                Accept: `${warehousePaymentMediaType}, application/json`,
                Authorization: `Bearer ${config.validation.token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                cartId: config.cartId,
                revision: config.validation.revision,
                ...(requestedMode ? { requestedMode } : {}),
                ...(submission ? { submission } : {}),
                ...attempt,
            }),
            signal: controller.signal,
        });
        const result = (await response.json()) as {
            singleAttemptPerCart?: boolean;
            recovery?: { status: string };
            code?: string;
            version: number;
            cartId: string;
            revision: string;
            warehouse: typeof config.warehouse;
            verifiedInStorePickup?: VerifiedInStorePickup;
            message?: string;
            submission?: SubmissionSnapshot;
            checkTestAuthorization?: CheckTestAuthorization;
            checkTestClaimed?: boolean;
            paymentAuthorizations?: PaymentGrant[];
            paymentClaimed?: boolean;
            testProviderAuthorization?: TestProviderAuthorization;
            testProviderClaimed?: boolean;
            testProviderIneligibility?: TestProviderIneligibility;
        };

        const matchesCapability =
            result.version === 1 &&
            result.cartId === config.cartId &&
            result.revision === config.validation.revision &&
            getWarehouseCheckout()?.cartId === config.cartId &&
            getWarehouseCheckout()?.validation.token === config.validation.token &&
            getWarehouseCheckout()?.validation.revision === config.validation.revision &&
            getWarehouseCheckout()?.validation.endpoint === config.validation.endpoint;

        const serverRequiresReview =
            response.status === 409 &&
            result.recovery?.status === 'review_required' &&
            result.code === 'SUBMISSION_REVIEW_REQUIRED';

        if (matchesCapability && !response.ok && typeof result.code === 'string') {
            acceptSubmissionPolicy(config, serverRequiresReview || result.singleAttemptPerCart);
        }

        if (serverRequiresReview && matchesCapability) {
            requireSubmissionReview(config);
            acceptPaymentGrants(undefined);
            acceptCheckTestAuthorization(undefined);
            acceptTestProviderAuthorization(undefined);
            throw new Error(RECOVERY_MESSAGE);
        }

        if (response.status === 503 && result.code === 'RECOVERY_UNAVAILABLE')
            throw new RecoveryUnavailableError();

        if (
            response.status === 409 &&
            result.code === 'INVENTORY_CONFLICT' &&
            typeof result.message === 'string' &&
            result.message
        )
            throw new WarehouseInventoryConflict(result.message);

        if (!response.ok)
            throw new Error(
                result.message || 'Warehouse verification failed. Return to your cart.',
            );
        if (
            (payment &&
                (result.paymentClaimed !== true ||
                    result.paymentAuthorizations?.length !== 1 ||
                    !result.paymentAuthorizations.some(
                        (g) =>
                            g.methodId === payment.methodId &&
                            g.gatewayId === payment.gatewayId &&
                            g.token === payment.token,
                    ))) ||
            (checkTest &&
                (result.checkTestClaimed !== true ||
                    result.checkTestAuthorization?.token !== checkTest.token)) ||
            (testProvider &&
                (result.testProviderClaimed !== true ||
                    result.testProviderAuthorization?.token !== testProvider.token)) ||
            !matchesCapability ||
            (submission && JSON.stringify(result.submission) !== JSON.stringify(submission))
        )
            throw new Error(
                'Warehouse validation did not match this checkout. Return to your cart.',
            );

        const verified = { ...config, warehouse: result.warehouse };

        validateWarehouseCheckout(verified, config.cartId);
        acceptSubmissionPolicy(config, result.singleAttemptPerCart);
        // Fulfillment policy is supplied by the authenticated server response.
        acceptVerifiedInStorePickup(verified, result.verifiedInStorePickup);
        window.warehouseCheckout = verified;
        // The merchant may have enabled protection between the offer and the claim.
        if (attempt && !submissionNeedsReview(config)) requireSubmissionReview(config);
        acceptPaymentGrants(result.paymentAuthorizations);
        acceptCheckTestAuthorization(result.checkTestAuthorization);
        acceptTestProviderAuthorization(
            result.testProviderAuthorization,
            result.testProviderIneligibility,
        );
    } catch (error) {
        if (attempt && singleAttemptEnabled(config)) {
            requireSubmissionReview(config);
            throw new Error(RECOVERY_MESSAGE);
        }

        if (error instanceof TypeError || (error instanceof Error && error.name === 'AbortError'))
            throw new Error(
                'Cannot reach warehouse verification. Check your connection and retry.',
            );
        throw error;
    } finally {
        window.clearTimeout(timeout);
    }
}
