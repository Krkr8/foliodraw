import { onTestFinished } from "vitest";
import { FakeGoogle } from "./google";

export async function startGoogle(): Promise<FakeGoogle> {
  const google = await FakeGoogle.start();
  onTestFinished(google.close);
  return google;
}
