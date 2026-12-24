import sharp from 'sharp';
import { MediaAspect, MediaOverlays, MediaQuality, SeriesPoint } from '@fg2/shared-types/v1';
import { growDayAt, VALUE_AGE } from '@fg2/shared-types/v1-schemas';
import { TimelapseContext } from './timelapse-context.service';

/**
 * What is drawn over a frame, and what the frames are laid out as.
 *
 * Everything here is drawn as one SVG layer and composited onto the picture,
 * the way the watermark already is: ffmpeg's text filter wants a font and a
 * build with freetype in it, and a layer wants neither. It also means the day
 * counter, the curve and the caption are one overlay per frame rather than
 * three filters, so a film of a week is one composite per frame.
 *
 * The type is the app's: Inter for words, at the medium for a reading as the
 * app sets a figure, and at a name's weight for the day counter, which is a
 * grow's own "where are we" and is set the way the app sets a day's heading.
 * librsvg finds a face through fontconfig, and only as a
 * TrueType or OpenType file - the WOFF and WOFF2 the web packages ship are not
 * read - so the image unpacks the @fontsource faces into .ttf files when it is
 * built and points FONTCONFIG_FILE at them (scripts/install-fonts.mjs). Run
 * anywhere without that, the same layer draws in DejaVu or the system's sans,
 * and the film is readable either way.
 */

/**
 * The app's dark mode, so a film reads as the app it came out of - and so does
 * the card a shared link is drawn as, which is the same trick: an SVG layer
 * composited onto a picture by sharp. A picture is seen through a plate at
 * night-time strength whatever mode the viewer's app is in, so the plate is the
 * navy of the dark theme and the lines are its signal colours.
 */
export const INK = '#f1f4fa';
export const MUTED = '#b9c4dc';
export const PANEL = 'rgb(20,38,74)';
const TEMPERATURE = '#ffa166';
const HUMIDITY = '#5fd4cf';

export const TEXT_FAMILY = 'Inter, DejaVu Sans, sans-serif';

/** How far either side of a diary line its caption is shown. */
const CAPTION_WINDOW_MS = 30 * 60 * 1000;

/** The long side of a film, by the resolution it was asked for. */
const ASPECT_LONG_SIDE: Readonly<Record<MediaQuality, number>> = { sd: 1280, hd: 1920 };

const ASPECT_RATIOS: Readonly<Record<MediaAspect, number>> = { '16_9': 16 / 9, '9_16': 9 / 16, '1_1': 1 };

export interface FrameSize {
  width: number;
  height: number;
}

/** Even on both sides: h.265 encodes in macroblocks and refuses an odd dimension. */
const even = (value: number): number => Math.max(2 * Math.round(value / 2), 2);

/** What one frame of this film measures. */
export const sizeFor = (aspect: MediaAspect, quality: MediaQuality): FrameSize => {
  const long = ASPECT_LONG_SIDE[quality];
  const ratio = ASPECT_RATIOS[aspect];

  return ratio >= 1 ? { width: even(long), height: even(long / ratio) } : { width: even(long * ratio), height: even(long) };
};

export const DEFAULT_ASPECT: MediaAspect = '16_9';

export const DEFAULT_OVERLAYS: MediaOverlays = { dayCounter: false, climate: false, entries: false };

/**
 * Whether the light was off when this frame was taken, from the controller's
 * own light output. Null - nothing was measured within `reachMs` - counts as
 * lit: a frame is dropped for a night that was measured, never for one nobody
 * can confirm, such as those after the controller left the tent.
 */
export const wasDark = (at: Date, light: SeriesPoint[], reachMs: number): boolean => {
  const near = light.filter(point => Math.abs(new Date(point.measuredAt).getTime() - at.getTime()) <= reachMs);
  const value = nearest(at, near);
  return value !== null && value <= 0;
};

/** The value measured closest to an instant, or null where nothing was. */
const nearest = (at: Date, points: SeriesPoint[]): number | null => {
  let best: { distance: number; value: number } | null = null;

  for (const point of points) {
    if (point.value === null) continue;

    const distance = Math.abs(new Date(point.measuredAt).getTime() - at.getTime());
    if (best === null || distance < best.distance) best = { distance, value: point.value };
  }

  return best?.value ?? null;
};

export interface OverlayFrame {
  at: Date;
  width: number;
  height: number;
}

/**
 * The layer for one frame, or null where every overlay that was asked for has
 * nothing to say at this instant - a span with no diary line and no controller
 * then costs no composite at all.
 */
export const overlayLayer = (frame: OverlayFrame, overlays: MediaOverlays, context: TimelapseContext): string | null => {
  const parts = [
    overlays.dayCounter ? dayBadge(frame, context) : null,
    overlays.climate ? climateCurve(frame, context) : null,
    overlays.entries ? caption(frame, context) : null,
  ].filter((part): part is string => part !== null);

  if (parts.length === 0) return null;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.width}" height="${frame.height}">${parts.join('')}</svg>`;
};

/**
 * What the overlays are measured by: the frame's short side, so type, plates and
 * margins are the same size on a portrait film as on a landscape one. Measured
 * by the height, a portrait film set its words a half again larger than the
 * others and cut its caption after twenty letters.
 */
const shortSide = (frame: OverlayFrame): number => Math.min(frame.width, frame.height);

/** The word in front of the day number, in the language the account was last used in. */
const DAY_WORD: Record<string, string> = { de: 'Tag', en: 'Day', es: 'Día' };

/** "Day 34", which is how a grower says where a grow is: counted as every screen counts it (`growDayAt`). */
const dayBadge = (frame: OverlayFrame, context: TimelapseContext): string | null => {
  if (context.growOrigin === null || frame.at < context.growOrigin) return null;

  const day = growDayAt(context.growOrigin, frame.at, context.zone ?? null);

  const size = Math.round(shortSide(frame) / 22);
  const pad = Math.round(shortSide(frame) / 36);
  const width = size * 5;
  const height = Math.round(size * 1.9);

  return `<g>
    <rect x="${pad}" y="${pad}" width="${width}" height="${height}" rx="${Math.round(size / 3)}" fill="${PANEL}" fill-opacity="0.58"/>
    <text x="${pad + width / 2}" y="${pad + height / 2}" text-anchor="middle" dominant-baseline="central"
          font-family="${TEXT_FAMILY}" font-size="${size}" font-weight="600" fill="${INK}">${DAY_WORD[context.language ?? 'en'] ?? DAY_WORD.en} ${day}</text>
  </g>`;
};

/**
 * A reading as the app writes it for the owner: its own decimals - one for the
 * temperature, none for the humidity - with the language's decimal mark and a
 * space before the unit ("25,6 °C", "59 %"), never "-0".
 */
export const readingIn = (value: number, decimals: number, unit: string, language: string | undefined): string => {
  // Rounded first, and a rounded -0 made 0 by adding it to 0: "-0,0" is no reading.
  const rounded = Number(value.toFixed(decimals)) + 0;
  const figure = new Intl.NumberFormat(language ?? 'en', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: false,
  }).format(rounded);
  return `${figure} ${unit}`;
};

/** Where the climate box stands on a frame, which the caption above it takes its width from. */
const climateBox = (frame: OverlayFrame): { left: number; width: number; height: number; pad: number } => {
  const width = Math.round(frame.width * 0.62);
  return { left: Math.round((frame.width - width) / 2), width, height: Math.round(shortSide(frame) / 5), pad: Math.round(shortSide(frame) / 36) };
};

/**
 * Where a curve is drawn and where it is broken: its points by their time, from
 * the first reading of the span to the last - a span that opens before the
 * device reported, or closes after it stopped, still draws its readings across
 * the box -, and a new stroke wherever the readings stop for longer than a
 * device may be silent and still count as heard (`VALUE_AGE.staleSeconds`), or
 * two of the series' windows, as Verlauf breaks a curve at a silence. Bridged,
 * seven hours offline read as a straight slope.
 */
export const curveStrokes = (points: readonly SeriesPoint[], first: number, last: number): { at: number; value: number; starts: boolean }[] => {
  const times = points.map(point => Date.parse(point.measuredAt));
  const step = times.slice(1).reduce((least, at, index) => Math.min(least, at - times[index]), Number.POSITIVE_INFINITY);
  const gap = Math.max(Number.isFinite(step) ? 2 * step : 0, VALUE_AGE.staleSeconds * 1000);
  let before: number | null = null;

  return points.flatMap((point, index) => {
    if (point.value === null || times[index] < first || times[index] > last) return [];
    const starts = before === null || times[index] - before > gap;
    before = times[index];
    return [{ at: times[index], value: point.value, starts }];
  });
};

/**
 * The temperature and the humidity of the whole span, with a cursor on the
 * instant this frame was taken - which is what makes a film of a tent worth
 * watching rather than a film of a plant. The curves and the cursor are drawn
 * inside the box, a stroke's width in from its edges and joined round, so a
 * steep last step does not poke out of it - and under the row of the readings,
 * so a spike does not run through "20,9 °C".
 */
const climateCurve = (frame: OverlayFrame, context: TimelapseContext): string | null => {
  const lines = [
    { points: context.temperature, colour: TEMPERATURE, unit: '°C', decimals: 1 },
    { points: context.humidity, colour: HUMIDITY, unit: '%', decimals: 0 },
  ].filter(line => line.points.some(point => point.value !== null));

  if (lines.length === 0) return null;

  const box = climateBox(frame);
  const { height, pad } = box;
  const top = frame.height - height - pad;
  const size = Math.round(shortSide(frame) / 30);
  const inset = Math.max(Math.round(size / 2), STROKE * 2);
  // The plot inside the box, below the readings' row.
  const left = box.left + inset;
  const width = box.width - inset * 2;
  const plotTop = top + Math.round(size * 1.5);
  const plotBottom = top + height - inset;

  // From the first reading to the last, which is what the box's width stands for, and the cursor runs over the same.
  const read = lines.flatMap(line => line.points.flatMap(point => (point.value === null ? [] : [Date.parse(point.measuredAt)])));
  const first = Math.min(...read);
  const last = Math.max(...read);
  const xOf = (at: number) => left + width * clamp((at - first) / Math.max(last - first, 1));
  const cursorX = xOf(frame.at.getTime());

  const drawn = lines.map(line => {
    const values = line.points.flatMap(point => (point.value === null ? [] : [point.value]));
    const low = Math.min(...values);
    const high = Math.max(...values);
    const range = Math.max(high - low, 1);

    // Every stroke opens with a moveto - the first point actually drawn, not the first slot of the series: a path
    // that began with an L is no path data, and the renderer drew the panel with no curve in it.
    const path = curveStrokes(line.points, first, last)
      .map(
        point =>
          `${point.starts ? 'M' : 'L'}${xOf(point.at).toFixed(1)} ${(plotBottom - ((point.value - low) / range) * (plotBottom - plotTop)).toFixed(1)}`,
      )
      .join(' ');

    const now = nearest(frame.at, line.points);
    return { path, colour: line.colour, reading: now === null ? null : readingIn(now, line.decimals, line.unit, context.language) };
  });

  // Each reading starts at a fixed place of its own, so one whose width changes
  // from frame to frame moves nothing beside it.
  const readings = drawn
    .flatMap((line, index) =>
      line.reading === null
        ? []
        : [
            `<text x="${left + index * size * 5}" y="${top + size}" font-family="${TEXT_FAMILY}" font-size="${size}"
                   font-weight="500" fill="${line.colour}">${line.reading}</text>`,
          ],
    )
    .join('');

  return `<g>
    <rect x="${box.left}" y="${top}" width="${box.width}" height="${height}" rx="${Math.round(size / 3)}" fill="${PANEL}" fill-opacity="0.45"/>
    ${drawn
      .map(
        line =>
          `<path d="${line.path}" fill="none" stroke="${line.colour}" stroke-width="${STROKE}" stroke-linejoin="round" stroke-linecap="round"/>`,
      )
      .join('')}
    <line x1="${cursorX.toFixed(1)}" y1="${plotTop}" x2="${cursorX.toFixed(1)}" y2="${plotBottom}" stroke="${MUTED}" stroke-width="1"/>
    ${readings}
  </g>`;
};

/** The width of a curve's line. */
const STROKE = 2;

/**
 * The diary line of this moment, as the board draws it: "Day 26 · topped" - the one nearest the frame, within half an
 * hour of it. Taken as the first line of that hour, a line written ten minutes after another never stood on a frame.
 */
export const captionAt = (at: Date, captions: TimelapseContext['captions']): TimelapseContext['captions'][number] | null =>
  captions.reduce<TimelapseContext['captions'][number] | null>((best, entry) => {
    const off = Math.abs(entry.at.getTime() - at.getTime());
    return off <= CAPTION_WINDOW_MS && (best === null || off < Math.abs(best.at.getTime() - at.getTime())) ? entry : best;
  }, null);

const caption = (frame: OverlayFrame, context: TimelapseContext): string | null => {
  const line = captionAt(frame.at, context.captions);
  if (!line) return null;

  const size = Math.round(shortSide(frame) / 26);
  const height = Math.round(size * 2);
  // Over the climate box it stands as wide as that box, so the two read as one column, and wider where its words need
  // it - up to the frame's own margins, where alone it stands anyway: a line is cut only where the frame ends.
  const box = climateBox(frame);
  const over = context.temperature.length > 0;
  const room = frame.width - box.pad * 2;
  const width = over ? Math.min(Math.max(box.width, Math.ceil(textWidth(line.text, size)) + box.pad * 2), room) : room;
  const left = over ? Math.round((frame.width - width) / 2) : box.pad;
  const top = frame.height - height - box.pad - (over ? box.height + box.pad : 0);

  return `<g>
    <rect x="${left}" y="${top}" width="${width}" height="${height}" rx="${Math.round(size / 3)}"
          fill="${PANEL}" fill-opacity="0.58"/>
    <text x="${left + box.pad}" y="${top + height / 2}" dominant-baseline="central"
          font-family="${TEXT_FAMILY}" font-size="${size}" fill="${INK}">${escapeXml(fitted(line.text, width - box.pad * 2, size))}</text>
  </g>`;
};

/**
 * How wide Inter sets each character at its regular weight, in thousandths of its size: the face's advance
 * widths, read from its `hmtx` table. A caption is fitted to its bar by these: guessed as 0.55 of the size each,
 * its "…" came a fifth before the bar's end. A character not measured here counts as a wide letter, and one of a
 * script set a whole size wide (CJK, emoji) as that.
 */
const MEASURED = ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~·–—…°€äöüÄÖÜßáéíóúñÁÉÍÓÚÑ';
const ADVANCES = [
  281, 288, 466, 633, 642, 982, 644, 300, 365, 365, 501, 662, 288, 460, 288, 360, 631, 407, 610, 618, 646, 593, 620, 566, 619, 620, 288, 302, 662,
  662, 662, 511, 966, 690, 654, 730, 722, 601, 590, 746, 743, 269, 571, 672, 565, 903, 753, 765, 639, 765, 644, 642, 646, 744, 690, 985, 682, 679,
  629, 365, 360, 365, 471, 456, 323, 562, 612, 571, 612, 583, 370, 613, 591, 242, 242, 549, 242, 876, 591, 600, 612, 612, 376, 528, 327, 591, 562,
  818, 546, 562, 552, 426, 333, 426, 662, 288, 500, 1000, 864, 456, 667, 562, 600, 591, 690, 765, 744, 616, 562, 583, 242, 600, 591, 591, 690, 601,
  269, 765, 744, 744,
];
const ADVANCE = new Map([...MEASURED].map((character, index) => [character, ADVANCES[index]]));
const WIDE_LETTER = 700;
const WHOLE_SIZE = 1000;

const advanceOf = (character: string): number => ADVANCE.get(character) ?? ((character.codePointAt(0) ?? 0) >= 0x1100 ? WHOLE_SIZE : WIDE_LETTER);

/** How wide a line of the face is at a size. */
export const textWidth = (text: string, size: number): number => [...text].reduce((sum, character) => sum + advanceOf(character), 0) * (size / 1000);

/** A caption as much of it as fits a width at a size, cut with "…" where it does not: it is cut rather than run past its bar. */
export const fitted = (text: string, width: number, size: number): string => {
  if (textWidth(text, size) <= width) return text;
  const room = width - textWidth('…', size);
  let used = 0;
  let kept = '';
  for (const character of text) {
    used += advanceOf(character) * (size / 1000);
    if (used > room) break;
    kept += character;
  }
  return `${kept.trimEnd()}…`;
};

/** Text somebody typed, being put into an XML document. */
export const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const clamp = (value: number): number => Math.min(Math.max(value, 0), 1);

/**
 * One frame of the film, written to `path`: the picture, the second camera
 * beside it where there is one, and the overlay layer on top. Every frame comes
 * out at the same size, because ffmpeg is fed a numbered sequence and a frame of
 * another size ends the film there - which is also why a side that has no
 * picture at this instant stays black rather than making the other one wider.
 */
export const composeFrame = async (
  pictures: readonly (Buffer | null)[],
  size: FrameSize,
  layer: (frame: OverlayFrame) => string | null,
  at: Date,
  path: string,
): Promise<void> => {
  const column = even(Math.floor(size.width / Math.max(pictures.length, 1)));

  const tiles = await Promise.all(
    pictures.map(async (picture, index) =>
      picture === null
        ? null
        : { input: await sharp(picture).resize(column, size.height, { fit: 'cover', position: 'centre' }).toBuffer(), left: index * column, top: 0 },
    ),
  );

  const overlay = layer({ at, width: size.width, height: size.height });

  await sharp({ create: { width: size.width, height: size.height, channels: 3, background: '#000000' } })
    .composite([...tiles.filter(tile => tile !== null), ...(overlay ? [{ input: Buffer.from(overlay), left: 0, top: 0 }] : [])])
    .jpeg({ quality: 90 })
    .toFile(path);
};
