import { type Consignment } from '@bigcommerce/checkout-sdk';

import { isVerifiedInStorePickup } from '../warehouse/config';

export default function isWarehousePickup(consignments: Consignment[]): boolean {
    return (
        consignments.length === 1 &&
        ((consignments[0].selectedPickupOption?.pickupMethodId ?? 0) > 0 ||
            isVerifiedInStorePickup(consignments[0]))
    );
}
