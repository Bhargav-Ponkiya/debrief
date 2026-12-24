/**
 * Keys behind the region token. The web host signs with a private key that exists only in its settings
 * (REGION_PRIVATE_KEY on Vercel); the API needs just the public half, which is safe to publish.
 */
export const REGION_PUBLIC_KEY = 'MCowBQYDK2VwAyEA5h6UvhJ4iESlVTlpazHGM7qksfXVot81BKZ1JCNST2M=';

/** For local development and tests only. A production API never accepts tokens signed with it. */
export const DEV_REGION_KEYS = {
  public: 'MCowBQYDK2VwAyEAj6lbCTvrgPX0tJVxWxWivk4FZ1SRW7X0ut9u0+s9PxI=',
  private: 'MC4CAQAwBQYDK2VwBCIEIPQiH/v/b1/xetDCKsEPjzWDauxcnZ0oBYRDAHMHpgp3',
};
