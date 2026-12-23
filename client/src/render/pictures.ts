/** The pictures asked for so far, each once and kept. */
const asked = new Map<string, Promise<HTMLImageElement | null>>();

/**
 * A picture of the build's own that every track is drawn with (null: it cannot be read, and is asked for again the
 * next time). The first to ask is a play's loading, beside the song (PlayScreen), so that the track finds it at hand:
 * asked for only as the track is made, the pictures held up its preparation (TrackRenderer, prepare).
 */
export function picture(url: string): Promise<HTMLImageElement | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  const there = asked.get(url);
  if (there) return there;
  const load = new Promise<HTMLImageElement | null>((done) => {
    const image = new Image();
    image.decoding = 'async';
    image.crossOrigin = 'anonymous';
    image.onload = () => done(image.naturalWidth > 0 && image.naturalHeight > 0 ? image : null);
    image.onerror = () => done(null);
    image.src = url;
  }).then((image) => {
    if (!image) asked.delete(url);
    return image;
  });
  asked.set(url, load);
  return load;
}
