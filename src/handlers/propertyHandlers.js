/**
 * @deprecated Legacy, unregistered property handlers.
 *
 * The authoritative property/trade handlers live in `server.ts` and use the
 * centralized room roles, identity checks and `gameActionService`. This
 * module is intentionally kept as a no-op so any external import cannot
 * accidentally re-register the old payload-trusting handlers. Do not register
 * this function.
 */
export const registerPropertyHandlers = (_socket) => {
    console.warn('registerPropertyHandlers is deprecated and disabled; authoritative handlers live in server.ts');
};
