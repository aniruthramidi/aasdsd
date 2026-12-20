/**
 * Square, high-resolution album artwork.
 *
 * YouTube Music thumbnails come in several shapes:
 * - lh3/lh4.googleusercontent.com/...=w120-h120-l90-rj  (size in the suffix)
 * - i.ytimg.com/vi/<id>/hqdefault.jpg                  (480x360, letterboxed)
 * - mzstatic.com/.../100x100bb.jpg                     (Apple previews)
 *
 * Rewrite each to a square-cropped, larger variant. Anything unrecognised is
 * returned untouched; callers still render into a square box with
 * resizeMode="cover", so the visible cover is square either way.
 */
export function squareArtworkUrl(
  url?: string | null,
  size = 544,
): string | undefined {
  if (!url) return undefined;
  const px = Math.max(96, Math.round(size));

  // YouTube video stills: upgrade to the 720p still; the square container
  // centre-crops it (there is no square ytimg variant).
  const ytimg = url.replace(
    /(i\.ytimg\.com\/vi\/[A-Za-z0-9_-]+\/)(?:default|mqdefault|hqdefault|sddefault|maxresdefault|hq720)(\.jpg)/,
    '$1hq720$2',
  );
  if (ytimg !== url) return ytimg;

  // Apple / iTunes artwork: 100x100bb -> 600x600bb (already square).
  const apple = url.replace(/\/\d+x\d+(bb)?(\.(?:jpg|png|webp))/i, `/${px}x${px}$1$2`);
  if (apple !== url) return apple;

  // Google user-content size suffix: =w120-h120-..., =s120, /w120-h120-...
  // -c forces a centre crop so a 16:9 source becomes a true square.
  const google = url
    .replace(/=w\d+-h\d+[^/?#]*/, `=w${px}-h${px}-c-l90-rj`)
    .replace(/\/w\d+-h\d+[^/?#]*/, `/w${px}-h${px}-c-l90-rj`)
    .replace(/=s\d+[^/?#]*/, `=s${px}-c-l90-rj`);
  if (google !== url) return google;

  // Generic width/height query params.
  if (/[?&](?:w|width)=\d+/.test(url) || /[?&](?:h|height)=\d+/.test(url)) {
    return url
      .replace(/([?&](?:w|width)=)\d+/, `$1${px}`)
      .replace(/([?&](?:h|height)=)\d+/, `$1${px}`);
  }

  return url;
}
