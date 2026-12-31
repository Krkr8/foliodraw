import { expect, test, type ElectronApplication } from "@playwright/test";
import { launchApp } from "./app";
import { pdf } from "./pdfLook";

declare global {
  // eslint-disable-next-line no-var
  var told: string[];
}

/** Writes down what the app tells Chromium about memory, and still tells it. */
const listen = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    globalThis.told = [];
    const tools = BrowserWindow.getAllWindows()[0]!.webContents.debugger;
    const send = tools.sendCommand.bind(tools);
    tools.sendCommand = async (name, details) => {
      const answer = await send(name, details);
      globalThis.told.push(String(details.level ?? details.suppressed));
      return answer;
    };
  });
const told = (app: ElectronApplication) => app.evaluate(() => globalThis.told);

test("memory is given back once nobody uses the app, not before", async () => {
  const { app, page, close } = await launchApp({ pdf: await pdf(Array.from({ length: 20 }, () => ({}))) });
  await listen(app);
  await page.mouse.move(600, 400);
  for (let i = 0; i < 14; i++) {
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(500);
  }
  expect(await told(app)).toEqual([]);
  await expect.poll(() => told(app), { timeout: 10_000 }).toEqual(["true", "critical", "false"]);
  // Nothing new happened, so there's nothing new to give back; and the app goes on as before.
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(6000);
  expect(await told(app)).toHaveLength(3);
  await close();
});

test("a drawing nobody scrolls through is left alone", async () => {
  const { app, page, close } = await launchApp();
  await listen(app);
  await page.keyboard.press("p");
  await page.mouse.move(500, 300);
  await page.mouse.down();
  await page.mouse.move(700, 400, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(6000);
  expect(await told(app)).toEqual([]);
  await close();
});
