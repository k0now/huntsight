// Firefox exposes the promise-based API as `browser`, Chrome as `chrome`.
export const ext = globalThis.browser ?? globalThis.chrome;

// Firefox may install the extension without its host permissions.
export const ORIGINS = ['https://raw.githubusercontent.com/*', 'https://tranco-list.eu/*'];
