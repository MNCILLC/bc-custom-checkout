export interface WarehouseDeployment {
    mode: 'off' | 'staging' | 'development';
    stores: Array<{
        checkoutOrigin: string;
        oneClickEnabled?: boolean;
        currentCustomerClientId?: string;
        handoffEndpoint?: string;
        allowDirectStandardCard?: boolean;
        allowDirectOfflinePayments?: boolean;
        allowCheckTest?: boolean;
        allowHostedSandboxCheck?: boolean;
        allowHostedSandboxCardPreview?: boolean;
        allowHostedSandboxCardSubmission?: boolean;
        allowTestProvider?: boolean;
        localCardPreview?:
            | {
                  methodId: 'bigcommerce_payments_creditcards';
                  gatewayId: null;
                  allowClaim?: boolean;
              }
            | { methodId: string; gatewayId: string };
        validationEndpoint: string;
        initializationEndpoint?: string;
        freightEndpoint?: string;
    }>;
}
export function readWarehouseDeployment(mode?: string, encodedStores?: string): WarehouseDeployment;
export function getWarehouseDeployment(): WarehouseDeployment;
