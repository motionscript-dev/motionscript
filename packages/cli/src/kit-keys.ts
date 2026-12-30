/** A public key a kit index may be signed with: ECDSA P-256, SPKI, base64. */
export interface KitKey {
    id: string;
    spki: string;
    /** The Studio's development stack signs with it. Its private half is public, so it counts on this machine only. */
    local?: boolean;
}

/** The same keys as the Studio's `packages/kits/src/keys.ts`: a hosted environment's public half goes in both, before its first ship. */
export const KIT_KEYS: readonly KitKey[] = [
    { id: 'local', local: true, spki: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE+avsoCHOpnWBuHktqP3lw1FPspd3/XP8q5LjqXrsv3ocaxkdGdlWN3KE21bfHnagyv6us1upTbvomJNCs7zPig==' },
];
