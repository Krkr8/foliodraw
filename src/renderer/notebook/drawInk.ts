import type { ExcalidrawElement, ExcalidrawFreeDrawElement } from "@excalidraw/excalidraw/element/types";
import { getStroke } from "perfect-freehand";

type Context = OffscreenCanvasRenderingContext2D;

/** Excalidraw's own settings, so a picture's strokes lie exactly where the real ones come. */
function outline({ points, pressures, simulatePressure, strokeWidth }: ExcalidrawFreeDrawElement): Path2D {
  const input = simulatePressure ? points : points.map(([x, y], i) => [x, y, pressures[i]!]);
  const around = getStroke(input as number[][], {
    simulatePressure,
    size: strokeWidth * 4.25,
    thinning: 0.6,
    smoothing: 0.5,
    streamline: 0.5,
    easing: (t) => Math.sin((t * Math.PI) / 2),
    last: true,
  });
  const path = new Path2D();
  if (!around.length) return path;
  path.moveTo(around[0]![0]!, around[0]![1]!);
  for (const [i, [x, y]] of around.entries()) {
    const [nextX, nextY] = around[(i + 1) % around.length]!;
    path.quadraticCurveTo(x!, y!, (x! + nextX!) / 2, (y! + nextY!) / 2);
  }
  path.closePath();
  return path;
}

/** Turns the canvas like the shape, with 0, 0 at the shape's own corner. */
function place(context: Context, { x, y, angle }: ExcalidrawElement, middleX: number, middleY: number) {
  context.translate(x + middleX, y + middleY);
  context.rotate(angle);
  context.translate(-middleX, -middleY);
}

function middleOf(points: readonly (readonly number[])[]): [number, number] {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    [left, right] = [Math.min(left, x!), Math.max(right, x!)];
    [top, bottom] = [Math.min(top, y!), Math.max(bottom, y!)];
  }
  return [(left + right) / 2, (top + bottom) / 2];
}

/**
 * Draws what's on a page, for a glance while someone scrolls past. Pen strokes
 * look as they really are; other shapes are plain, without Excalidraw's
 * hand-drawn lines and fonts.
 */
export function drawInk(context: Context, elements: readonly ExcalidrawElement[]) {
  for (const element of elements) {
    if (element.isDeleted) continue;
    context.save();
    context.globalAlpha = element.opacity / 100;
    context.lineWidth = element.strokeWidth;
    context.strokeStyle = element.strokeColor;
    context.fillStyle = element.backgroundColor;
    switch (element.type) {
      case "freedraw": {
        if (!element.points.length) break;
        place(context, element, ...middleOf(element.points));
        context.fillStyle = element.strokeColor;
        context.fill(outline(element));
        break;
      }
      case "line":
      case "arrow": {
        if (element.points.length < 2) break;
        place(context, element, ...middleOf(element.points));
        context.beginPath();
        for (const [x, y] of element.points) context.lineTo(x, y);
        if (element.type === "line" && element.backgroundColor !== "transparent") context.fill();
        context.stroke();
        break;
      }
      case "text": {
        place(context, element, element.width / 2, element.height / 2);
        context.fillStyle = element.strokeColor;
        context.font = `${element.fontSize}px Assistant, system-ui, sans-serif`;
        context.textAlign = element.textAlign as CanvasTextAlign;
        context.textBaseline = "middle";
        const x = { left: 0, center: element.width / 2, right: element.width }[element.textAlign] ?? 0;
        const step = element.fontSize * element.lineHeight;
        for (const [i, line] of element.text.split("\n").entries()) context.fillText(line, x, step * (i + 0.5), Math.max(1, element.width));
        break;
      }
      case "image": {
        place(context, element, element.width / 2, element.height / 2);
        context.fillStyle = "#e9ecef";
        context.fillRect(0, 0, element.width, element.height);
        break;
      }
      default: {
        const { width, height } = element;
        place(context, element, width / 2, height / 2);
        context.beginPath();
        if (element.type === "ellipse") context.ellipse(width / 2, height / 2, Math.abs(width / 2), Math.abs(height / 2), 0, 0, 7);
        else if (element.type === "diamond") {
          for (const [x, y] of [[width / 2, 0], [width, height / 2], [width / 2, height], [0, height / 2]] as const) context.lineTo(x, y);
          context.closePath();
        } else context.roundRect(0, 0, width, height, element.roundness ? Math.min(Math.abs(width), Math.abs(height), 128) / 4 : 0);
        if (element.backgroundColor !== "transparent") {
          // Hatching looks about half as dense as a solid color.
          if (element.fillStyle !== "solid") context.globalAlpha /= 2;
          context.fill();
          context.globalAlpha = element.opacity / 100;
        }
        if (element.strokeColor !== "transparent") context.stroke();
      }
    }
    context.restore();
  }
}
