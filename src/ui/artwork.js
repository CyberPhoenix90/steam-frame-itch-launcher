// Draws a game's entry for Steam's library from its cover: Steam wants other shapes than itch.io's.
const SHAPES = { capsule: [600, 900], header: [920, 430], hero: [1920, 620] };

/** @returns {Promise<Record<string, string>>} PNGs in base64 by place */
export async function artwork(id) {
  const response = await fetch(`cover://game/${id}`);
  if (!response.ok) return null;
  const image = await createImageBitmap(await response.blob()), pictures = {};
  for (const [place, [width, height]] of Object.entries(SHAPES)) {
    const canvas = new OffscreenCanvas(width, height), c = canvas.getContext('2d');
    const fill = Math.max(width / image.width, height / image.height) * 1.15;
    c.filter = `blur(${Math.round(width / 22)}px) brightness(.55) saturate(1.2)`;
    c.drawImage(image, (width - image.width * fill) / 2, (height - image.height * fill) / 2, image.width * fill, image.height * fill);
    c.filter = 'none';
    const fit = Math.min(width * (place === 'capsule' ? .88 : 1) / image.width, height * (place === 'capsule' ? 1 : .82) / image.height);
    const w = image.width * fit, h = image.height * fit;
    c.shadowColor = 'rgb(0 0 0 / .5)'; c.shadowBlur = 40;
    if (place !== 'hero') c.drawImage(image, (width - w) / 2, (height - h) / 2, w, h); // Steam puts the title over the hero
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    pictures[place] = btoa(text);
  }
  return pictures;
}
