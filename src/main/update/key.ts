/** Set only when building test versions (tool/test-update.mjs). */
declare const __FOLIODRAW_UPDATE_KEY__: string;

/**
 * The public half of the release key: the raw 32 bytes of an Ed25519 key.
 * Updates signed with any other key are refused. See docs/updates.md.
 */
export const UPDATE_KEY = __FOLIODRAW_UPDATE_KEY__ || "JeE1aFT1yzub32kx216EO72otUmpD4px7i3ocveDfXc=";
