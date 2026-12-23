import { getAppIdentity } from '@/lib/app-logos';

/** Local editorial art supports discovery; it never represents an app state or access grant. */
export default function CatalogAppArtwork({ slug }: { slug: string }) {
  const identity = getAppIdentity(slug);
  if (!identity) return null;
  return (
    <div aria-hidden="true" style={{
      minWidth: 0, width: '100%', overflow: 'hidden', borderRadius: 10,
      border: `1px solid ${identity.stroke}`, background: identity.canvas,
      boxSizing: 'border-box',
    }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        data-testid={`catalog-app-artwork-${slug}`}
        src={identity.thumbnail}
        alt=""
        width={384}
        height={216}
        loading="lazy"
        decoding="async"
        style={{ display: 'block', width: '100%', height: 'auto', aspectRatio: '16 / 9', objectFit: 'cover' }}
      />
    </div>
  );
}
