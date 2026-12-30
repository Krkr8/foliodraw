import { writeFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
import { assemblePdf, type Assembly } from "./assemblePdf";

const { assembly, to } = workerData as { assembly: Assembly; to: string };
assemblePdf(assembly)
  .then((bytes) => writeFile(to, bytes, { mode: 0o600 }))
  .then(
    () => parentPort!.postMessage(null),
    (error) => parentPort!.postMessage(error instanceof Error ? error.message : String(error)),
  );
