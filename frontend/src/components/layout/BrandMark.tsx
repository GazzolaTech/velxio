/**
 * The GazzolaLab mark: a G drawn as a circuit trace that ends in a pad.
 * public/favicon.svg and the boot screen of index.html hold copies of it.
 */

const Trace = () => (
  <>
    <path
      d="M20 8H14L8 14V18L14 24H24V16H17"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.6"
      strokeLinejoin="round"
      strokeLinecap="round"
    />
    <path
      fill="currentColor"
      fillRule="evenodd"
      d="M23 4a4 4 0 1 0 0 8a4 4 0 1 0 0-8zm0 2.5a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3z"
    />
  </>
);

export const BrandMark = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="4 3 25 25" color="#0071e3" aria-hidden="true">
    <Trace />
  </svg>
);

/** The mark on its blue tile, as in the favicon. */
export const BrandTile = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" color="#fff" aria-hidden="true" style={{ flexShrink: 0 }}>
    <rect width="32" height="32" rx="6" fill="#0071e3" />
    <Trace />
  </svg>
);
