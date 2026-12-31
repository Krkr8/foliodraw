import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Vault } from "../../src/main/vault/vault";
import { createNotebook, launchApp, tempDir } from "./app";

/** Lines of handwriting: 20 short strokes in each line. */
function strokes(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const points = Array.from({ length: 20 }, (_, k) => [+(k * 1.13 + Math.sin(k + i) * 2).toFixed(4), +(Math.sin(k / 2 + i) * 9).toFixed(4)]);
    return {
      ...{ id: `PAGE-${i}`, type: "freedraw", x: 110 + (i % 20) * 32, y: 60 + Math.floor(i / 20) * 40, width: 24, height: 18, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent" },
      ...{ fillStyle: "solid", strokeWidth: 0.5, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: `a${String(i).padStart(4, "1")}V`, roundness: null, seed: i + 1 },
      ...{ version: 3, versionNonce: i + 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, simulatePressure: false, lastCommittedPoint: null },
      ...{ points, pressures: points.map((_, k) => +(0.4 + Math.sin(k) / 5).toFixed(4)) },
    };
  });
}

/** Starts the app with a notebook "Long" that has the same handwriting on every page. */
export async function longNotebook(count: number, strokesOnEach: number) {
  const [folder, userData] = [await tempDir(), await tempDir()];
  const vault = new Vault(folder, "test-device");
  const path = await createNotebook(vault, "Long", count);
  const { pages } = await vault.open(path);
  await vault.idle();
  const elements = JSON.stringify(strokes(strokesOnEach));
  for (const { id } of pages) {
    const file = join(folder, path, "pages", `${id}.json`);
    const page = await readFile(file, "utf8");
    await writeFile(file, page.replace(/"elements":\s*\[\]/, () => `"elements":${elements.replaceAll("PAGE", id)}`));
  }
  await vault.createDocument("", "Short");
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault: folder, recent: ["Short.folio"] }));
  return { folder, ...(await launchApp({ userData })) };
}
