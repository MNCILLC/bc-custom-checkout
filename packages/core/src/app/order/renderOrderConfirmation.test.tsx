import React, { type FunctionComponent } from 'react';

import { configurePublicPath } from '../common/bundler';

import { type OrderConfirmationAppProps } from './OrderConfirmationApp';
import renderOrderConfirmation, {
    type RenderOrderConfirmationOptions,
} from './renderOrderConfirmation';

let OrderConfirmationApp: FunctionComponent<OrderConfirmationAppProps>;
let publicPath: string;

jest.mock('@welldone-software/why-did-you-render', () => jest.fn());

jest.mock('../common/bundler', () => {
    const configurePublicPath = jest.fn((path) => {
        publicPath = path;

        return publicPath;
    });

    return {
        configurePublicPath,
    };
});

jest.mock('./OrderConfirmationApp', () => {
    OrderConfirmationApp = jest.fn(() => <>{publicPath}</>);

    return {
        default: OrderConfirmationApp,
    };
});

describe('renderOrderConfirmation()', () => {
    let container: HTMLElement;
    let options: RenderOrderConfirmationOptions;

    beforeEach(() => {
        container = document.createElement('div');
        container.id = 'app';

        document.body.appendChild(container);

        options = {
            containerId: 'app',
            orderId: 295,
            publicPath: 'https://foobar.com/assets/',
        };
    });

    afterEach(() => {
        container.remove();

        publicPath = '';
    });

    it('configures public path before mounting app component', () => {
        renderOrderConfirmation(options);

        expect(configurePublicPath).toHaveBeenCalledWith(options.publicPath);

        expect(container.innerHTML).toEqual(options.publicPath);
    });

    it('clears saved warehouse authorization when displaying order confirmation', () => {
        window.sessionStorage.setItem(
            'warehouse-checkout-authorization:v1',
            JSON.stringify({ cartId: 'completed' }),
        );
        renderOrderConfirmation(options);
        expect(window.sessionStorage.getItem('warehouse-checkout-authorization:v1')).toBeNull();
    });

    it('passes props to app component', () => {
        renderOrderConfirmation(options);

        expect(OrderConfirmationApp).toHaveBeenCalledWith(options, {});
    });

    it('does not configure `whyDidYouRender` if not in development mode', () => {
        renderOrderConfirmation(options);

        expect(require('@welldone-software/why-did-you-render')).not.toHaveBeenCalled();

        process.env.NODE_ENV = 'development';
    });

    it('configures `whyDidYouRender` if in development mode', () => {
        const env = process.env.NODE_ENV;

        process.env.NODE_ENV = 'development';

        renderOrderConfirmation(options);

        expect(require('@welldone-software/why-did-you-render')).toHaveBeenCalledWith(React, {
            collapseGroups: true,
        });

        process.env.NODE_ENV = env;
    });
});
