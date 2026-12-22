/**
 * Bambu Studio / OrcaSlicer per-face `paint_color` bitstream codec.
 * Reverse-nibble quaternary tree format:
 *   - Read from the last hex char to the first.
 *   - Low 2 bits = split sides (0 = leaf, 1..3 = subdivided face with split+1 children).
 *   - High 2 bits (when leaf) = filament index (0 = unpainted, 1..2 direct, 3 -> next nibble + 3, etc.).
 * Examples: filament 1 = "4", 2 = "8", 3 = "0C", 4 = "1C".
 */

export function decodePaintIndex(str) {
  if (!str) return 0;
  const nibbles = [];
  for (let i = str.length - 1; i >= 0; i--) {
    const v = parseInt(str[i], 16);
    if (Number.isNaN(v)) return 0;
    nibbles.push(v);
  }
  let pos = 0;
  let truncated = false;
  const counts = new Map();

  const walk = (depth) => {
    if (depth > 16 || pos >= nibbles.length) {
      truncated = true;
      return;
    }
    const code = nibbles[pos++];
    const split = code & 3;
    if (split === 0) {
      let state = code >> 2;
      if (state === 3) {
        if (pos >= nibbles.length) {
          truncated = true;
          return;
        }
        let n = nibbles[pos++];
        if (n === 15) {
          if (pos >= nibbles.length) {
            truncated = true;
            return;
          }
          n = nibbles[pos++];
          state = n + 18;
        } else {
          state = n + 3;
        }
      }
      if (state > 0) counts.set(state, (counts.get(state) || 0) + 1);
      return;
    }
    for (let c = 0; c <= split; c++) walk(depth + 1);
  };

  walk(0);
  if (!counts.size) {
    if (!truncated) return 0;
    for (let i = str.length - 1; i >= 0; i--) {
      const v = parseInt(str[i], 16);
      if (v) return Math.log2(v & -v) + 1;
    }
    return 0;
  }

  let best = 0;
  let bestCount = -1;
  for (const [filament, count] of counts) {
    if (count > bestCount || (count === bestCount && filament < best)) {
      best = filament;
      bestCount = count;
    }
  }
  return best;
}

export function encodePaintMask(filamentIndex) {
  const n = Math.max(0, Math.floor(Number(filamentIndex) || 0));
  if (n === 0) return '';
  if (n <= 2) return (n << 2).toString(16).toUpperCase();
  if (n <= 17) return (n - 3).toString(16).toUpperCase() + 'C';
  if (n <= 18) return '0FC';
  const hi = Math.min(15, Math.floor((n - 18) / 16));
  const lo = (n - 18) % 16;
  return lo.toString(16).toUpperCase() + (n - 18 >= 16 ? hi.toString(16).toUpperCase() : '') + 'FC';
}

export function flattenPaintMask(str) {
  return encodePaintMask(decodePaintIndex(str));
}
