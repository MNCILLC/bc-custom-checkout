// Keep this module independent of React and checkout CSS: the auto-loader uses it
// before either has downloaded.
export const STARTUP_LOADING_MESSAGE = 'Loading checkout…';
export const STARTUP_LOADING_STYLES = `
.checkoutStartupLoading {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-height: 280px;
    padding: 32px 24px;
    gap: 16px;
    box-sizing: border-box;
    color: #333;
    font: 16px/1.5 system-ui, sans-serif;
    text-align: center;
}
.checkoutStartupLoading-spinner {
    display: block;
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    box-sizing: border-box;
    border: 3px solid #ddd;
    border-top-color: #333;
    border-radius: 50%;
    animation: checkoutStartupSpin 0.8s linear infinite;
}
@keyframes checkoutStartupSpin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
    .checkoutStartupLoading-spinner { animation: none; }
}
`;

export function createStartupLoading(): HTMLDivElement {
    const notice = document.createElement('div');
    const style = document.createElement('style');
    const spinner = document.createElement('span');
    const label = document.createElement('span');

    notice.className = 'checkoutStartupLoading';
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');
    notice.setAttribute('aria-busy', 'true');
    notice.setAttribute('data-test', 'checkout-startup-loading');
    style.textContent = STARTUP_LOADING_STYLES;
    spinner.className = 'checkoutStartupLoading-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    label.textContent = STARTUP_LOADING_MESSAGE;
    notice.append(style, spinner, label);

    return notice;
}
