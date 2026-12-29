import type { Page } from "@playwright/test";

export async function drawRectangle(page: Page, x = 600, y = 300) {
  await page.keyboard.press("r");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 120, y + 80, { steps: 4 });
  await page.mouse.up();
}
