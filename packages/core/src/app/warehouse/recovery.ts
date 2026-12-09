import { clearWarehouseAuthorization } from './authorizationStorage';
import { getWarehouseCheckout, type WarehouseCheckoutConfig } from './config';

export const RECOVERY_MESSAGE =
    'An order attempt has been recorded, but its outcome needs review. Do not submit again. Contact the store to confirm your order status.';
export const RECOVERY_EVENT = 'warehouse-submission-recovery';

const attempted = new Set<string>();

function recoveryKey(config: WarehouseCheckoutConfig) {
    return `warehouse-submission-recovery:v1:${config.validation.endpoint}:${config.cartId}`;
}

// Only a response for this signed checkout may disable protection.
let disabledFor: WarehouseCheckoutConfig | undefined;

export function singleAttemptEnabled(config: WarehouseCheckoutConfig) {
    return (
        disabledFor?.cartId !== config.cartId ||
        disabledFor.validation.endpoint !== config.validation.endpoint ||
        disabledFor.validation.token !== config.validation.token ||
        disabledFor.validation.revision !== config.validation.revision
    );
}

export function acceptSubmissionPolicy(config: WarehouseCheckoutConfig, enabled: unknown) {
    const previous = submissionNeedsReview(config);

    disabledFor = enabled === false ? config : undefined;

    if (enabled === false) {
        const key = recoveryKey(config);

        attempted.delete(key);

        try {
            window.localStorage.removeItem(key);
        } catch {
            // Ignore inaccessible storage while the server has disabled protection.
        }
    }

    if (previous !== submissionNeedsReview(config)) window.dispatchEvent(new Event(RECOVERY_EVENT));
}

export function submissionNeedsReview(config = getWarehouseCheckout()): boolean {
    if (!config || !singleAttemptEnabled(config)) return false;

    const key = recoveryKey(config);

    if (attempted.has(key)) return true;

    try {
        return window.localStorage.getItem(key) !== null;
    } catch {
        return false;
    }
}

export function requireSubmissionReview(config = getWarehouseCheckout()) {
    if (!config || !singleAttemptEnabled(config)) return;

    const key = recoveryKey(config);

    attempted.add(key);
    clearWarehouseAuthorization(config.cartId);

    try {
        window.localStorage.setItem(key, 'attempted');
    } catch {
        // Same-tab fallback; the server claim still protects other contexts.
    }

    window.dispatchEvent(new Event(RECOVERY_EVENT));
}

export function markSubmissionAttempt(config: WarehouseCheckoutConfig) {
    if (submissionNeedsReview(config)) throw new Error(RECOVERY_MESSAGE);
    requireSubmissionReview(config);
}

export function assertNoSubmissionRecovery() {
    if (submissionNeedsReview()) throw new Error(RECOVERY_MESSAGE);
}
