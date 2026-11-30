import { readWarehouseDeployment } from './deployment';

const stores = [
    {
        checkoutOrigin: 'https://checkout-a.example',
        validationEndpoint: 'https://store-a.example/api/warehouse/validate',
    },
    {
        checkoutOrigin: 'https://checkout-b.example',
        validationEndpoint: 'https://store-b.example/api/warehouse/validate',
    },
];

it('defaults to off and supports two stores without source changes', () => {
    expect(readWarehouseDeployment().mode).toBe('off');
    expect(readWarehouseDeployment('staging', JSON.stringify(stores))).toEqual({
        mode: 'staging',
        stores,
    });
});
it.each([
    ['production', '[]'],
    ['staging', '[]'],
    ['staging', 'null'],
    ['staging', '{'],
    ['staging', JSON.stringify([stores[0], stores[0]])],
    ['staging', JSON.stringify([{ ...stores[0], checkoutOrigin: 'http://checkout-a.example' }])],
    [
        'staging',
        JSON.stringify([
            { ...stores[0], validationEndpoint: 'https://user:secret@example.com/validate' },
        ]),
    ],
    [
        'staging',
        JSON.stringify([
            { ...stores[0], validationEndpoint: 'https://store-a.example/validate?token=secret' },
        ]),
    ],
])('rejects invalid deployment configuration', (mode, config) => {
    expect(() => readWarehouseDeployment(mode, config)).toThrow(
        'Invalid warehouse checkout deployment configuration.',
    );
});

it('validates the optional standalone initialization endpoint', () => {
    const configured = [
        {
            ...stores[0],
            initializationEndpoint: 'https://store-a.example/en/warehouse-initialize/',
        },
    ];

    expect(readWarehouseDeployment('staging', JSON.stringify(configured)).stores).toEqual(
        configured,
    );

    for (const endpoint of [
        'http://store-a.example/init',
        'https://user:password@store-a.example/init',
        'https://store-a.example/init?token=value',
        'https://store-a.example/init#value',
    ]) {
        expect(() =>
            readWarehouseDeployment(
                'staging',
                JSON.stringify([{ ...stores[0], initializationEndpoint: endpoint }]),
            ),
        ).toThrow();
    }
});

it('permits localhost endpoints only in development mode and rejects production use', () => {
    const original = process.env.NODE_ENV;
    const local = JSON.stringify([
        {
            ...stores[0],
            validationEndpoint: 'http://localhost:3000/api/warehouse/validate',
            initializationEndpoint: 'http://localhost:3000/warehouse-initialize/',
        },
    ]);

    try {
        Object.assign(process.env, { NODE_ENV: 'development' });
        expect(readWarehouseDeployment('development', local).mode).toBe('development');

        const optedIn = JSON.stringify([{ ...JSON.parse(local)[0], allowTestProvider: true }]);

        expect(readWarehouseDeployment('development', optedIn).stores[0].allowTestProvider).toBe(
            true,
        );
        expect(() =>
            readWarehouseDeployment(
                'development',
                optedIn.replaceAll('http://localhost:3000', 'https://remote.example'),
            ),
        ).toThrow();

        const both = JSON.stringify([{ ...JSON.parse(optedIn)[0], allowCheckTest: true }]);

        expect(readWarehouseDeployment('development', both).stores[0]).toMatchObject({
            allowCheckTest: true,
            allowTestProvider: true,
        });
        expect(() =>
            readWarehouseDeployment(
                'development',
                both.replaceAll('http://localhost:3000', 'https://remote.example'),
            ),
        ).toThrow();
        expect(() => readWarehouseDeployment('staging', local)).toThrow();
        expect(() =>
            readWarehouseDeployment(
                'development',
                local.replaceAll('localhost:3000', 'evil.example'),
            ),
        ).toThrow();
        Object.assign(process.env, { NODE_ENV: 'production' });
        expect(() => readWarehouseDeployment('development', local)).toThrow();
        expect(() => readWarehouseDeployment('development', optedIn)).toThrow();
    } finally {
        Object.assign(process.env, { NODE_ENV: original });
    }
});

it('enables hosted one-click only for an explicitly configured store', () => {
    const identity = {
        currentCustomerClientId: 'example-app',
        handoffEndpoint: 'https://store-a.example/api/warehouse/initialize',
    };
    const enabled = { ...stores[0], ...identity, oneClickEnabled: true };
    const read = (store: object) =>
        readWarehouseDeployment('staging', JSON.stringify([store])).stores[0];

    expect(read(enabled)).toEqual(enabled);
    expect(read({ ...stores[0], ...identity })).toEqual(stores[0]);
    expect(read({ ...enabled, oneClickEnabled: false })).toEqual(stores[0]);
    expect(() => read({ ...enabled, oneClickEnabled: 'true' })).toThrow();
    expect(() => read({ ...enabled, currentCustomerClientId: undefined })).toThrow();
    expect(() => read({ ...enabled, handoffEndpoint: undefined })).toThrow();
    expect(() => read({ ...enabled, handoffEndpoint: 'https://other.example/init' })).toThrow();

    for (const base of [
        'http://store-a.example',
        'https://localhost',
        'https://127.0.0.1',
        'https://[::1]',
    ]) {
        expect(() =>
            read({
                ...enabled,
                handoffEndpoint: `${base}/init`,
                validationEndpoint: `${base}/validate`,
            }),
        ).toThrow();
    }
});

it('allows freight only on the store validator backend origin', () => {
    expect(
        readWarehouseDeployment(
            'staging',
            JSON.stringify([{ ...stores[0], freightEndpoint: 'https://store-a.example/freight' }]),
        ).stores[0].freightEndpoint,
    ).toBe('https://store-a.example/freight');
    expect(() =>
        readWarehouseDeployment(
            'staging',
            JSON.stringify([{ ...stores[0], freightEndpoint: 'https://other.example/freight' }]),
        ),
    ).toThrow();
});

it('Check-only execution needs an explicit per-store staging opt-in', () => {
    expect(
        readWarehouseDeployment('staging', JSON.stringify(stores)).stores[0].allowCheckTest,
    ).toBeUndefined();
    expect(
        readWarehouseDeployment('staging', JSON.stringify([{ ...stores[0], allowCheckTest: true }]))
            .stores[0].allowCheckTest,
    ).toBe(true);
    expect(() =>
        readWarehouseDeployment(
            'staging',
            JSON.stringify([{ ...stores[0], allowCheckTest: 'true' }]),
        ),
    ).toThrow();
});

it('accepts a local card preview only for an explicitly opted-in development store', () => {
    const previous = process.env.NODE_ENV;
    const localCardPreview = { methodId: 'fixture-card', gatewayId: 'fixture-gateway' };
    const store = {
        checkoutOrigin: stores[0].checkoutOrigin,
        validationEndpoint: 'http://localhost:3000/api/warehouse/validate',
        allowTestProvider: true,
        localCardPreview,
    };

    try {
        process.env.NODE_ENV = 'development';
        expect(readWarehouseDeployment('development', JSON.stringify([store])).stores).toEqual([
            store,
        ]);

        for (const changes of [
            { allowTestProvider: false },
            { localCardPreview: { ...localCardPreview, methodId: 'cheque' } },
            { localCardPreview: { ...localCardPreview, gatewayId: '' } },
        ]) {
            expect(() =>
                readWarehouseDeployment('development', JSON.stringify([{ ...store, ...changes }])),
            ).toThrow();
        }

        expect(() =>
            readWarehouseDeployment(
                'staging',
                JSON.stringify([
                    {
                        ...store,
                        validationEndpoint: stores[0].validationEndpoint,
                    },
                ]),
            ),
        ).toThrow();
    } finally {
        if (previous === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previous;
    }
});

it('allows a null gateway only for the standard card preview on a local validator', () => {
    const previous = process.env.NODE_ENV;
    const preview = { methodId: 'bigcommerce_payments_creditcards', gatewayId: null };
    const store = {
        ...stores[0],
        validationEndpoint: 'http://localhost:3000/api/warehouse/validate',
        localCardPreview: preview,
    };
    const read = (changes = {}, mode = 'development') =>
        readWarehouseDeployment(mode, JSON.stringify([{ ...store, ...changes }]));

    try {
        process.env.NODE_ENV = 'development';
        expect(read().stores[0]).toEqual(store);
        const claimPreview = { ...preview, allowClaim: true };
        expect(read({ localCardPreview: claimPreview }).stores[0].localCardPreview).toEqual(
            claimPreview,
        );
        expect(() => read({ localCardPreview: claimPreview }, 'staging')).toThrow();
        expect(() => read({ localCardPreview: { ...preview, allowClaim: 'true' } })).toThrow();

        expect(() => read({}, 'staging')).toThrow();
        expect(() => read({ validationEndpoint: stores[0].validationEndpoint })).toThrow();

        for (const [methodId, gatewayId] of [
            [preview.methodId, 'unexpected'],
            ['bigcommerce_payments_venmo', null],
            ['bigcommerce_payments', 'unexpected'],
            ['fixture-card', null],
        ]) {
            expect(() =>
                read({ allowTestProvider: true, localCardPreview: { methodId, gatewayId } }),
            ).toThrow();
        }
    } finally {
        if (previous === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previous;
    }
});

it('scopes the hosted standard card preview independently of purchasing', () => {
    const sandbox = {
        checkoutOrigin: 'https://sandboxcatalystcheckout.mncillc.com',
        validationEndpoint: 'https://sandboxcatalyst.mncillc.com/api/warehouse/validate',
    };
    const read = (changes = {}, mode = 'staging') =>
        readWarehouseDeployment(mode, JSON.stringify([{ ...sandbox, ...changes }])).stores[0];
    const on = { allowHostedSandboxCardPreview: true };
    const submission = { allowHostedSandboxCardSubmission: true };

    expect(read()).toEqual(sandbox);
    expect(read({ allowHostedSandboxCardPreview: false })).toEqual(sandbox);
    expect(read(on)).toEqual({ ...sandbox, ...on });
    expect(() => read({ ...on, checkoutOrigin: stores[0].checkoutOrigin })).toThrow();
    expect(() => read({ ...on, validationEndpoint: stores[0].validationEndpoint })).toThrow();
    expect(() => read({ allowHostedSandboxCardPreview: 'true' })).toThrow();
    expect(() => read(on, 'development')).toThrow();

    expect(read(submission)).toEqual({ ...sandbox, ...submission });
    expect(read({ allowHostedSandboxCardSubmission: false })).toEqual(sandbox);
    expect(() => read({ allowHostedSandboxCardSubmission: 'true' })).toThrow();
    expect(() => read({ ...submission, checkoutOrigin: stores[0].checkoutOrigin })).toThrow();
    expect(() =>
        read({ ...submission, validationEndpoint: stores[0].validationEndpoint }),
    ).toThrow();
    expect(() => read(submission, 'development')).toThrow();
});

it('requires an explicit Sandbox Cowboy opt-in to combine both methods in staging', () => {
    const sandbox = {
        checkoutOrigin: 'https://sandboxcatalystcheckout.mncillc.com',
        validationEndpoint: 'https://sandboxcatalyst.mncillc.com/api/warehouse/validate',
        allowCheckTest: true,
        allowTestProvider: true,
        allowHostedSandboxCheck: true,
    };

    expect(readWarehouseDeployment('staging', JSON.stringify([sandbox, stores[0]])).stores).toEqual(
        [sandbox, stores[0]],
    );

    for (const change of [
        { allowHostedSandboxCheck: undefined },
        { allowHostedSandboxCheck: false },
        { allowHostedSandboxCheck: 'true' },
        { allowTestProvider: false },
        { allowCheckTest: false },
        { checkoutOrigin: stores[0].checkoutOrigin },
        { validationEndpoint: stores[0].validationEndpoint },
    ]) {
        expect(() =>
            readWarehouseDeployment('staging', JSON.stringify([{ ...sandbox, ...change }])),
        ).toThrow();
    }
});

it('allows an individual staging payment opt-in independently', () => {
    const stores = [
        {
            checkoutOrigin: 'https://checkout.example',
            validationEndpoint: 'https://backend.example/validate',
        },
    ];

    expect(
        readWarehouseDeployment('staging', JSON.stringify(stores)).stores[0].allowTestProvider,
    ).toBeUndefined();
    expect(
        readWarehouseDeployment(
            'staging',
            JSON.stringify([{ ...stores[0], allowTestProvider: true }]),
        ).stores[0].allowTestProvider,
    ).toBe(true);
    for (const config of [
        { allowTestProvider: 'true' },
        { allowTestProvider: true, allowCheckTest: true },
    ])
        expect(() =>
            readWarehouseDeployment('staging', JSON.stringify([{ ...stores[0], ...config }])),
        ).toThrow();
});

it('scopes the optional Direct standard card to the Direct checkout and validator', () => {
    const entry = {
        checkoutOrigin: 'https://checkout.buycowboy.com',
        validationEndpoint: 'https://buycowboy.com/api/warehouse/validate',
    };
    const read = (extra: object) =>
        readWarehouseDeployment('staging', JSON.stringify([{ ...entry, ...extra }])).stores[0];

    expect(read({}).allowDirectStandardCard).toBeUndefined();
    expect(read({ allowDirectStandardCard: true }).allowDirectStandardCard).toBe(true);
    expect(read({ allowDirectStandardCard: true }).allowDirectOfflinePayments).toBeUndefined();
    expect(
        read({ allowDirectStandardCard: true, allowDirectOfflinePayments: true })
            .allowDirectOfflinePayments,
    ).toBe(true);
    expect(() => read({ allowDirectOfflinePayments: true })).toThrow();

    for (const other of [
        { checkoutOrigin: 'https://elsewhere.example' },
        { validationEndpoint: 'https://elsewhere.example/api/warehouse/validate' },
        { allowTestProvider: true },
        { allowCheckTest: true },
    ]) {
        expect(() => read({ allowDirectStandardCard: true, ...other })).toThrow();
    }
});
